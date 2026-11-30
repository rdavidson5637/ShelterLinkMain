'use strict';

/**
 * Recurring weekly shift patterns controller (SL-DAY-24).
 *
 *   GET  /api/shift-patterns               staff or admin
 *   POST /api/shift-patterns               staff or admin
 *   POST /api/shift-patterns/generate      staff or admin (top up all active patterns)
 *   GET  /api/shift-patterns/:id           staff or admin (pattern + upcoming shifts)
 *   PUT  /api/shift-patterns/:id           staff or admin (edit; only changes unbooked future shifts)
 *   POST /api/shift-patterns/:id/generate  staff or admin (top up one pattern)
 *   POST /api/shift-patterns/:id/archive   staff or admin (archive; keeps booked shifts)
 */

const RecurringShiftPattern = require('../models/RecurringShiftPattern');
const { isStaffOrAdmin } = require('../middleware/auth');

function handleError(res, error, where) {
  console.error(`[ShiftPatterns] ${where} error:`, error.message);
  if (error.status === 400) return res.status(400).json({ error: error.message });
  if (error.status === 403) return res.status(403).json({ error: 'Forbidden' });
  if (error.status === 404) return res.status(404).json({ error: 'Not found' });
  return res.status(500).json({ error: 'Internal server error' });
}

function formatSummaryMessage(action, summary) {
  const parts = [];
  if (summary.created) parts.push(`generated ${summary.created} shift${summary.created === 1 ? '' : 's'}`);
  if (summary.updated) parts.push(`updated ${summary.updated} unbooked shift${summary.updated === 1 ? '' : 's'}`);
  if (summary.removed) parts.push(`removed ${summary.removed} unbooked shift${summary.removed === 1 ? '' : 's'}`);
  if (summary.preserved_booked) {
    parts.push(`kept ${summary.preserved_booked} booked shift${summary.preserved_booked === 1 ? '' : 's'} unchanged`);
  }
  const skipped = Array.isArray(summary.skipped_closures) ? summary.skipped_closures.length : 0;
  if (skipped) parts.push(`skipped ${skipped} shelter closure date${skipped === 1 ? '' : 's'}`);

  if (!parts.length) return `${action}. No upcoming shift changes were needed.`;
  return `${action}: ${parts.join(', ')}.`;
}

async function listPatterns(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const includeArchived =
      String(req.query?.include_archived || req.query?.all || '').toLowerCase() === 'true' ||
      String(req.query?.include_archived || req.query?.all || '') === '1';
    const items = await RecurringShiftPattern.list({ includeArchived });
    return res.status(200).json({ items, horizon_weeks: RecurringShiftPattern.HORIZON_WEEKS });
  } catch (error) {
    return handleError(res, error, 'listPatterns');
  }
}

async function getPattern(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const id = Number(req.params.id);
    const pattern = await RecurringShiftPattern.findById(id);
    if (!pattern) return res.status(404).json({ error: 'Shift pattern not found' });
    const shifts = await RecurringShiftPattern.listUpcomingShifts(id);
    return res.status(200).json({ item: pattern, shifts });
  } catch (error) {
    return handleError(res, error, 'getPattern');
  }
}

async function createPattern(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const { pattern, summary } = await RecurringShiftPattern.create(req.body || {}, {
      createdBy: req.session?.userId || null,
    });
    return res.status(201).json({
      item: pattern,
      summary,
      message: formatSummaryMessage('Pattern saved', summary),
    });
  } catch (error) {
    return handleError(res, error, 'createPattern');
  }
}

async function updatePattern(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const id = Number(req.params.id);
    const result = await RecurringShiftPattern.update(id, req.body || {}, {
      updatedBy: req.session?.userId || null,
    });
    if (!result) return res.status(404).json({ error: 'Shift pattern not found' });
    return res.status(200).json({
      item: result.pattern,
      summary: result.summary,
      message: formatSummaryMessage('Pattern updated', result.summary),
    });
  } catch (error) {
    return handleError(res, error, 'updatePattern');
  }
}

async function archivePattern(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const id = Number(req.params.id);
    const result = await RecurringShiftPattern.archive(id);
    if (!result) return res.status(404).json({ error: 'Shift pattern not found' });
    return res.status(200).json({
      item: result.pattern,
      summary: result.summary,
      message: formatSummaryMessage('Pattern archived', result.summary),
    });
  } catch (error) {
    return handleError(res, error, 'archivePattern');
  }
}

async function generateForPattern(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const id = Number(req.params.id);
    const result = await RecurringShiftPattern.generateUpcomingForPattern(id, {
      createdBy: req.session?.userId || null,
    });
    if (!result) return res.status(404).json({ error: 'Shift pattern not found' });
    return res.status(200).json({
      item: result.pattern,
      summary: result.summary,
      message: formatSummaryMessage('Shifts checked', result.summary),
    });
  } catch (error) {
    return handleError(res, error, 'generateForPattern');
  }
}

async function generateAllActive(req, res) {
  try {
    if (!isStaffOrAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
    const result = await RecurringShiftPattern.generateUpcomingForAllActive({
      createdBy: req.session?.userId || null,
    });
    const skippedNote = result.skipped_closures
      ? `, skipped ${result.skipped_closures} closure date${result.skipped_closures === 1 ? '' : 's'}`
      : '';
    return res.status(200).json({
      ...result,
      message: `Checked ${result.patterns_checked} active pattern${result.patterns_checked === 1 ? '' : 's'}: generated ${result.created} shift${result.created === 1 ? '' : 's'}${skippedNote}.`,
    });
  } catch (error) {
    return handleError(res, error, 'generateAllActive');
  }
}

module.exports = {
  listPatterns,
  getPattern,
  createPattern,
  updatePattern,
  archivePattern,
  generateForPattern,
  generateAllActive,
};

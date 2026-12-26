const validator = require('validator');
const xss = require('xss');

const SKIP_SANITIZE_KEYS = new Set([
  'password',
  'confirm_password',
  'current_password',
  'new_password',
  'admin_key',
  'token',
]);

// Postgres text cannot hold a null byte.
const stripNulls = (text) => text.replace(/\u0000/g, '');

/**
 * Text that could open a tag goes through the HTML filter. A "<" before a
 * space or a number cannot, so "I <3 dogs" and "under < 5kg" are kept as
 * typed. The filter turned them into "&lt;3", which people then saw.
 */
function cleanText(text) {
  const trimmed = stripNulls(text).trim();
  return /<(?![\d\s=])/.test(trimmed) ? xss(trimmed) : trimmed;
}

function sanitizeValue(value, key, invalidEmails, pathLabel) {
  if (typeof value === 'string') {
    if (SKIP_SANITIZE_KEYS.has(String(key || '').toLowerCase())) {
      return stripNulls(value);
    }
    const cleaned = cleanText(value);
    if (key && key.toLowerCase() === 'email' && cleaned && !validator.isEmail(cleaned)) {
      invalidEmails.push(pathLabel || key);
    }
    return cleaned;
  }

  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeValue(item, key, invalidEmails, `${pathLabel}[${index}]`));
  }

  if (value && typeof value === 'object') {
    const output = {};
    Object.entries(value).forEach(([nestedKey, nestedValue]) => {
      const nestedPath = pathLabel ? `${pathLabel}.${nestedKey}` : nestedKey;
      output[nestedKey] = sanitizeValue(nestedValue, nestedKey, invalidEmails, nestedPath);
    });
    return output;
  }

  return value;
}

function sanitizeContainer(container, invalidEmails) {
  if (!container || typeof container !== 'object') return container;

  const sanitized = {};
  Object.entries(container).forEach(([key, value]) => {
    sanitized[key] = sanitizeValue(value, key, invalidEmails, key);
  });
  return sanitized;
}

function containsShelterKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsShelterKey);
  for (const [key, nested] of Object.entries(value)) {
    if (key === 'shelter_id' || key === 'shelterId') return true;
    if (containsShelterKey(nested)) return true;
  }
  return false;
}

function sanitizeInput(req, res, next) {
  if (containsShelterKey(req.body) || containsShelterKey(req.query) || containsShelterKey(req.params)) {
    return res.status(400).json({ error: 'shelter_id is not accepted' });
  }

  const invalidEmails = [];

  req.body = sanitizeContainer(req.body, invalidEmails);
  req.query = sanitizeContainer(req.query, invalidEmails);
  req.params = sanitizeContainer(req.params, invalidEmails);

  if (invalidEmails.length > 0) {
    return res.status(400).json({
      error: `Invalid email format in field(s): ${invalidEmails.join(', ')}`,
    });
  }

  return next();
}

module.exports = { sanitizeInput, SKIP_SANITIZE_KEYS, containsShelterKey };


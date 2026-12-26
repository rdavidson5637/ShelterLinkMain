'use strict';

const QUERY_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const MAX_QUERY_VALUE = 2000;

function validationBody(fields) {
  return {
    error: 'Invalid request data.',
    fields,
  };
}

function zodFields(error) {
  const fields = {};
  for (const issue of error.issues || []) {
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      for (const key of issue.keys) {
        const path = issue.path.length ? `${issue.path.join('.')}.${key}` : key;
        if (!fields[path]) fields[path] = 'Unknown field';
      }
      continue;
    }
    const key = issue.path.length ? issue.path.join('.') : 'body';
    if (!fields[key]) fields[key] = issue.message;
  }
  if (!Object.keys(fields).length) fields.body = 'Invalid request data.';
  return fields;
}

const INT_MAX = 2147483647;
const ID_KEY = /(?:^|_)ids?$|[a-z]Ids?$/;
const DATE_KEY = /(?:^|_)date(?:$|_)|[a-z]Date$|_(?:on|at|from|until)$|[a-z](?:On|At)$|^arrive_by$/;
// Only date ranges use these in an address; in a body they can be places.
const QUERY_DATE_KEY = /^(?:from|to)$/;
// Form timers, in milliseconds.
const NOT_DATES = new Set(['started_at']);
const DATE_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isRealDate(text) {
  const m = DATE_TEXT.exec(text.trim());
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1).map((part) => Number(part || 0));
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1900 && year <= 2200
    && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    && hour < 24 && minute < 60 && second < 60;
}

/**
 * Values the database would refuse: an id too big to be one, or a date that
 * does not exist. Without this they come back as a server error, so the
 * person sees "something went wrong" instead of which box to fix.
 */
function valueProblems(value, { path = '', key = '', fields = {}, query = false } = {}) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => valueProblems(item, { path: `${path}.${i}`, key, fields, query }));
  } else if (value && typeof value === 'object') {
    for (const [name, nested] of Object.entries(value)) {
      valueProblems(nested, { path: path ? `${path}.${name}` : name, key: name, fields, query });
    }
  } else if (value != null && value !== '') {
    if (ID_KEY.test(key)) {
      const digits = /^\d+$/.test(String(value));
      if (digits ? Number(value) > INT_MAX : query && !/^\d+(?:,\d+)*$/.test(String(value))) {
        fields[path] = 'Not a valid id';
      }
    } else if (
      typeof value === 'string' && !NOT_DATES.has(key) && !isRealDate(value)
      && (DATE_KEY.test(key) || (query && QUERY_DATE_KEY.test(key)))
    ) {
      fields[path] = 'Enter a real date';
    }
  }
  return fields;
}

/** Says which box is wrong in the message itself: most pages only show that. */
function valueProblemsBody(fields) {
  const [path, message] = Object.entries(fields)[0];
  const box = path.split('.').filter((part) => !/^\d+$/.test(part)).pop()
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return { error: `${message}: ${box}.`, fields };
}

function validateBody(schema) {
  // A wrong import once left a route with no rules, so every save failed.
  // Stop the app starting instead.
  if (!schema) throw new Error('validateBody needs a schema');
  return (req, res, next) => {
    const body =
      req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return res.status(400).json(validationBody(zodFields(parsed.error)));
    }
    const problems = valueProblems(parsed.data);
    if (Object.keys(problems).length) return res.status(400).json(valueProblemsBody(problems));
    req.body = parsed.data;
    return next();
  };
}

function validateQuery(schema) {
  if (!schema) throw new Error('validateQuery needs a schema');
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query || {});
    if (!parsed.success) {
      return res.status(400).json(validationBody(zodFields(parsed.error)));
    }
    req.query = parsed.data;
    return next();
  };
}

function positiveParam(name) {
  return (req, res, next, value) => {
    if (!/^[1-9]\d*$/.test(String(value)) || Number(value) > INT_MAX) {
      return res.status(400).json(validationBody({ [name]: 'Must be a positive integer' }));
    }
    return next();
  };
}

function boundedParam(name, max) {
  return (req, res, next, value) => {
    const text = String(value || '');
    if (!text || text.length > max || /[\u0000\r\n]/.test(text)) {
      return res.status(400).json(validationBody({ [name]: 'Invalid value' }));
    }
    return next();
  };
}

function boundQueryInput(req, res, next) {
  const fields = valueProblems(req.query, { query: true });
  for (const [key, value] of Object.entries(req.query || {})) {
    if (!QUERY_KEY.test(key)) {
      fields[key] = 'Unknown field';
      continue;
    }
    const values = Array.isArray(value) ? value : [value];
    if (values.length > 20) {
      fields[key] = 'Too many values';
      continue;
    }
    for (const item of values) {
      if (item != null && typeof item !== 'object' && String(item).length > MAX_QUERY_VALUE) {
        fields[key] = 'Too long';
      }
    }
  }
  if (Object.keys(fields).length) {
    return res.status(400).json(validationBody(fields));
  }
  return next();
}

module.exports = {
  validateBody,
  validateQuery,
  positiveParam,
  boundedParam,
  boundQueryInput,
  isRealDate,
  valueProblems,
  zodFields,
};

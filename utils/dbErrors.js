'use strict';

/** True when a save was refused because the same row already exists. */
function isDuplicate(error) {
  return Boolean(error) && error.code === '23505';
}

module.exports = { isDuplicate };

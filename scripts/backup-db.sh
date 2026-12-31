#!/usr/bin/env bash
# Encrypted Postgres dump into BACKUP_DIR. The same as `npm run backup`.
#
#   BACKUP_DIR=/var/backups/shelterlink ./scripts/backup-db.sh
#
# This used to call pg_dump itself with --no-privileges. A copy made that way
# loses the grants the app needs, so both commands now share one dump.

set -euo pipefail

if [[ -z "${BACKUP_DIR:-}" ]]; then
  echo "Set BACKUP_DIR to a directory outside the database server's data disk." >&2
  exit 1
fi
exec node "$(cd "$(dirname "$0")" && pwd)/backup.js"

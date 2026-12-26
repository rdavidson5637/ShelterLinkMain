# Testing

Unit tests use an in-memory database mock. They do not connect to the shelter's database.

```bash
npm test
```

`npm run lint` runs ESLint over the server and browser code. It looks for bugs (unused or undefined names, unreachable code, loose equality), not formatting. CI runs it before the tests.

The security subset is the same runner, limited to the auth, permission, validation, header, and retention files:

```bash
npm run test:security
```

GitHub Actions runs `npm test` on every pull request (`.github/workflows/ci.yml`). That workflow also starts a local Postgres only for the tenant isolation script.

The tenant isolation script refuses to run unless the database host is localhost and the database name is `shelterlink_tenant_test`. Do not point `DATABASE_URL` or `TENANT_DATABASE_URL` at the live Supabase database.

The db-roles test (`test/dbRolesSetup.test.js`) builds a throwaway local database (`shelterlink_db_roles_check`) with `db:reset`, checks the `shelterlink_app` / `shelterlink_platform` roles exist, runs one pooled query, then runs `migrate` to prove the duplicate roles are harmless. It skips when no local Postgres is reachable; set `DB_ROLES_CHECK_DATABASE_URL` to a localhost maintenance URL to run it (in CI it derives one from `TENANT_DATABASE_URL`).

`npm run retention:sweep` prints a plan and changes nothing. It reads whatever database the environment points at, so run it against a copy. Do not add `--apply` against production.

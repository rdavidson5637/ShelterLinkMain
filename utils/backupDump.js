'use strict';

/**
 * Take one Postgres dump of ShelterLink's own tables, gzipped in memory.
 *
 * Only the `public` schema is dumped. On Supabase the same database also holds
 * Supabase's own schemas (auth, storage, realtime and so on). A dump with those
 * in it does not load into an ordinary Postgres, or into a new Supabase
 * project, which already has them.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { Transform, Writable } = require('stream');
const { pipeline } = require('stream/promises');

const DUMP_ARGS = ['--format=plain', '--schema=public', '--no-owner'];

function connectionParts(env = process.env) {
  if (env.DATABASE_URL) {
    const url = new URL(env.DATABASE_URL);
    return {
      host: url.hostname,
      port: url.port || '5432',
      user: decodeURIComponent(url.username || ''),
      password: decodeURIComponent(url.password || ''),
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    };
  }
  return {
    host: env.DB_HOST || 'localhost',
    port: String(env.DB_PORT || '5432'),
    user: env.DB_USER || 'postgres',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'shelterlink',
  };
}

function pgpassLine(parts) {
  const escape = (value) => String(value).replace(/\\/g, '\\\\').replace(/:/g, '\\:');
  return [parts.host, parts.port, '*', parts.user, parts.password].map(escape).join(':');
}

/**
 * Run fn with an environment the Postgres tools can connect with. The password
 * goes in a private file for as long as fn runs, never on a command line.
 */
async function withPgEnv(parts, fn, base = process.env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-pg-'));
  const passfile = path.join(dir, 'pgpass');
  try {
    fs.writeFileSync(passfile, `${pgpassLine(parts)}\n`, { mode: 0o600 });
    const env = {
      ...base,
      PGHOST: parts.host,
      PGPORT: String(parts.port),
      PGUSER: parts.user,
      PGDATABASE: parts.database,
      PGPASSFILE: passfile,
    };
    delete env.PGPASSWORD;
    return await fn(env);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Make the dump load anywhere, and count its rows on the way past.
 *
 * - Roles the grants and policies name are created first if missing.
 * - `CREATE SCHEMA public` fails on any normal database, which has one.
 * - Default privileges belong to the host's own roles, and a new Supabase
 *   project refuses them. They only affect tables made later.
 * - pg_dump 17 and newer sets transaction_timeout, which Postgres 16 and older
 *   do not know.
 *
 * Rows are never touched: nothing between COPY and \. is changed.
 */
function portableDump(roles, counts) {
  let carry = Buffer.alloc(0);
  let table = null;
  let started = false;
  const prelude = roles.map((role) => {
    const literal = `'${role.replace(/'/g, "''")}'`;
    return `DO $sl$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal}) THEN `
      + `EXECUTE format('CREATE ROLE %I NOLOGIN', ${literal}); `
      // The app switches to these roles, so its login has to belong to them.
      + `EXECUTE format('GRANT %I TO CURRENT_USER', ${literal}); END IF; END $sl$;\n`;
  }).join('');

  function line(buf) {
    if (table) {
      if (buf.length === 3 && buf[0] === 0x5c && buf[1] === 0x2e) table = null;
      else counts[table] += 1;
      return buf;
    }
    // Only lines this short can be ones we change.
    if (buf.length > 4096) return buf;
    const text = buf.toString('utf8');
    const copy = text.match(/^COPY public\.("[^"]+"|\S+) .*FROM stdin;\n$/);
    if (copy) {
      table = copy[1].replace(/"/g, '');
      counts[table] = 0;
      return buf;
    }
    if (text === 'CREATE SCHEMA public;\n') return Buffer.from('CREATE SCHEMA IF NOT EXISTS public;\n');
    if (text.startsWith('ALTER DEFAULT PRIVILEGES ')) return null;
    if (text === 'SET transaction_timeout = 0;\n') return null;
    return buf;
  }

  return new Transform({
    transform(chunk, _encoding, callback) {
      const out = [];
      if (!started) {
        started = true;
        out.push(Buffer.from(prelude));
      }
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      let from = 0;
      for (let at = data.indexOf(10, from); at !== -1; at = data.indexOf(10, from)) {
        const kept = line(data.subarray(from, at + 1));
        if (kept) out.push(kept);
        from = at + 1;
      }
      carry = Buffer.from(data.subarray(from));
      callback(null, Buffer.concat(out));
    },
    flush(callback) {
      callback(null, carry);
    },
  });
}

/** Roles that grants and policies on the public schema refer to. */
async function rolesInUse(parts) {
  const { Client } = require('pg');
  const local = ['localhost', '127.0.0.1', '::1'].includes(parts.host);
  const client = new Client({
    ...parts,
    port: Number(parts.port),
    // Same as config/database.js.
    ssl: local ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
  });
  await client.connect();
  try {
    const { rows } = await client.query(`
      WITH named AS (
        SELECT (aclexplode(relacl)).grantee AS oid FROM pg_class WHERE relnamespace = 'public'::regnamespace
        UNION SELECT (aclexplode(relacl)).grantor FROM pg_class WHERE relnamespace = 'public'::regnamespace
        UNION SELECT (aclexplode(proacl)).grantee FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        UNION SELECT (aclexplode(nspacl)).grantee FROM pg_namespace WHERE nspname = 'public'
        UNION SELECT unnest(polroles) FROM pg_policy
      )
      SELECT r.rolname FROM named JOIN pg_roles r USING (oid)
       WHERE r.rolname !~ '^pg_' ORDER BY r.rolname`);
    return rows.map((row) => row.rolname);
  } finally {
    await client.end().catch(() => {});
  }
}

/** @returns {Promise<{ gzipped: Buffer, tables: Record<string, number> }>} */
async function dumpGzip(parts = connectionParts()) {
  const roles = await rolesInUse(parts);
  return withPgEnv(parts, async (env) => {
    const child = spawn('pg_dump', DUMP_ARGS, { stdio: ['ignore', 'pipe', 'pipe'], env });
    const closed = new Promise((resolve, reject) => {
      child.on('error', (error) => reject(
        error.code === 'ENOENT' ? new Error('pg_dump is not installed here') : error
      ));
      child.on('close', resolve);
    });
    closed.catch(() => {}); // reported below
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const chunks = [];
    const tables = {};
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    });
    const [piped, exit] = await Promise.allSettled([
      pipeline(child.stdout, portableDump(roles, tables), zlib.createGzip(), sink),
      closed,
    ]);
    if (exit.status === 'rejected') throw exit.reason;
    if (exit.value !== 0) {
      throw new Error(`pg_dump exited with ${exit.value}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
    }
    if (piped.status === 'rejected') throw piped.reason;
    if (!Object.keys(tables).length) throw new Error('pg_dump returned no tables');
    return { gzipped: Buffer.concat(chunks), tables };
  });
}

module.exports = { connectionParts, dumpGzip, portableDump, withPgEnv };

'use strict';

/**
 * Ensures the vendored Pico and FullCalendar files exist and match their
 * pinned SRI checksums.
 *
 * The files are committed in the repo (SL-FIX-15), so a fresh clone works
 * offline: when a file already exists and matches, nothing is downloaded.
 * The CDN fetch below is only a repair path for a missing or corrupted
 * file. Runtime still serves them from /public so CSP stays
 * script-src 'self'.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { ROOT, VENDOR_FILES } = require('./vendor-manifest');

// How long one fetch attempt may take before it is abandoned, and how
// many attempts are made before giving up with manual instructions.
const FETCH_TIMEOUT_MS = 30000;
const FETCH_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

function sriSha384(buffer) {
  return `sha384-${crypto.createHash('sha384').update(buffer).digest('base64')}`;
}

function fileMatchesIntegrity(dest, integrity) {
  if (!fs.existsSync(dest)) return false;
  const actual = sriSha384(fs.readFileSync(dest));
  return actual === integrity;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function downloadOnce(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp`;
    const out = fs.createWriteStream(tmp);
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      out.close(() => {
        fs.unlink(tmp, () => reject(err));
      });
    };
    const req = https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          out.close(() => {
            fs.unlink(tmp, () => {
              downloadOnce(res.headers.location, dest).then(resolve, fail);
            });
          });
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error(`${url} -> HTTP ${res.statusCode}`));
          return;
        }
        res.pipe(out);
        out.on('finish', () => {
          if (settled) return;
          settled = true;
          out.close(() => {
            fs.renameSync(tmp, dest);
            resolve();
          });
        });
      })
      .on('error', fail);
    req.setTimeout(FETCH_TIMEOUT_MS, () => {
      req.destroy(new Error(`timed out after ${FETCH_TIMEOUT_MS / 1000}s fetching ${url}`));
    });
    out.on('error', fail);
  });
}

async function downloadWithRetries(url, dest) {
  let lastError;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
    try {
      await downloadOnce(url, dest);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < FETCH_ATTEMPTS) {
        console.error(
          `[ensure-vendor] attempt ${attempt}/${FETCH_ATTEMPTS} failed: ${error.message} — retrying in ${RETRY_DELAY_MS / 1000}s`
        );
        await sleep(RETRY_DELAY_MS);
      }
    }
  }
  throw lastError;
}

function manualDownloadInstructions(file) {
  const rel = path.relative(ROOT, file.dest);
  return (
    `could not fetch ${rel} from ${file.url} after ${FETCH_ATTEMPTS} attempts. ` +
    `Download it manually and save it as ${rel}, then re-run npm install:\n` +
    `  curl -fsSL -o ${rel} ${file.url}\n` +
    `The file must match this SRI sha384 digest:\n  ${file.integrity}\n` +
    `Check it with: node -e "const c=require('crypto'),f=require('fs');` +
    `console.log('sha384-'+c.createHash('sha384').update(f.readFileSync('${rel}')).digest('base64'))"`
  );
}

async function ensureFile(file) {
  const rel = path.relative(ROOT, file.dest);
  if (fileMatchesIntegrity(file.dest, file.integrity)) {
    console.log('vendor ok', rel);
    return;
  }
  if (fs.existsSync(file.dest)) {
    console.log('vendor checksum mismatch, refetch', rel);
    fs.unlinkSync(file.dest);
  } else {
    console.log('vendor fetch', rel);
  }
  try {
    await downloadWithRetries(file.url, file.dest);
  } catch (error) {
    throw new Error(
      `[ensure-vendor] ${manualDownloadInstructions(file)}\nLast error: ${error.message}`
    );
  }
  if (!fileMatchesIntegrity(file.dest, file.integrity)) {
    const actual = sriSha384(fs.readFileSync(file.dest));
    try {
      fs.unlinkSync(file.dest);
    } catch {
      /* ignore */
    }
    throw new Error(
      `integrity mismatch for ${rel}: expected ${file.integrity}, got ${actual}. ` +
        manualDownloadInstructions(file)
    );
  }
  console.log('vendor verified', rel);
}

async function main() {
  for (const file of VENDOR_FILES) {
    await ensureFile(file);
  }
}

module.exports = { sriSha384, fileMatchesIntegrity, ensureFile, VENDOR_FILES };

if (require.main === module) {
  main().catch((error) => {
    console.error('[ensure-vendor]', error.message);
    process.exit(1);
  });
}

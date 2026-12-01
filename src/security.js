// Tokens, signed participant cookies, cookie parsing and a small rate-limit bucket.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function generateAdminToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function tokenMatches(token, expectedHash) {
  if (typeof token !== 'string' || !token || token.length > 200) return false;
  if (typeof expectedHash !== 'string' || !expectedHash) return false;
  const actual = Buffer.from(hashToken(token));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

const MIN_SECRET_LENGTH = 32;

// The secret signs the browser cookie and derives participant ids. Prefer SESSION_SECRET;
// otherwise keep one in the data dir so identities survive a restart whenever the data dir does.
function loadSecret(dataDir, provided) {
  if (provided) {
    const secret = String(provided);
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters. Remove it to have one generated.`);
    }
    return secret;
  }
  const file = path.join(dataDir, 'secret.key');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= MIN_SECRET_LENGTH) return existing;
  } catch { /* not created yet */ }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
  } catch (e) {
    console.error('Could not store the session secret; participant identities will reset on restart:', e.message);
  }
  return secret;
}

const hmac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('base64url');

function newBrowserId() {
  return crypto.randomBytes(12).toString('base64url');
}

// Value of the single identity cookie: a random browser id plus the server's signature.
function signBrowser(secret, browserId) {
  return `${browserId}.${hmac(secret, `browser:${browserId}`)}`;
}

// Returns the browser id if the cookie value was issued by this server.
function verifyBrowser(secret, value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const browserId = value.slice(0, dot);
  if (!/^[\w-]{8,40}$/.test(browserId)) return null;
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(hmac(secret, `browser:${browserId}`));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return browserId;
}

// The participant id a browser has in one meeting. It is derived, never stored in the cookie:
// ids differ between meetings (so they cannot be correlated or replayed elsewhere) and between
// two meetings that reuse a code (the creation time is part of it).
function participantIdFor(secret, meeting, browserId) {
  return `p${hmac(secret, `participant:${meeting.id}:${meeting.createdAt}:${browserId}`).slice(0, 22)}`;
}

// All values a Cookie header carries for `name`, decoded. Malformed pairs are skipped, never
// thrown, and duplicates are all returned so a planted bad one cannot shadow the real one.
function cookieValues(header, name) {
  const values = [];
  if (typeof header !== 'string' || !header) return values;
  for (const part of header.slice(0, 8192).split(';')) {
    const i = part.indexOf('=');
    if (i === -1 || part.slice(0, i).trim() !== name) continue;
    try {
      values.push(decodeURIComponent(part.slice(i + 1).trim()));
    } catch { /* ignore undecodable value */ }
  }
  return values;
}

// Token bucket: `capacity` events at once, refilled at `perSecond`.
function createBucket(capacity, perSecond) {
  let tokens = capacity;
  let last = Date.now();
  return {
    take() {
      const now = Date.now();
      tokens = Math.min(capacity, tokens + ((now - last) / 1000) * perSecond);
      last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

module.exports = {
  generateAdminToken,
  hashToken,
  tokenMatches,
  loadSecret,
  newBrowserId,
  signBrowser,
  verifyBrowser,
  participantIdFor,
  cookieValues,
  createBucket,
  MIN_SECRET_LENGTH,
};

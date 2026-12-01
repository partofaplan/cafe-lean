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

// The secret signs participant cookies. Prefer SESSION_SECRET; otherwise keep one in the data dir
// so identities survive a restart whenever the data dir does.
function loadSecret(dataDir, provided) {
  if (provided) return String(provided);
  const file = path.join(dataDir, 'secret.key');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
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

function sign(secret, meetingId, participantId) {
  return crypto.createHmac('sha256', secret).update(`${meetingId}:${participantId}`).digest('base64url');
}

function signParticipant(secret, meetingId, participantId) {
  return `${participantId}.${sign(secret, meetingId, participantId)}`;
}

// Returns the participant id if the cookie value was issued by this server for this meeting.
function verifyParticipant(secret, meetingId, value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const participantId = value.slice(0, dot);
  if (!/^[a-z0-9]{6,32}$/.test(participantId)) return null;
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(secret, meetingId, participantId));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return participantId;
}

// Tolerant cookie parser: malformed pairs are skipped instead of throwing.
function parseCookie(header) {
  const out = Object.create(null);
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.slice(0, 8192).split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const key = part.slice(0, i).trim();
    if (!key || key in out) continue;
    try {
      out[key] = decodeURIComponent(part.slice(i + 1).trim());
    } catch { /* ignore undecodable value */ }
  }
  return out;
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
  signParticipant,
  verifyParticipant,
  parseCookie,
  createBucket,
};

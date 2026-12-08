import crypto from 'node:crypto';
import { config } from './config.js';

const COOKIE_NAME = 'vd_session';
const KEY = crypto.scryptSync(config.sessionSecret, 'vaultdav-session-key', 32);

const sessions = new Map();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decrypt(payload) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
}

/**
 * Create a session. Credentials are encrypted in memory and never leave the
 * server: the browser only ever holds an opaque random token.
 */
export function createSession({ server, root, username, password }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  sessions.set(token, {
    token,
    server,
    root,
    username,
    secret: encrypt(JSON.stringify({ username, password })),
    createdAt: now,
    expiresAt: now + config.sessionTtlMs,
  });
  return { token, username, server, root };
}

export function getSession(token) {
  if (!token) return null;
  const entry = sessions.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  // Sliding expiry, refreshed at most once a minute to avoid churn.
  if (entry.expiresAt - Date.now() < config.sessionTtlMs - 60_000) {
    entry.expiresAt = Date.now() + config.sessionTtlMs;
  }
  let credentials;
  try {
    credentials = JSON.parse(decrypt(entry.secret));
  } catch {
    sessions.delete(token);
    return null;
  }
  return {
    token: entry.token,
    server: entry.server,
    root: entry.root,
    username: entry.username,
    password: credentials.password,
    expiresAt: entry.expiresAt,
  };
}

export function destroySession(token) {
  if (token) sessions.delete(token);
}

export function readCookie(req) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== COOKIE_NAME) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

export function sessionCookie(token) {
  const maxAge = Math.floor(config.sessionTtlMs / 1000);
  return [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
    config.secureCookies ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${config.secureCookies ? '; Secure' : ''}`;
}

// Drop expired sessions periodically.
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(token);
  }
}, 60_000);
sweeper.unref?.();

import { config } from './config.js';

/** A client-visible error with an HTTP status. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Turn a client supplied path ("a/b c/d.txt") into a list of safe segments.
 * Rejects traversal, absolute paths, control characters and ".", "..", "".
 */
export function parsePath(raw) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'string') throw new HttpError(400, 'Invalid path.');
  if (raw.length > 4096) throw new HttpError(400, 'Path is too long.');

  // Accept both "a/b" and "/a/b", plus fully encoded input.
  let value = raw;
  try {
    if (/%[0-9a-f]{2}/i.test(value)) value = decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'Malformed path encoding.');
  }

  value = value.replace(/\\/g, '/');
  const segments = value.split('/').filter((part) => part !== '');
  const clean = [];

  for (const segment of segments) {
    if (segment === '.' || segment === '..') throw new HttpError(400, 'Path traversal is not allowed.');
    if (segment.length > 255) throw new HttpError(400, 'A name in this path is too long.');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(segment)) throw new HttpError(400, 'A name in this path contains invalid characters.');
    if (segment === '.') continue;
    clean.push(segment);
  }

  if (clean.length > 64) throw new HttpError(400, 'Path is nested too deeply.');
  return clean;
}

/** A single name (file or folder) coming from a form field. */
export function parseName(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'A name is required.');
  const name = raw.trim();
  if (!name) throw new HttpError(400, 'A name is required.');
  if (name.length > 255) throw new HttpError(400, 'That name is too long.');
  if (name === '.' || name === '..') throw new HttpError(400, 'That name is not allowed.');
  if (/[/\\\u0000-\u001f\u007f]/.test(name)) {
    throw new HttpError(400, 'Names cannot contain slashes or control characters.');
  }
  return name;
}

/**
 * Validate a Nextcloud base URL supplied by a user. Only used when the
 * deployment explicitly allows a custom server.
 */
export function parseServerUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'A server address is required.');
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new HttpError(400, 'That does not look like a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, 'The server address must start with http:// or https://');
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';

  const host = url.hostname.toLowerCase();
  // Cloud instance metadata endpoints must never be reachable through the proxy.
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    throw new HttpError(400, 'That host is not allowed.');
  }
  if (config.allowedHosts.length && !config.allowedHosts.includes(host)) {
    throw new HttpError(403, 'That host is not on the allow list.');
  }

  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

/** Fixed-window limiter used to slow down password guessing. */
export class AttemptLimiter {
  constructor({ max, windowMs }) {
    this.max = max;
    this.windowMs = windowMs;
    this.entries = new Map();
    const timer = setInterval(() => this.sweep(), Math.max(windowMs, 30_000));
    timer.unref?.();
  }

  state(key) {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    return entry;
  }

  blocked(key) {
    return this.state(key).count >= this.max;
  }

  retryAfterSeconds(key) {
    return Math.max(1, Math.ceil((this.state(key).resetAt - Date.now()) / 1000));
  }

  fail(key) {
    this.state(key).count += 1;
  }

  reset(key) {
    this.entries.delete(key);
  }

  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
  }
}

const CSRF_HEADER = 'x-requested-with';
const CSRF_VALUE = 'vaultdav';

/** Every client-side API call sends this header. */
export const csrfHeader = { name: CSRF_HEADER, value: CSRF_VALUE };

function candidateHosts(req) {
  const hosts = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    for (const part of value.split(',')) {
      const host = part.trim().toLowerCase();
      if (host) hosts.add(host);
    }
  };
  add(req.headers.host);
  add(req.headers['x-forwarded-host']);
  add(req.headers['x-forwarded-server']);
  const forwarded = req.headers.forwarded;
  if (typeof forwarded === 'string') {
    const match = /host="?([^";,]+)/i.exec(forwarded);
    if (match) add(match[1]);
  }
  return hosts;
}

/**
 * Reject cross-site state-changing requests.
 *
 * SameSite=Strict cookies stop most of this already. On top of that a request
 * is accepted when either:
 *  - its Origin matches the host we were reached on (also behind a proxy that
 *    rewrites Host), or
 *  - it carries the custom X-Requested-With header our own JavaScript sets.
 *    A cross-origin page cannot send that header without a successful CORS
 *    preflight, which this server never grants.
 */
export function isSameOrigin(req) {
  const presented = req.headers[CSRF_HEADER];
  if (typeof presented === 'string' && presented.toLowerCase() === CSRF_VALUE) return true;

  const origin = req.headers.origin;
  if (!origin) {
    // A browser always sends Origin on cross-origin writes, so a missing one
    // means a same-origin or non-browser client. Cookies are SameSite=Strict.
    return true;
  }

  let originHost;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  if (candidateHosts(req).has(originHost)) return true;

  console.warn('[vaultdav] blocked a cross-site request from origin', originHost);
  return false;
}

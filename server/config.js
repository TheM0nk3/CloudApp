import process from 'node:process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load .env from the project root before anything reads process.env.
const envFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (typeof process.loadEnvFile === 'function' && existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`[vaultdav] Could not read .env: ${error.message}`);
  }
}

const bool = (value, fallback = false) => {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
};

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const trimUrl = (value) => String(value || '').trim().replace(/\/+$/, '');

const trimPath = (value) =>
  String(value || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

export const config = {
  port: num(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',

  // When set, the server is pinned to this Nextcloud instance and the client
  // cannot point the proxy anywhere else. This is the recommended setup and it
  // removes any server-side request forgery surface.
  ncUrl: trimUrl(process.env.NC_URL),
  // Folder inside the signed-in user's home that this app exposes.
  root: trimPath(process.env.NC_ROOT || 'DB'),

  // Only used when NC_URL is empty: lets the login form supply the server.
  allowCustomServer: bool(process.env.ALLOW_CUSTOM_SERVER, false),
  allowedHosts: String(process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),

  sessionSecret: process.env.SESSION_SECRET || '',
  sessionTtlMs: num(process.env.SESSION_TTL_HOURS, 12) * 60 * 60 * 1000,
  secureCookies: bool(process.env.SECURE_COOKIES, false),

  maxUploadBytes: num(process.env.MAX_UPLOAD_MB, 2048) * 1024 * 1024,

  loginMaxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 8),
  loginWindowMs: num(process.env.LOGIN_WINDOW_MINUTES, 10) * 60 * 1000,

  // Activity log (who did what, when). Append-only text file on the server.
  logFile: process.env.LOG_FILE || 'logs/activity.log',
  // IANA time zone used for the timestamps, e.g. Europe/Prague. Empty = server's own.
  logTimeZone: String(process.env.LOG_TIMEZONE || '').trim(),
  // Also echo each log line to the terminal.
  logToConsole: bool(process.env.LOG_TO_CONSOLE, false),
  // Usernames allowed to open the activity log in the web app (comma separated).
  // Empty = nobody can read it in the browser (the file on the server still works).
  logViewers: String(process.env.LOG_VIEWERS || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean),
};

export const generatedSecret = !config.sessionSecret;

if (generatedSecret) {
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn(
    '[vaultdav] SESSION_SECRET is not set - using a random key for this process.\n' +
      '           Sessions will be dropped on every restart. Set SESSION_SECRET in .env for production.'
  );
}

if (!config.ncUrl && !config.allowCustomServer) {
  console.warn(
    '[vaultdav] NC_URL is not set. The login screen will ask for a server address,\n' +
      '           but ALLOW_CUSTOM_SERVER is off so that will be rejected.\n' +
      '           Set NC_URL (and optionally ALLOW_CUSTOM_SERVER=true) in .env.'
  );
}

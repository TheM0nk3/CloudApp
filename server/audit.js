import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

/**
 * Activity log. One line per action, in the format:
 *
 *   user; what they did at 11:30 am 21st of December 2026
 *
 * e.g.  antonino; changed the location of "x" from /a/b into /c at 11:30 am 21st of December 2026
 *
 * The file is append-only and lives on the server (default: logs/activity.log).
 * Passwords and file contents are never written to it.
 */

const logFile = path.resolve(config.logFile);
try {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
} catch (error) {
  console.error(`[vaultdav] Cannot create the log folder: ${error.message}`);
}

function ordinal(day) {
  const n = Number(day);
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

function formatTime(date, timeZone) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || undefined,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).formatToParts(date);
  } catch {
    // Bad LOG_TIMEZONE value: fall back to the server's own time zone.
    return formatTime(date, undefined);
  }
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '';
  const period = get('dayPeriod').toLowerCase();
  return `${get('hour')}:${get('minute')} ${period} ${ordinal(get('day'))} of ${get('month')} ${get('year')}`;
}

// Keep one action on one line, whatever a user typed into a name or field.
// eslint-disable-next-line no-control-regex
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, 300);

/** "/folder/sub/file.txt" style display path (root-relative). */
export const shown = (segments) => `/${[].concat(segments ?? []).join('/')}`;

/** Name in quotes, e.g. "notes.txt". */
export const q = (name) => `"${clean(name)}"`;

/**
 * Record something a user did.
 * @param {string} user    who did it
 * @param {string} action  what they did, in plain words, e.g. `deleted "a.txt" from /docs`
 */
export function logActivity(user, action) {
  const line = `${clean(user) || 'unknown'}; ${clean(action)} at ${formatTime(new Date(), config.logTimeZone)}\n`;
  if (config.logToConsole) process.stdout.write(`[activity] ${line}`);
  fs.appendFile(logFile, line, (error) => {
    if (error) console.error(`[vaultdav] Could not write to the activity log: ${error.message}`);
  });
}

export const __test = { formatTime, ordinal };

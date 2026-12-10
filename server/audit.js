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

/** May this (already signed-in) user read the activity log in the browser? */
export const canViewLog = (username) => config.logViewers.includes(String(username ?? '').trim().toLowerCase());

// Only the newest part of a very large log is read, so the page stays fast.
const MAX_READ_BYTES = 4 * 1024 * 1024;

const LINE = /^(.*?); (.*) at (\d{1,2}:\d{2} [ap]m \d{1,2}(?:st|nd|rd|th) of [A-Za-z]+ \d{4})$/;

function parseLine(line) {
  const match = LINE.exec(line);
  return match ? { user: match[1], action: match[2], time: match[3] } : { user: '', action: line, time: '' };
}

/**
 * Newest-first page of the log, optionally filtered. Every search word has to
 * appear somewhere in the line (user, action, file name or date).
 */
export async function readActivity({ limit = 100, offset = 0, query = '' } = {}) {
  let text = '';
  let truncated = false;
  try {
    const handle = await fs.promises.open(logFile, 'r');
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, size - MAX_READ_BYTES);
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      text = buffer.toString('utf8');
      truncated = start > 0;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: [], total: 0, truncated: false };
    throw error;
  }

  let lines = text.split('\n').filter(Boolean);
  if (truncated) lines.shift(); // the first line is probably cut in half
  lines.reverse();

  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    lines = lines.filter((line) => {
      const lower = line.toLowerCase();
      return terms.every((term) => lower.includes(term));
    });
  }

  return {
    entries: lines.slice(offset, offset + limit).map(parseLine),
    total: lines.length,
    truncated,
  };
}

export const __test = { formatTime, ordinal, parseLine };

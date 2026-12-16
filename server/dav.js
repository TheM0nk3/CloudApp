import { XMLParser } from 'fast-xml-parser';

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:getcontenttype/>
    <d:getetag/>
  </d:prop>
</d:propfind>`;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

const MAX_LISTING_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours

export class DavError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function basicAuth(session) {
  return `Basic ${Buffer.from(`${session.username}:${session.password}`, 'utf8').toString('base64')}`;
}

function rootPath(session) {
  const root = session.root ? `/${session.root.split('/').map(encodeURIComponent).join('/')}` : '';
  return `/remote.php/dav/files/${encodeURIComponent(session.username)}${root}`;
}

function davUrl(session, segments = []) {
  const suffix = segments.length ? `/${segments.map(encodeURIComponent).join('/')}` : '';
  return `${session.server}${rootPath(session)}${suffix}`;
}

async function davRequest(session, method, segments, options = {}) {
  const { headers = {}, body, timeout = REQUEST_TIMEOUT_MS } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const hasStream = body !== undefined && typeof body !== 'string';
    const response = await fetch(davUrl(session, segments), {
      method,
      headers: { Authorization: basicAuth(session), ...headers },
      body,
      signal: controller.signal,
      redirect: 'follow',
      ...(hasStream ? { duplex: 'half' } : {}),
    });
    return response;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new DavError(504, 'The Nextcloud server did not respond in time.');
    }
    throw new DavError(502, 'Could not reach the Nextcloud server.');
  } finally {
    clearTimeout(timer);
  }
}

/** Convert a DAV href into path segments relative to this app's root. */
function hrefToSegments(href, session) {
  if (typeof href !== 'string' || !href) return null;
  let pathname;
  try {
    pathname = new URL(href, `${session.server}/`).pathname;
  } catch {
    return null;
  }
  const prefix = rootPath(session);
  if (pathname === prefix || pathname === `${prefix}/`) return [];
  if (!pathname.startsWith(`${prefix}/`)) return null;
  return pathname
    .slice(prefix.length + 1)
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
}

function pickProp(response) {
  const propstats = response.propstat === undefined ? [] : [].concat(response.propstat);
  for (const stat of propstats) {
    const status = String(stat.status || '');
    if (status.includes('200') && stat.prop) return stat.prop;
  }
  return propstats[0]?.prop || {};
}

function toItem(response, session) {
  const segments = hrefToSegments(response.href, session);
  if (!segments || segments.length === 0) return null;

  const prop = pickProp(response);
  const isDir = prop.resourcetype !== undefined && prop.resourcetype !== null && typeof prop.resourcetype === 'object' && 'collection' in prop.resourcetype;
  const displayName = typeof prop.displayname === 'string' && prop.displayname.trim() ? prop.displayname.trim() : segments[segments.length - 1];
  const size = Number.parseInt(String(prop.getcontentlength ?? ''), 10);
  const modified = prop.getlastmodified ? new Date(String(prop.getlastmodified)) : null;

  return {
    name: displayName,
    path: segments.join('/'),
    segments,
    dir: isDir,
    size: Number.isFinite(size) ? size : 0,
    modified: modified && !Number.isNaN(modified.getTime()) ? modified.toISOString() : null,
    mime: typeof prop.getcontenttype === 'string' ? prop.getcontenttype : '',
    etag: typeof prop.getetag === 'string' ? prop.getetag.replace(/"/g, '') : '',
  };
}

/** List a folder (Depth: 1). */
export async function list(session, segments) {
  const response = await davRequest(session, 'PROPFIND', segments, {
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
  });

  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to open this folder.');
  if (response.status === 404) throw new DavError(404, 'That folder no longer exists.');
  if (response.status !== 207) throw new DavError(response.status, `The server rejected the request (${response.status}).`);

  const text = await response.text();
  if (text.length > MAX_LISTING_BYTES) throw new DavError(502, 'That folder listing is too large to display.');

  let parsed;
  try {
    parsed = parser.parse(text);
  } catch {
    throw new DavError(502, 'The server returned a response that could not be read.');
  }

  const multistatus = parsed?.multistatus;
  if (!multistatus) return [];

  const responses = [].concat(multistatus.response ?? []);
  const selfPath = segments.join('/');
  const items = [];
  for (const entry of responses) {
    const item = toItem(entry, session);
    // The listing always includes the folder itself; never show it as a child.
    if (item && item.path !== selfPath) items.push(item);
  }
  return items;
}

/** True when the path exists. */
export async function exists(session, segments) {
  const response = await davRequest(session, 'PROPFIND', segments, {
    headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
  });
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  return response.status === 207;
}

/** Verify credentials and that the configured root folder is reachable. */
export async function probe({ server, root, username, password }) {
  const session = { server, root, username, password };
  const response = await davRequest(session, 'PROPFIND', [], {
    headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
    timeout: 15_000,
  });

  if (response.status === 401) throw new DavError(401, 'Incorrect username or password.');
  if (response.status === 403) throw new DavError(403, 'This account cannot access that folder.');
  if (response.status === 404) throw new DavError(404, 'The folder is missing from that account.');
  if (response.status !== 207) throw new DavError(502, `The server answered with ${response.status}.`);
}

/** Make a folder. */
export async function mkdir(session, segments) {
  const response = await davRequest(session, 'MKCOL', segments);
  if (response.status === 201) return;
  if (response.status === 405) throw new DavError(409, 'Something with that name already exists.');
  if (response.status === 409) throw new DavError(409, 'The parent folder does not exist.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to create folders here.');
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  throw new DavError(response.status, `Could not create the folder (${response.status}).`);
}

/** Move or rename. The destination is always built on the server. */
export async function move(session, fromSegments, toSegments, { overwrite = false } = {}) {
  const response = await davRequest(session, 'MOVE', fromSegments, {
    headers: {
      Destination: davUrl(session, toSegments),
      Overwrite: overwrite ? 'T' : 'F',
    },
  });
  if (response.status === 201 || response.status === 204) return;
  if (response.status === 412) throw new DavError(409, 'A file or folder with that name already exists.');
  if (response.status === 404) throw new DavError(404, 'The item no longer exists.');
  if (response.status === 409) throw new DavError(409, 'The destination folder does not exist.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to move this item.');
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  throw new DavError(response.status, `Could not move the item (${response.status}).`);
}

/** Delete a file or folder. */
export async function remove(session, segments) {
  const response = await davRequest(session, 'DELETE', segments);
  if (response.status === 204 || response.status === 200) return;
  if (response.status === 404) throw new DavError(404, 'That item no longer exists.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to delete this item.');
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  throw new DavError(response.status, `Could not delete the item (${response.status}).`);
}

/** Fetch a file. The caller streams and closes the body. */
export async function download(session, segments) {
  const response = await davRequest(session, 'GET', segments, { timeout: 120_000 });
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to read this file.');
  if (response.status === 404) throw new DavError(404, 'That file no longer exists.');
  if (!response.ok) throw new DavError(response.status, `Could not download the file (${response.status}).`);
  return response;
}

/** Upload / overwrite a file by streaming the request body upstream. */
export async function upload(session, segments, body, contentType) {
  const headers = {};
  if (contentType) headers['Content-Type'] = contentType;
  // The timer covers the whole transfer, so it has to allow for a big file on a slow link.
  const response = await davRequest(session, 'PUT', segments, { headers, body, timeout: UPLOAD_TIMEOUT_MS });
  if (response.status === 201 || response.status === 204 || response.status === 200) {
    try {
      await response.arrayBuffer();
    } catch {
      /* body is irrelevant on success */
    }
    return;
  }
  if (response.status === 401) throw new DavError(401, 'Your Nextcloud session is no longer valid. Sign in again.');
  if (response.status === 403) throw new DavError(403, 'You do not have permission to write here.');
  if (response.status === 409) throw new DavError(409, 'The destination folder does not exist.');
  if (response.status === 507) throw new DavError(507, 'There is not enough storage space for that file.');
  if (response.status === 413) throw new DavError(413, 'The server rejected the file as too large.');
  throw new DavError(response.status, `Upload failed (${response.status}).`);
}

/** A presigned-free direct link is not offered on purpose: all reads go through the proxy. */
export function isInlineSafe(mime) {
  if (!mime) return false;
  const type = mime.split(';')[0].trim().toLowerCase();
  if (type.startsWith('image/')) return !type.includes('svg');
  if (type.startsWith('video/')) return true;
  if (type.startsWith('audio/')) return true;
  return type === 'application/pdf';
}

import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { config } from './config.js';
import * as dav from './dav.js';
import { canViewLog, logActivity, q, readActivity, shown } from './audit.js';
import {
  AttemptLimiter,
  HttpError,
  clientIp,
  isSameOrigin,
  parseName,
  parsePath,
  parseServerUrl,
} from './security.js';
import {
  clearCookie,
  createSession,
  destroySession,
  getSession,
  readCookie,
  sessionCookie,
} from './session.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const loginLimiter = new AttemptLimiter({
  max: config.loginMaxAttempts,
  windowMs: config.loginWindowMs,
});

// ---------------------------------------------------------------- headers ---
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "style-src 'self'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
      "media-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (config.secureCookies) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});

// CSRF defence in depth: state changing requests must come from our own origin.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (!isSameOrigin(req)) return res.status(403).json({ error: 'Cross-site request blocked.' });
  next();
});

app.use(express.json({ limit: '64kb' }));

// -------------------------------------------------------------- helpers -----
const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const auth = (req, res, next) => {
  const session = getSession(readCookie(req));
  if (!session) return res.status(401).json({ error: 'Not signed in.', code: 'unauthenticated' });
  req.session = session;
  next();
};

const publicSession = (session) => ({
  authenticated: true,
  username: session.username,
  root: session.root,
  server: session.server,
  canViewLog: canViewLog(session.username),
  expiresAt: new Date(session.expiresAt).toISOString(),
});

function contentDisposition(filename, inline) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

// --------------------------------------------------------------- session ----
app.get('/api/session', (req, res) => {
  const session = getSession(readCookie(req));
  res.setHeader('Cache-Control', 'no-store');
  if (!session) {
    return res.json({
      authenticated: false,
      lockedServer: config.ncUrl || '',
      root: config.root,
      allowCustomServer: !config.ncUrl && config.allowCustomServer,
    });
  }
  res.json({ ...publicSession(session), lockedServer: config.ncUrl || '', allowCustomServer: false });
});

app.post(
  '/api/login',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    if (loginLimiter.blocked(ip)) {
      const retry = loginLimiter.retryAfterSeconds(ip);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: `Too many attempts. Try again in ${retry} seconds.` });
    }

    const { username, password, server } = req.body ?? {};
    if (typeof username !== 'string' || !username.trim()) throw new HttpError(400, 'Enter your username.');
    if (typeof password !== 'string' || !password) throw new HttpError(400, 'Enter your password.');
    if (username.length > 128 || password.length > 512) throw new HttpError(400, 'Those credentials are too long.');

    let baseUrl = config.ncUrl;
    if (!baseUrl) {
      if (!config.allowCustomServer) {
        throw new HttpError(500, 'No Nextcloud server is configured on this app. Set NC_URL.');
      }
      baseUrl = parseServerUrl(server);
    }

    const cleanUsername = username.trim();
    try {
      await dav.probe({ server: baseUrl, root: config.root, username: cleanUsername, password });
    } catch (error) {
      logActivity(cleanUsername, `failed to sign in (${error?.message || 'unknown error'})`);
      throw error;
    }

    loginLimiter.reset(ip);
    const created = createSession({ server: baseUrl, root: config.root, username: cleanUsername, password });
    logActivity(cleanUsername, 'signed in');
    res.setHeader('Set-Cookie', sessionCookie(created.token));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...publicSession(getSession(created.token)), lockedServer: config.ncUrl || '' });
  })
);

app.post('/api/logout', (req, res) => {
  const session = getSession(readCookie(req));
  if (session) logActivity(session.username, 'signed out');
  destroySession(readCookie(req));
  res.setHeader('Set-Cookie', clearCookie());
  res.json({ ok: true });
});

// ----------------------------------------------------------------- files ----
app.get(
  '/api/files',
  auth,
  asyncRoute(async (req, res) => {
    const segments = parsePath(req.query.path);
    const items = await dav.list(req.session, segments);
    const breadcrumbs = segments.map((name, index) => ({
      name,
      path: segments.slice(0, index + 1).join('/'),
    }));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      path: segments.join('/'),
      segments,
      breadcrumbs,
      root: req.session.root,
      items: items.sort((a, b) => {
        if (a.dir !== b.dir) return a.dir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      }),
    });
  })
);

app.get(
  '/api/file',
  auth,
  asyncRoute(async (req, res) => {
    const segments = parsePath(req.query.path);
    if (!segments.length) throw new HttpError(400, 'A file path is required.');

    const upstream = await dav.download(req.session, segments);
    const filename = segments[segments.length - 1];
    const upstreamType = upstream.headers.get('content-type') || 'application/octet-stream';
    const wantsDownload = req.query.download === '1';
    const inline = !wantsDownload && dav.isInlineSafe(upstreamType);

    res.setHeader('Content-Type', inline ? upstreamType : 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(filename, inline));
    // Node's fetch transparently un-gzips the body. If Nextcloud compressed it,
    // its Content-Length describes the *compressed* size, so forwarding it makes
    // the browser cut the file off after that many bytes. Only trust the length
    // when the body was not compressed; otherwise let Express stream it chunked.
    const length = upstream.headers.get('content-length');
    const encoding = upstream.headers.get('content-encoding');
    if (length && (!encoding || encoding.toLowerCase() === 'identity')) {
      res.setHeader('Content-Length', length);
    }
    if (wantsDownload) {
      logActivity(req.session.username, `downloaded ${q(filename)} from ${shown(segments.slice(0, -1))}`);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!upstream.body) return res.end();
    try {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch {
      res.destroy();
    }
  })
);

app.put(
  '/api/file',
  auth,
  asyncRoute(async (req, res) => {
    const segments = parsePath(req.query.path);
    if (!segments.length) throw new HttpError(400, 'A file path is required.');

    const declared = Number.parseInt(req.headers['content-length'] || '', 10);
    if (Number.isFinite(declared) && declared > config.maxUploadBytes) {
      throw new HttpError(413, `Files are limited to ${Math.round(config.maxUploadBytes / (1024 * 1024))} MB.`);
    }

    const overwrite = req.query.overwrite === '1';
    const alreadyExisted = await dav.exists(req.session, segments);
    if (!overwrite && alreadyExisted) {
      throw new HttpError(409, 'A file with that name already exists.');
    }

    let received = 0;
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > config.maxUploadBytes) {
          callback(new HttpError(413, `Files are limited to ${Math.round(config.maxUploadBytes / (1024 * 1024))} MB.`));
          return;
        }
        callback(null, chunk);
      },
    });

    // Remember if the browser (not Nextcloud) was the one that went away.
    let clientDropped = false;
    const onDrop = () => {
      if (req.complete) return;
      clientDropped = true;
      limiter.destroy(new Error('Client aborted the upload.'));
    };
    req.on('aborted', onDrop);
    req.on('close', onDrop);
    req.pipe(limiter);

    const fileName = segments[segments.length - 1];
    const folder = shown(segments.slice(0, -1));
    try {
      await dav.upload(req.session, segments, limiter, req.headers['content-type'] || 'application/octet-stream');
    } catch (error) {
      // Write the real reason into the activity log: the browser only ever sees "interrupted".
      const reason = clientDropped
        ? 'the connection from the browser dropped'
        : error?.message || 'unknown error';
      const megabytes = (received / (1024 * 1024)).toFixed(1);
      logActivity(req.session.username, `failed to upload ${q(fileName)} to ${folder} after ${megabytes} MB (${reason})`);
      throw error;
    }
    logActivity(
      req.session.username,
      alreadyExisted
        ? `saved changes to ${q(fileName)} in ${folder}`
        : `added the file ${q(fileName)} to ${folder}`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, path: segments.join('/'), bytes: received });
  })
);

app.post(
  '/api/folder',
  auth,
  asyncRoute(async (req, res) => {
    const parent = parsePath(req.body?.path);
    const name = parseName(req.body?.name);
    await dav.mkdir(req.session, [...parent, name]);
    logActivity(req.session.username, `created the folder ${q(name)} in ${shown(parent)}`);
    res.json({ ok: true, path: [...parent, name].join('/') });
  })
);

app.post(
  '/api/rename',
  auth,
  asyncRoute(async (req, res) => {
    const from = parsePath(req.body?.path);
    if (!from.length) throw new HttpError(400, 'The root folder cannot be renamed.');
    const name = parseName(req.body?.name);
    const target = [...from.slice(0, -1), name];
    if (target.join('/') === from.join('/')) return res.json({ ok: true, path: from.join('/') });
    await dav.move(req.session, from, target);
    logActivity(
      req.session.username,
      `renamed ${q(from[from.length - 1])} to ${q(name)} in ${shown(from.slice(0, -1))}`
    );
    res.json({ ok: true, path: target.join('/') });
  })
);

app.post(
  '/api/move',
  auth,
  asyncRoute(async (req, res) => {
    const from = parsePath(req.body?.path);
    if (!from.length) throw new HttpError(400, 'The root folder cannot be moved.');
    const toDir = parsePath(req.body?.to);
    // Refuse to move a folder inside itself.
    if (toDir.length >= from.length && from.every((segment, index) => toDir[index] === segment)) {
      throw new HttpError(400, 'A folder cannot be moved inside itself.');
    }
    const target = [...toDir, from[from.length - 1]];
    await dav.move(req.session, from, target);
    logActivity(
      req.session.username,
      `changed the location of ${q(from[from.length - 1])} from ${shown(from.slice(0, -1))} into ${shown(toDir)}`
    );
    res.json({ ok: true, path: target.join('/') });
  })
);

app.delete(
  '/api/delete',
  auth,
  asyncRoute(async (req, res) => {
    const segments = parsePath(req.query.path);
    if (!segments.length) throw new HttpError(400, 'The root folder cannot be deleted.');
    await dav.remove(req.session, segments);
    logActivity(
      req.session.username,
      `deleted ${q(segments[segments.length - 1])} from ${shown(segments.slice(0, -1))}`
    );
    res.json({ ok: true });
  })
);

// ------------------------------------------------------------ activity log --
app.get(
  '/api/log',
  auth,
  asyncRoute(async (req, res) => {
    if (!canViewLog(req.session.username)) {
      throw new HttpError(403, 'You do not have access to the activity log.');
    }
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    res.setHeader('Cache-Control', 'no-store');
    res.json(await readActivity({ limit, offset, query }));
  })
);

// --------------------------------------------------------------- static -----
app.use(
  express.static(publicDir, {
    index: 'index.html',
    etag: true,
    lastModified: true,
    // Assets are not content-hashed, so always revalidate: an update is picked
    // up on the next load instead of being served stale for an hour.
    setHeaders(res, filePath) {
      if (filePath.endsWith('manifest.json')) {
        res.setHeader('Content-Type', 'application/manifest+json');
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(html|json|webmanifest|svg)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      }
    },
  })
);

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(publicDir, 'index.html'));
});

// --------------------------------------------------------------- errors -----
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  res.status(404).send('Not found');
});

app.use((error, req, res, _next) => {
  const status = Number.isInteger(error?.status) ? error.status : error instanceof HttpError ? error.status : 500;
  if (status >= 500) console.error('[vaultdav]', error?.message || error);
  if (res.headersSent) return res.destroy();
  const message =
    status >= 500 && !(error instanceof HttpError) && !(error instanceof dav.DavError)
      ? 'Something went wrong on the server.'
      : error.message || 'Request failed.';
  res.status(status).json({ error: message });
});

const server = app.listen(config.port, config.host, () => {
  console.log(`[vaultdav] listening on http://${config.host}:${config.port}`);
  console.log(`[vaultdav] server: ${config.ncUrl || '(set at login)'}  root: /${config.root || ''}`);
});

// Node closes any request that takes longer than 5 minutes to arrive. A large
// file on a slow link needs longer than that, so allow 2 hours.
server.requestTimeout = 2 * 60 * 60 * 1000;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref();
  });
}

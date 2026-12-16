# VaultDAV

A dark, touch-friendly file manager for a Nextcloud drive. It replaces the old
terminal script with a real web app: browse, upload, download, preview, edit
text files, create folders, rename, move and delete — on a laptop (Windows or
Linux) and on a tablet, from the same server.

![dark black and purple UI](public/favicon.svg)

## What it does

- File browser with breadcrumbs, list/grid views, sorting and instant filtering
- Drag-and-drop uploads with progress, plus a regular file picker
- Download, image and PDF preview
- Plain-text editor with save (Ctrl/⌘ + S), for `.txt`, `.md`, `.json`, code, etc.
- New folder, new text file, rename, move (with a folder picker), delete
- Keyboard support (`/` focuses the search, `Esc` closes dialogs) and
  right-click / long-press style action menus
- Responsive layout: sidebar on a laptop, slide-over drawer and bottom-sheet
  dialogs on a tablet or phone
- Installable on a tablet home screen (web app manifest)

## Requirements

- Node.js 20 or newer
- A Nextcloud account with WebDAV access at
  `https://your-server/remote.php/dav/files/<user>/`

## Quick start

```bash
npm install
cp .env.example .env     # Windows: copy .env.example .env
# edit .env, at minimum NC_URL and SESSION_SECRET
npm start
```

Then open <http://localhost:3000>.

Windows and Linux both work with the same commands (`npm` handles the platform
difference). If you want it on your tablet, run the server on your laptop or a
small always-on box and open `http://<that-machine>:3000` from the tablet — both
devices must be able to reach the Nextcloud server.

On a tablet, use the browser's **Add to Home Screen** to get a full-screen app.

## Configuration

All settings live in `.env` (see `.env.example`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `NC_URL` | – | Nextcloud base URL, e.g. `https://cloud.example.com`. When set, the login screen does not ask for a server. |
| `NC_ROOT` | `DB` | Folder inside each user's home that the app exposes. |
| `SESSION_SECRET` | random per boot | Encrypts stored passwords. Set it so sessions survive restarts. |
| `SESSION_TTL_HOURS` | `12` | How long a sign-in lasts. |
| `SECURE_COOKIES` | `false` | Set to `true` behind HTTPS (Secure cookie + HSTS). |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Where the app listens. |
| `MAX_UPLOAD_MB` | `2048` | Per-file upload limit. |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` | `8` / `10` | Login throttling per IP. |
| `LOG_FILE` | `logs/activity.log` | Where the activity log is written (see below). |
| `LOG_TIMEZONE` | server's own | IANA time zone for log timestamps, e.g. `Europe/Prague`. |
| `LOG_TO_CONSOLE` | `false` | Also print each log line in the terminal. |
| `LOG_VIEWERS` | – | Usernames (comma separated) who see the **Activity log** page in the app. Empty = nobody. |
| `ALLOW_CUSTOM_SERVER` | `false` | Only when `NC_URL` is empty: let the login form supply a server. |
| `ALLOWED_HOSTS` | – | Comma-separated host allow list for a custom server. |

If `NC_URL` is empty and `ALLOW_CUSTOM_SERVER` is not enabled, sign-in is
refused with a configuration message.

### Self-signed certificate

```bash
NODE_EXTRA_CA_CERTS=/path/to/your-ca.pem npm start
```

## Activity log

Every action is appended to `logs/activity.log` (one line each) as
`user; what they did at <time> <date>`:

```
antonino; signed in at 11:02 am 21st of December 2026
antonino; changed the location of "report.pdf" from /Work into /Archive at 11:30 am 21st of December 2026
antonino; renamed "notes.txt" to "ideas.txt" in /Work at 11:31 am 21st of December 2026
antonino; added the file "todo.md" to /Work at 11:32 am 21st of December 2026
antonino; saved changes to "todo.md" in /Work at 11:35 am 21st of December 2026
antonino; deleted "old.txt" from /Work at 11:40 am 21st of December 2026
```

Logged: sign-in (and failed sign-in), sign-out, upload / new file, saved edits,
new folder, rename, move, delete and download. Passwords and file contents are
never written to the log. Opening a file to look at it is not logged.

Users listed in `LOG_VIEWERS` get an **Activity log** button in the sidebar: newest
first, searchable by user, action, file name or date. Everyone else never sees it, and
the server refuses the request if they try.

## Security model

The original script sent the Nextcloud password on every request and printed it
to the terminal. This app is built the other way around:

- **The browser never sees your password.** It gets an opaque `HttpOnly`,
  `SameSite=Strict` session cookie. The password is kept server-side, encrypted
  with AES-256-GCM under `SESSION_SECRET`, and never logged or returned by any
  endpoint.
- **All WebDAV traffic goes through the server.** No credentials live in
  JavaScript, localStorage or URLs.
- **Path traversal is rejected.** Every path is split into segments; `.`, `..`,
  control characters, backslashes and oversized names are refused, and each
  segment is URL-encoded when the upstream URL is built.
- **Destinations are built server-side.** Rename and move never accept a
  client-supplied URL, so the proxy cannot be pointed at another host.
- **CSRF.** Strict cookies plus an `Origin` check on every state-changing API
  request.
- **Login throttling.** Failed attempts per IP are rate limited.
- **Hardened response headers.** Strict CSP (no inline script, no remote
  origins), `nosniff`, `X-Frame-Options: DENY`, no-referrer, no
  `X-Powered-By`.
- **Safe downloads.** Only images, audio, video and PDF are served inline; every
  other type is forced to `application/octet-stream` with `Content-Disposition:
  attachment`, so an uploaded HTML or SVG file cannot run in this origin.
- **SSRF.** Pinning `NC_URL` is the recommended setup because it removes
  user-supplied URLs entirely. If you enable `ALLOW_CUSTOM_SERVER`, also set
  `ALLOWED_HOSTS` — otherwise this server can be asked to reach any host it can
  route to. Cloud metadata addresses are always blocked.
- **Upload limits** are enforced both from `Content-Length` and while streaming.
- **The app root folder cannot be deleted or renamed**, which the old script
  also guarded against.

Sessions are stored in memory, so restarting the server signs everyone out (the
encrypted credentials live only in RAM).

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/session` | Current session / login screen hints |
| `POST` | `/api/login` | `{ username, password, server? }` |
| `POST` | `/api/logout` | Drop the session |
| `GET` | `/api/files?path=` | List a folder |
| `GET` | `/api/file?path=&download=1` | Download or preview a file |
| `PUT` | `/api/file?path=&overwrite=1` | Upload or overwrite a file (raw body) |
| `POST` | `/api/folder` | `{ path, name }` create a folder |
| `POST` | `/api/rename` | `{ path, name }` |
| `POST` | `/api/move` | `{ path, to }` |
| `DELETE` | `/api/delete?path=` | Delete a file or folder |

## Layout

```
server/           Express app
  config.js       environment configuration
  session.js      encrypted in-memory sessions, cookies
  security.js     path validation, rate limiting, origin checks
  dav.js          WebDAV client (PROPFIND/GET/PUT/MKCOL/MOVE/DELETE)
  index.js        routes, headers, static hosting
public/           the single-page frontend (no build step)
  index.html      shell + icon sprite
  css/styles.css  dark black / dark purple theme, responsive
  js/api.js       API client
  js/app.js       file manager UI
```

## Troubleshooting

- **"Could not reach the Nextcloud server"** — the app server itself cannot
  reach `NC_URL`. Check the address, port and that the Nextcloud box is up.
- **401 on every action** — the session expired or the password changed; sign in
  again.
- **Login says the folder is missing** — `NC_ROOT` must exist in that user's
  files (the default `DB` folder from the original script).
- **Uploads fail with 413** — raise `MAX_UPLOAD_MB`, and check your reverse
  proxy's body limit too.

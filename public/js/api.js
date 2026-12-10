const JSON_HEADERS = { 'Content-Type': 'application/json' };
// Marks our own requests; a cross-origin page cannot send it without a CORS
// preflight, which this server never allows.
const CSRF = { 'X-Requested-With': 'vaultdav' };

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(url, { method = 'GET', body, headers = {}, signal } = {}) {
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { ...CSRF, ...headers },
    body,
    signal,
    cache: 'no-store',
  });

  const type = response.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await response.json().catch(() => ({})) : {};

  if (!response.ok) {
    throw new ApiError(response.status, payload.error || `Request failed (${response.status}).`);
  }
  return payload;
}

export const api = {
  session: () => request('/api/session'),

  login: (username, password, server) =>
    request('/api/login', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ username, password, server }),
    }),

  logout: () => request('/api/logout', { method: 'POST' }),

  list: (path = '') => request(`/api/files?path=${encodeURIComponent(path)}`),

  createFolder: (path, name) =>
    request('/api/folder', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ path, name }),
    }),

  rename: (path, name) =>
    request('/api/rename', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ path, name }),
    }),

  move: (path, to) =>
    request('/api/move', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ path, to }),
    }),

  remove: (path) => request(`/api/delete?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),

  readText: (path) => fetch(`/api/file?path=${encodeURIComponent(path)}`, { credentials: 'same-origin' }).then(async (res) => {
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new ApiError(res.status, payload.error || 'Could not open the file.');
    }
    return res.text();
  }),

  saveText: (path, text, { overwrite = true } = {}) =>
    request(`/api/file?path=${encodeURIComponent(path)}&overwrite=${overwrite ? 1 : 0}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: text,
    }),

  log: ({ limit = 100, offset = 0, q = '' } = {}) =>
    request(`/api/log?limit=${limit}&offset=${offset}&q=${encodeURIComponent(q)}`),

  downloadUrl: (path) => `/api/file?path=${encodeURIComponent(path)}&download=1`,
  previewUrl: (path) => `/api/file?path=${encodeURIComponent(path)}`,

  /** Upload with progress, using XHR because fetch has no upload events. */
  upload: (file, dirPath, { overwrite = true, onProgress } = {}) =>
    new Promise((resolve, reject) => {
      const target = dirPath ? `${dirPath}/${file.name}` : file.name;
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `/api/file?path=${encodeURIComponent(target)}&overwrite=${overwrite ? 1 : 0}`);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-Requested-With', 'vaultdav');
      xhr.withCredentials = true;

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(1);
          resolve();
          return;
        }
        let message = `Upload failed (${xhr.status}).`;
        try {
          const parsed = JSON.parse(xhr.responseText);
          if (parsed?.error) message = parsed.error;
        } catch {
          /* keep the generic message */
        }
        reject(new ApiError(xhr.status, message));
      };
      xhr.onerror = () => reject(new ApiError(0, 'The upload was interrupted.'));
      xhr.onabort = () => reject(new ApiError(0, 'The upload was cancelled.'));
      xhr.send(file);
    }),
};

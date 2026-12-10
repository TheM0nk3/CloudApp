import { api, ApiError } from './api.js';

// ------------------------------------------------------------- utilities ---
const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}" /></svg>`;

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'ps1',
  'css', 'scss', 'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf', 'env', 'sql', 'bat',
]);

const extensionOf = (name) => {
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLowerCase() : '';
};

/**
 * Check the name typed for a new text file.
 *  - no extension ("notes")        -> ".txt" is added for you
 *  - a text extension ("a.md")     -> kept as typed
 *  - anything else ("a.exe")       -> rejected
 * Returns { name } on success or { error } when the name can't be used.
 */
function checkNewTextName(raw) {
  let name = raw.trim().replace(/\.+$/, ''); // "notes." -> "notes"
  if (!name) return { error: 'Enter a file name.' };
  if (/[\\/]/.test(name)) return { error: 'Names cannot contain slashes.' };
  if (name === '.' || name === '..') return { error: 'That name is not allowed.' };

  // Dotfiles such as ".env" have no "extension" in the usual sense: judge the part after the dot.
  const ext = name.startsWith('.') && name.indexOf('.', 1) === -1 ? name.slice(1).toLowerCase() : extensionOf(name);

  if (!ext) {
    name = `${name}.txt`;
    return { name, added: true };
  }
  if (!TEXT_EXTENSIONS.has(ext)) {
    return { error: `“.${ext}” isn’t a text file type. Use .txt, .md, .json, .csv, … or leave the extension off.` };
  }
  return { name };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff >= 0 && diff < 86_400_000) {
    const hours = Math.floor(diff / 3_600_000);
    if (hours < 1) return 'Just now';
    return `${hours} h ago`;
  }
  return dateFormatter.format(date);
}

function kindOf(item) {
  if (item.dir) return 'folder';
  const ext = extensionOf(item.name);
  if ((item.mime || '').startsWith('image/') && ext !== 'svg') return 'image';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (item.mime === 'application/pdf') return 'pdf';
  return 'file';
}

const iconFor = (kind) =>
  ({ folder: 'folder', image: 'image', text: 'file', pdf: 'file', file: 'file' })[kind] || 'file';

const viewIcon = (kind) => {
  if (kind === 'folder') return 'folder';
  if (kind === 'image') return 'image';
  return 'file';
};

// ------------------------------------------------------------ references ---
const el = {
  loginView: $('#login-view'),
  loginForm: $('#login-form'),
  loginServer: $('#login-server'),
  loginUsername: $('#login-username'),
  loginPassword: $('#login-password'),
  loginError: $('#login-error'),
  loginSubmit: $('#login-submit'),
  serverLocked: $('#server-locked'),
  serverLabel: $('#server-label'),
  togglePassword: $('#toggle-password'),

  appView: $('#app-view'),
  sidebar: $('#sidebar'),
  scrim: $('#scrim'),
  menuBtn: $('#btn-menu'),
  sidebarClose: $('#sidebar-close'),

  crumbs: $('#crumbs'),
  search: $('#search'),
  filelist: $('#filelist'),
  listHeader: $('#list-header'),
  empty: $('#empty'),
  loading: $('#loading'),
  folderTitle: $('#folder-title'),
  folderMeta: $('#folder-meta'),
  sortBtn: $('#btn-sort'),
  sortLabel: $('#sort-label'),
  refresh: $('#btn-refresh'),

  uploadBtn: $('#btn-upload'),
  newFolderBtn: $('#btn-new-folder'),
  newFileBtn: $('#btn-new-file'),
  navRoot: $('#nav-root'),
  navRootLabel: $('#nav-root-label'),
  navUp: $('#nav-up'),
  navLog: $('#nav-log'),
  logout: $('#btn-logout'),

  userName: $('#user-name'),
  userServer: $('#user-server'),
  userAvatar: $('#user-avatar'),

  statusCount: $('#status-count'),
  statusPath: $('#status-path'),
  statusTime: $('#status-time'),

  dropOverlay: $('#drop-overlay'),
  dropzone: $('#dropzone'),
  fileInput: $('#file-input'),
  modal: $('#modal'),
  modalTitle: $('#modal-title'),
  modalBody: $('#modal-body'),
  modalFoot: $('#modal-foot'),
  modalClose: $('#modal-close'),
  menu: $('#menu'),
  toasts: $('#toasts'),
};

// ---------------------------------------------------------------- state ----
const state = {
  username: '',
  server: '',
  root: '',
  path: '',
  segments: [],
  items: [],
  query: '',
  view: localStorage.getItem('vd:view') === 'grid' ? 'grid' : 'list',
  sort: localStorage.getItem('vd:sort') || 'name-asc',
  loading: false,
  modal: null,
};

// ---------------------------------------------------------------- toasts ---
function toast(message, type = 'info', { sticky = false, timeout = 4200 } = {}) {
  const node = document.createElement('div');
  node.className = `toast${type === 'error' ? ' is-error' : type === 'ok' ? ' is-ok' : ''}`;
  node.innerHTML = `${icon(type === 'error' ? 'alert' : type === 'ok' ? 'check' : 'cloud')}<span></span>`;
  const text = $('span', node);
  text.textContent = message;
  el.toasts.append(node);

  let timer = null;
  const remove = () => {
    if (timer) clearTimeout(timer);
    node.remove();
  };
  const arm = () => {
    if (sticky) return;
    timer = setTimeout(remove, timeout);
  };
  arm();

  return {
    node,
    set(text2) {
      text.textContent = text2;
    },
    remove,
    arm,
  };
}

function handleError(error) {
  if (error instanceof ApiError && error.status === 401) {
    signedOut('Your session expired. Sign in again.');
    return;
  }
  toast(error?.message || 'Something went wrong.', 'error');
}

// ----------------------------------------------------------------- modal ---
function closeModal() {
  if (!state.modal) return;
  const { onClose } = state.modal;
  state.modal = null;
  el.modal.hidden = true;
  el.modalBody.replaceChildren();
  el.modalFoot.replaceChildren();
  onClose?.();
}

function openModal({ title, body, footer = '', wide = false, actions = {}, onClose } = {}) {
  closeModal();
  state.modal = { onClose, actions };
  el.modalTitle.textContent = title;
  el.modalBody.innerHTML = body;
  el.modalFoot.innerHTML = footer;
  $('.modal-card', el.modal).classList.toggle('is-wide', Boolean(wide));
  el.modal.hidden = false;

  const firstField = $('input, textarea', el.modalBody);
  if (firstField) {
    firstField.focus();
    if (firstField.select && firstField.type === 'text') firstField.select();
  } else {
    $('button', el.modalFoot)?.focus();
  }
  return { body: el.modalBody, foot: el.modalFoot };
}

el.modalFoot.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const handler = state.modal?.actions?.[button.dataset.action];
  if (handler) handler(button);
});

el.modal.addEventListener('click', (event) => {
  if (event.target.closest('[data-close]')) closeModal();
});
el.modalClose.addEventListener('click', closeModal);

// ------------------------------------------------------------------ menu ---
const closeMenu = () => {
  el.menu.hidden = true;
  el.menu.replaceChildren();
};

function openMenu(anchor, item) {
  closeMenu();
  const kind = kindOf(item);
  const actions = [];
  if (item.dir) {
    actions.push({ label: 'Open folder', icon: 'folder', run: () => navigate(item.path) });
  } else if (kind === 'image' || kind === 'pdf') {
    actions.push({ label: 'Preview', icon: 'image', run: () => previewFile(item) });
  } else if (kind === 'text') {
    actions.push({ label: 'Open in editor', icon: 'pencil', run: () => editFile(item) });
  }
  actions.push({ label: 'Rename', icon: 'pencil', run: () => renameItem(item) });
  actions.push({ label: 'Move to…', icon: 'move', run: () => moveItem(item) });
  if (!item.dir) {
    actions.push({
      label: 'Download',
      icon: 'download',
      run: () => {
        window.location.href = api.downloadUrl(item.path);
      },
    });
  }
  actions.push({ divider: true });
  actions.push({ label: 'Delete', icon: 'trash', danger: true, run: () => deleteItem(item) });

  el.menu.innerHTML = actions
    .map((action) => {
      if (action.divider) return '<div class="menu-sep"></div>';
      return `<button class="menu-item${action.danger ? ' is-danger' : ''}" data-act="${esc(action.label)}">${icon(
        action.icon
      )}<span>${esc(action.label)}</span></button>`;
    })
    .join('');

  el.menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const menuRect = el.menu.getBoundingClientRect();
  let left = Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 12);
  left = Math.max(12, left);
  let top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 12) {
    top = Math.max(12, rect.top - menuRect.height - 6);
  }
  el.menu.style.left = `${left}px`;
  el.menu.style.top = `${top}px`;

  el.menu.onclick = (event) => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const action = actions.find((entry) => entry.label === button.dataset.act);
    closeMenu();
    action?.run();
  };
}

document.addEventListener('pointerdown', (event) => {
  if (!el.menu.hidden && !el.menu.contains(event.target)) closeMenu();
});
window.addEventListener('resize', closeMenu);
$('.content').addEventListener('scroll', closeMenu, { passive: true });

// ------------------------------------------------------------ navigation ---
async function navigate(path) {
  closeMenu();
  el.search.value = '';
  state.query = '';
  await load(path);
}

async function load(path = '') {
  state.loading = true;
  el.loading.hidden = false;
  el.filelist.hidden = true;
  el.empty.hidden = true;
  el.folderMeta.textContent = 'Loading…';

  let data = null;
  let failure = null;
  try {
    data = await api.list(path);
  } catch (error) {
    failure = error;
  }

  state.loading = false;
  el.loading.hidden = true;
  el.filelist.hidden = false;

  if (data) {
    state.path = data.path;
    state.segments = data.segments;
    state.items = data.items;
    state.root = data.root || state.root;
    el.navRootLabel.textContent = state.root || 'Drive';
    render();
    return;
  }

  if (failure) {
    handleError(failure);
    if (failure.status === 404 && path !== '') {
      state.path = '';
      await load('');
      return;
    }
    render();
  }
}

// ---------------------------------------------------------------- render ---
function sortItems(items) {
  const [key, direction] = state.sort.split('-');
  const factor = direction === 'desc' ? -1 : 1;
  const sorted = [...items].sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    if (key === 'size') return (a.size - b.size) * factor;
    if (key === 'date') {
      const at = a.modified ? Date.parse(a.modified) : 0;
      const bt = b.modified ? Date.parse(b.modified) : 0;
      return (at - bt) * factor;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * factor;
  });
  return sorted;
}

function filteredItems() {
  const query = state.query.trim().toLowerCase();
  const items = query ? state.items.filter((item) => item.name.toLowerCase().includes(query)) : state.items;
  return sortItems(items);
}

function renderCrumbTrail() {
  const parts = [
    `<button class="crumb${state.segments.length ? '' : ' is-current'}" data-path="">${icon('cloud')}<span>${esc(
      state.root || 'Drive'
    )}</span></button>`,
  ];

  state.segments.forEach((segment, index) => {
    const isCurrent = index === state.segments.length - 1;
    const path = state.segments.slice(0, index + 1).join('/');
    parts.push(`<span class="crumb-sep">${icon('chevron')}</span>`);
    parts.push(
      `<button class="crumb${isCurrent ? ' is-current' : ''}" data-path="${esc(path)}"><span>${esc(segment)}</span></button>`
    );
  });

  el.crumbs.innerHTML = parts.join('');
}

function render() {
  const items = filteredItems();
  renderCrumbTrail();

  const currentName = state.segments.length ? state.segments[state.segments.length - 1] : state.root || 'Drive';
  el.folderTitle.textContent = currentName;
  el.folderMeta.textContent = state.loading
    ? 'Loading…'
    : `${items.length} ${items.length === 1 ? 'item' : 'items'}${
        state.query ? ` of ${state.items.length}` : ''
      }`;

  el.listHeader.classList.toggle('grid', state.view === 'grid');
  el.filelist.classList.toggle('grid', state.view === 'grid');

  el.filelist.innerHTML = items
    .map((item) => {
      const kind = kindOf(item);
      const meta = item.dir
        ? 'Folder'
        : `${extensionOf(item.name).toUpperCase() || 'File'} · ${formatBytes(item.size)}`;
      return `
        <div class="file-row" role="listitem" data-path="${esc(item.path)}">
          <button class="file-open" data-open="${esc(item.path)}" title="${esc(item.name)}">
            <span class="file-icon" data-kind="${kind}">${icon(viewIcon(kind))}</span>
            <span class="file-name">
              <strong>${esc(item.name)}</strong>
              <small>${esc(meta)}</small>
            </span>
          </button>
          <span class="cell col-size">${item.dir ? '—' : formatBytes(item.size)}</span>
          <span class="cell col-date">${esc(formatDate(item.modified))}</span>
          <button class="row-more" data-more="${esc(item.path)}" aria-label="Actions for ${esc(item.name)}">
            ${icon('more')}
          </button>
        </div>`;
    })
    .join('');

  const nothing = items.length === 0;
  el.empty.hidden = !nothing;
  if (nothing) {
    const title = $('h3', el.empty);
    const text = $('p', el.empty);
    if (state.query) {
      title.textContent = 'No matches';
      text.textContent = `Nothing in this folder matches “${state.query.trim()}”.`;
    } else {
      title.textContent = 'Nothing here yet';
      text.textContent = 'Drop files anywhere on this page, or create a folder to get started.';
    }
  }

  el.navUp.disabled = state.segments.length === 0;
  el.navRoot.classList.toggle('is-active', state.segments.length === 0);

  el.statusCount.textContent = `${state.items.length} ${state.items.length === 1 ? 'item' : 'items'}`;
  el.statusPath.textContent = `/${[state.root, ...state.segments].filter(Boolean).join('/')}`;
  el.statusTime.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

const findItem = (path) => state.items.find((item) => item.path === path);

// ------------------------------------------------------------- operations --
async function handleOpen(item) {
  if (!item) return;
  if (item.dir) return navigate(item.path);
  const kind = kindOf(item);
  if (kind === 'image' || kind === 'pdf') return previewFile(item);
  if (kind === 'text') return editFile(item);
  window.location.href = api.downloadUrl(item.path);
}

el.filelist.addEventListener('click', (event) => {
  const more = event.target.closest('[data-more]');
  if (more) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(more, findItem(more.dataset.more));
    return;
  }
  const open = event.target.closest('[data-open]');
  if (open) handleOpen(findItem(open.dataset.open));
});

el.filelist.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('.file-row');
  if (!row) return;
  event.preventDefault();
  openMenu(event.target.closest('.row-more') || row, findItem(row.dataset.path));
});

el.crumbs.addEventListener('click', (event) => {
  const crumb = event.target.closest('[data-path]');
  if (crumb) navigate(crumb.dataset.path);
});

// ---- new folder
el.newFolderBtn.addEventListener('click', () => {
  const { body } = openModal({
    title: 'New folder',
    body: `<div class="field"><label for="folder-name">Folder name</label><input id="folder-name" type="text" placeholder="Projects" autocomplete="off" /></div>`,
    footer: `<button class="btn btn-ghost" data-close="1">Cancel</button><button class="btn btn-primary" data-action="create">Create folder</button>`,
    actions: {
      create: async (button) => {
        const name = $('#folder-name').value.trim();
        if (!name) return $('#folder-name').focus();
        button.disabled = true;
        try {
          await api.createFolder(state.path, name);
          closeModal();
          toast(`Created “${name}”.`, 'ok');
          await load(state.path);
        } catch (error) {
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });
  $('input', body).addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('[data-action="create"]', el.modalFoot)?.click();
  });
});

// ---- new text file
el.newFileBtn.addEventListener('click', () => {
  openModal({
    title: 'New text file',
    wide: true,
    body: `
      <div class="field"><label for="new-file-name">File name</label><input id="new-file-name" type="text" value="notes.txt" autocomplete="off" spellcheck="false" /></div>
      <div class="field" style="margin-bottom:0"><label for="new-file-body">Content</label>
        <textarea id="new-file-body" class="editor-textarea" spellcheck="false" placeholder="Start typing…"></textarea>
      </div>`,
    footer: `<button class="btn btn-ghost" data-close="1">Cancel</button><button class="btn btn-primary" data-action="save">Save file</button>`,
    actions: {
      save: async (button) => {
        const nameInput = $('#new-file-name');
        const checked = checkNewTextName(nameInput.value);
        if (checked.error) {
          toast(checked.error, 'error');
          return nameInput.focus();
        }
        const name = checked.name;
        nameInput.value = name;
        if (checked.added) toast(`No extension given, so I saved it as “${name}”.`, 'info');
        const target = state.path ? `${state.path}/${name}` : name;
        button.disabled = true;
        try {
          await api.saveText(target, $('#new-file-body').value, { overwrite: false });
          closeModal();
          toast(`Created “${name}”.`, 'ok');
          await load(state.path);
        } catch (error) {
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });
});

// ---- rename
function renameItem(item) {
  openModal({
    title: 'Rename',
    body: `<div class="field" style="margin-bottom:0"><label for="rename-input">New name</label><input id="rename-input" type="text" value="${esc(
      item.name
    )}" autocomplete="off" spellcheck="false" /></div>`,
    footer: `<button class="btn btn-ghost" data-close="1">Cancel</button><button class="btn btn-primary" data-action="rename">Rename</button>`,
    actions: {
      rename: async (button) => {
        const name = $('#rename-input').value.trim();
        if (!name) return $('#rename-input').focus();
        button.disabled = true;
        try {
          await api.rename(item.path, name);
          closeModal();
          toast('Renamed.', 'ok');
          await load(state.path);
        } catch (error) {
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });
  $('#rename-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('[data-action="rename"]', el.modalFoot)?.click();
  });
}

// ---- delete
function deleteItem(item) {
  openModal({
    title: `Delete ${item.dir ? 'folder' : 'file'}?`,
    body: `<p><strong style="color:var(--text)">${esc(item.name)}</strong> will be removed from your drive${
      item.dir ? ', including everything inside it' : ''
    }. This cannot be undone.</p>`,
    footer: `<button class="btn btn-ghost" data-close="1">Keep it</button><button class="btn btn-danger" data-action="delete">Delete</button>`,
    actions: {
      delete: async (button) => {
        button.disabled = true;
        try {
          await api.remove(item.path);
          closeModal();
          toast('Deleted.', 'ok');
          await load(state.path);
        } catch (error) {
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });
}

// ---- move
function moveItem(item) {
  let target = state.segments.slice(0, -1).join('/');
  const sourceParent = state.segments.slice(0, -1).join('/');
  let busy = false;

  const modal = openModal({
    title: `Move “${item.name}”`,
    body: `
      <div class="picker-crumbs" id="picker-crumbs"></div>
      <div class="picker-list" id="picker-list"></div>`,
    footer: `<button class="btn btn-ghost" data-close="1">Cancel</button><button class="btn btn-primary" data-action="move">Move here</button>`,
    actions: {
      move: async (button) => {
        if (busy) return;
        busy = true;
        button.disabled = true;
        try {
          await api.move(item.path, target);
          closeModal();
          toast(`Moved to /${target || state.root}.`, 'ok');
          await load(state.path);
        } catch (error) {
          busy = false;
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });

  const crumbs = $('#picker-crumbs', modal.body);
  const list = $('#picker-list', modal.body);
  const moveButton = $('[data-action="move"]', el.modalFoot);

  function isInvalidDestination(dir) {
    if (!item.dir) return dir === sourceParent;
    return dir === item.path || dir.startsWith(`${item.path}/`);
  }

  function updateButtons() {
    const invalid = isInvalidDestination(target);
    moveButton.disabled = invalid;
    moveButton.title = invalid ? 'Choose a different folder.' : '';
  }

  async function renderPicker() {
    crumbs.innerHTML = [
      `<button class="crumb${target === '' ? ' is-current' : ''}" data-goto="">${icon(
        'cloud'
      )}<span>${esc(state.root || 'Drive')}</span></button>`,
    ]
      .concat(
        target
          ? target.split('/').map((segment, index, all) => {
              const path = all.slice(0, index + 1).join('/');
              const current = index === all.length - 1 ? ' is-current' : '';
              return `<span class="crumb-sep">${icon('chevron')}</span><button class="crumb${current}" data-goto="${esc(
                path
              )}"><span>${esc(segment)}</span></button>`;
            })
          : []
      )
      .join('');

    list.innerHTML = '<div class="picker-empty">Loading folders…</div>';
    try {
      const data = await api.list(target);
      const folders = data.items.filter((entry) => entry.dir);
      list.innerHTML = folders.length
        ? folders
            .map(
              (folder) =>
                `<button class="picker-item" data-goto="${esc(folder.path)}">${icon('folder')}<span>${esc(
                  folder.name
                )}</span></button>`
            )
            .join('')
        : '<div class="picker-empty">No subfolders here.</div>';
    } catch (error) {
      list.innerHTML = '<div class="picker-empty">Could not open that folder.</div>';
      handleError(error);
    }
    updateButtons();
  }

  modal.body.addEventListener('click', (event) => {
    const crumb = event.target.closest('[data-goto]');
    if (!crumb) return;
    target = crumb.dataset.goto;
    renderPicker();
  });

  renderPicker();
}

// ---- preview
function previewFile(item) {
  const kind = kindOf(item);
  const url = api.previewUrl(item.path);
  const body =
    kind === 'image'
      ? `<img class="preview-img" src="${esc(url)}" alt="${esc(item.name)}" />`
      : `<iframe class="preview-frame" src="${esc(url)}" title="${esc(item.name)}"></iframe>`;

  openModal({
    title: item.name,
    wide: true,
    body,
    footer: `<button class="btn btn-ghost" data-close="1">Close</button><button class="btn btn-primary" data-action="download">${icon(
      'download'
    )} Download</button>`,
    actions: {
      download: () => {
        window.location.href = api.downloadUrl(item.path);
      },
    },
  });
}

// ---- text editor
async function editFile(item) {
  const modal = openModal({
    title: item.name,
    wide: true,
    body: `<p>Loading…</p>`,
    footer: `<button class="btn btn-ghost" data-close="1">Cancel</button><button class="btn btn-primary" data-action="save">${icon(
      'save'
    )} Save</button>`,
    actions: {
      save: async (button) => {
        const area = $('#editor-text', el.modalBody);
        if (!area) return;
        button.disabled = true;
        try {
          await api.saveText(item.path, area.value, { overwrite: true });
          button.disabled = false;
          toast('Saved.', 'ok');
          await load(state.path);
          closeModal();
        } catch (error) {
          button.disabled = false;
          handleError(error);
        }
      },
    },
  });

  try {
    const text = await api.readText(item.path);
    modal.body.innerHTML = `
      <textarea id="editor-text" class="editor-textarea" spellcheck="false"></textarea>
      <div class="editor-note"><span>${esc(formatBytes(new Blob([text]).size))}</span><span>Ctrl / ⌘ + S to save</span></div>`;
    const area = $('#editor-text', modal.body);
    area.value = text;
    area.focus();
    area.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        $('[data-action="save"]', el.modalFoot)?.click();
      }
    });
  } catch (error) {
    modal.body.innerHTML = '<p>This file could not be opened as text.</p>';
    handleError(error);
  }
}

// ------------------------------------------------------------ activity log ---
function openLog() {
  const PAGE = 100;
  let query = '';
  let offset = 0;
  let busy = false;
  let closed = false;
  let timer = null;

  const modal = openModal({
    title: 'Activity log',
    wide: true,
    body: `
      <div class="field log-search"><input id="log-search" type="search" placeholder="Search by user, action, file or date" autocomplete="off" spellcheck="false" /></div>
      <p id="log-count" class="muted log-count"></p>
      <div id="log-list" class="log-list"></div>
      <div id="log-empty" class="picker-empty" hidden></div>`,
    footer: `<button class="btn btn-ghost" data-close="1">Close</button><button class="btn btn-soft" data-action="refresh">${icon(
      'refresh'
    )} Refresh</button><button class="btn btn-primary" data-action="more" hidden>Load more</button>`,
    actions: {
      refresh: () => load(true),
      more: () => load(false),
    },
    onClose: () => {
      closed = true;
      clearTimeout(timer);
    },
  });

  const search = $('#log-search', modal.body);
  const list = $('#log-list', modal.body);
  const count = $('#log-count', modal.body);
  const empty = $('#log-empty', modal.body);
  const more = $('[data-action="more"]', modal.foot);

  const rowHtml = (entry) => {
    const text = entry.action.toLowerCase();
    const tone = text.startsWith('failed') ? ' is-bad' : text.startsWith('deleted') ? ' is-danger' : '';
    return `<div class="log-row${tone}">
      <span class="log-time">${esc(entry.time || '—')}</span>
      <strong class="log-user">${esc(entry.user || '—')}</strong>
      <span class="log-action">${esc(entry.action)}</span>
    </div>`;
  };

  async function load(reset) {
    if (busy || closed) return;
    busy = true;
    if (reset) offset = 0;
    try {
      const data = await api.log({ limit: PAGE, offset, q: query });
      if (closed) return;
      const html = data.entries.map(rowHtml).join('');
      if (reset) list.innerHTML = html;
      else list.insertAdjacentHTML('beforeend', html);
      offset += data.entries.length;

      const shownCount = Math.min(offset, data.total);
      count.textContent = data.total
        ? `Showing ${shownCount} of ${data.total} newest first${data.truncated ? ' (older entries are only in the file on the server)' : ''}`
        : '';
      empty.hidden = offset > 0;
      empty.textContent = query.trim() ? 'No entries match that search.' : 'Nothing has been logged yet.';
      more.hidden = offset >= data.total;
    } catch (error) {
      if (!closed) handleError(error);
    } finally {
      busy = false;
    }
  }

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      query = search.value;
      load(true);
    }, 300);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    clearTimeout(timer);
    query = search.value;
    load(true);
  });

  load(true);
}

el.navLog.addEventListener('click', () => {
  setSidebar(false);
  openLog();
});

// --------------------------------------------------------------- uploads ---
const uploadQueue = [];

function uploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  for (const file of files) {
    const handle = toast(`Uploading ${file.name}… 0%`, 'info', { sticky: true });
    uploadQueue.push(handle);
    api
      .upload(file, state.path, {
        overwrite: true,
        onProgress: (ratio) => handle.set(`Uploading ${file.name}… ${Math.round(ratio * 100)}%`),
      })
      .then(() => {
        handle.set(`Uploaded ${file.name}.`);
        handle.node.classList.add('is-ok');
        handle.remove();
        toast(`Uploaded ${file.name}.`, 'ok');
        return load(state.path);
      })
      .catch((error) => {
        handle.remove();
        handleError(error);
      });
  }
}

el.uploadBtn.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  uploadFiles(el.fileInput.files);
  el.fileInput.value = '';
});

let dragDepth = 0;
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');

window.addEventListener('dragenter', (event) => {
  if (!hasFiles(event) || el.appView.hidden) return;
  event.preventDefault();
  dragDepth += 1;
  el.dropOverlay.hidden = false;
});

window.addEventListener('dragover', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropOverlay.hidden = true;
});

window.addEventListener('drop', (event) => {
  if (!hasFiles(event) || el.appView.hidden) return;
  event.preventDefault();
  dragDepth = 0;
  el.dropOverlay.hidden = true;
  uploadFiles(event.dataTransfer.files);
});

// ------------------------------------------------------------------ boot ---
function signedOut(message) {
  closeModal();
  closeMenu();
  state.items = [];
  state.segments = [];
  state.path = '';
  el.filelist.innerHTML = '';
  el.navLog.hidden = true;
  el.appView.hidden = true;
  el.loginView.hidden = false;
  el.loginPassword.value = '';
  if (message) {
    el.loginError.textContent = message;
    el.loginError.hidden = false;
  }
}

function boot(session) {
  state.username = session.username;
  state.server = session.server;
  state.root = session.root || '';
  el.navLog.hidden = !session.canViewLog;
  el.loginView.hidden = true;
  el.appView.hidden = false;

  el.userName.textContent = session.username;
  el.userServer.textContent = session.server.replace(/^https?:\/\//, '');
  el.userAvatar.textContent = (session.username[0] || '?').toUpperCase();
  el.navRootLabel.textContent = state.root || 'Drive';

  el.fileInput.value = '';
  setView(state.view, { persist: false });
  updateSortLabel();
  load('');
}

function setView(view, { persist = true } = {}) {
  state.view = view === 'grid' ? 'grid' : 'list';
  if (persist) localStorage.setItem('vd:view', state.view);
  $$('.seg-btn').forEach((button) => button.classList.toggle('is-active', button.dataset.view === state.view));
  render();
}

const SORT_LABELS = {
  'name-asc': 'Name A–Z',
  'name-desc': 'Name Z–A',
  'date-desc': 'Newest first',
  'date-asc': 'Oldest first',
  'size-desc': 'Largest first',
  'size-asc': 'Smallest first',
};

const SORT_ORDER = ['name-asc', 'name-desc', 'date-desc', 'date-asc', 'size-desc', 'size-asc'];

function updateSortLabel() {
  el.sortLabel.textContent = SORT_LABELS[state.sort] || 'Name A–Z';
}

$$('.seg-btn').forEach((button) =>
  button.addEventListener('click', () => setView(button.dataset.view))
);

el.sortBtn.addEventListener('click', () => {
  const index = SORT_ORDER.indexOf(state.sort);
  state.sort = SORT_ORDER[(index + 1) % SORT_ORDER.length];
  localStorage.setItem('vd:sort', state.sort);
  updateSortLabel();
  render();
});

el.search.addEventListener('input', () => {
  state.query = el.search.value;
  render();
});

el.refresh.addEventListener('click', () => load(state.path));
el.navRoot.addEventListener('click', () => navigate(''));
el.navUp.addEventListener('click', () => {
  if (!state.segments.length) return;
  navigate(state.segments.slice(0, -1).join('/'));
});

// sidebar drawer on tablet / phone
function setSidebar(open) {
  el.sidebar.classList.toggle('is-open', open);
  el.scrim.hidden = !open;
  document.body.style.overflow = open ? 'hidden' : '';
}
el.menuBtn.addEventListener('click', () => setSidebar(true));
el.sidebarClose.addEventListener('click', () => setSidebar(false));
el.scrim.addEventListener('click', () => setSidebar(false));

el.logout.addEventListener('click', async () => {
  try {
    await api.logout();
  } catch {
    /* ignore - the session is dropped locally either way */
  }
  signedOut('');
});

// keyboard shortcuts
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!el.modal.hidden) return closeModal();
    if (!el.menu.hidden) return closeMenu();
    if (el.sidebar.classList.contains('is-open')) return setSidebar(false);
    return;
  }
  const typing = /^(input|textarea|select)$/i.test(event.target.tagName);
  if (typing || el.appView.hidden) return;
  if (event.key === '/') {
    event.preventDefault();
    if (window.innerWidth <= 620) el.search.classList.add('is-expanded');
    el.search.focus();
  }
});

// login
el.togglePassword.addEventListener('click', () => {
  const isPassword = el.loginPassword.type === 'password';
  el.loginPassword.type = isPassword ? 'text' : 'password';
  el.togglePassword.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
});

el.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = el.loginUsername.value.trim();
  const password = el.loginPassword.value;
  const server = el.loginServer.hidden ? undefined : el.loginServer.value.trim();

  if (!username || !password) {
    el.loginError.textContent = 'Enter your username and password.';
    el.loginError.hidden = false;
    return;
  }

  el.loginError.hidden = true;
  el.loginSubmit.disabled = true;
  const label = $('span', el.loginSubmit);
  const original = label.textContent;
  label.textContent = 'Connecting…';

  try {
    const session = await api.login(username, password, server);
    el.loginPassword.value = '';
    boot(session);
  } catch (error) {
    el.loginError.textContent = error?.message || 'Could not sign in.';
    el.loginError.hidden = false;
  } finally {
    el.loginSubmit.disabled = false;
    label.textContent = original;
  }
});

// initial session check
(async () => {
  try {
    const session = await api.session();
    if (session.authenticated) {
      boot(session);
      return;
    }
    el.loginView.hidden = false;
    if (session.lockedServer) {
      el.serverLocked.hidden = false;
      el.serverLabel.textContent = session.lockedServer;
      el.loginServer.hidden = true;
    } else if (session.allowCustomServer) {
      el.loginServer.hidden = false;
      el.loginServer.required = true;
    } else {
      el.serverLocked.hidden = false;
      el.serverLabel.textContent = 'Not configured (set NC_URL on the server)';
    }
    el.loginUsername.focus();
  } catch {
    el.loginView.hidden = false;
    el.loginError.textContent = 'Cannot reach the app server.';
    el.loginError.hidden = false;
  }
})();

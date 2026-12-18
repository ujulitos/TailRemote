import { api } from './api.js';
import { t } from './i18n.js';

const DRAG_MIME = 'application/x-tailremote-fm';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function formatDate(epochSec) {
  if (!epochSec) return '—';
  const d = new Date(epochSec * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function splitBreadcrumbs(fullPath, sep) {
  if (!fullPath) return [];
  if (sep === '\\') {
    const normalized = fullPath.replace(/\//g, '\\');
    const driveMatch = normalized.match(/^([A-Za-z]:\\)(.*)$/);
    if (driveMatch) {
      const root = driveMatch[1];
      const rest = driveMatch[2].split('\\').filter(Boolean);
      const crumbs = [{ label: root, path: root }];
      let acc = root;
      for (const seg of rest) {
        acc = acc.endsWith('\\') ? acc + seg : `${acc}\\${seg}`;
        crumbs.push({ label: seg, path: acc });
      }
      return crumbs;
    }
  }
  const parts = fullPath.split('/').filter(Boolean);
  const crumbs = [{ label: '/', path: '/' }];
  let acc = '';
  for (const seg of parts) {
    acc += '/' + seg;
    crumbs.push({ label: seg, path: acc });
  }
  return crumbs;
}

function joinPath(base, name, sep) {
  if (!base) return name;
  return base.endsWith(sep) ? base + name : base + sep + name;
}

function readAllDirEntries(dirEntry) {
  const reader = dirEntry.createReader();
  const out = [];
  return new Promise((resolve, reject) => {
    const next = () => {
      reader.readEntries((batch) => {
        if (!batch || batch.length === 0) resolve(out);
        else {
          out.push(...batch);
          next();
        }
      }, reject);
    };
    next();
  });
}

async function walkOsDropEntry(entry, prefix, filesOut, dirsOut) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    const relPath = prefix ? `${prefix}/${entry.name}` : (file.name || entry.name || 'file');
    filesOut.push({ file, relPath });
    return;
  }
  if (entry.isDirectory) {
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    dirsOut.push(nextPrefix);
    const children = await readAllDirEntries(entry);
    for (const child of children) {
      await walkOsDropEntry(child, nextPrefix, filesOut, dirsOut);
    }
  }
}

async function walkFsAccessDir(dirHandle, prefix, filesOut, dirsOut) {
  dirsOut.push(prefix);
  for await (const [name, handle] of dirHandle.entries()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'file') {
      const file = await handle.getFile();
      filesOut.push({ file, relPath: rel });
    } else if (handle.kind === 'directory') {
      await walkFsAccessDir(handle, rel, filesOut, dirsOut);
    }
  }
}

async function walkHttpFsTree(apiBase, entries, prefix, filesOut, dirsOut) {
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDir) {
      dirsOut.push(rel);
      const data = await api(`${apiBase}/list?path=${encodeURIComponent(entry.path)}`);
      const children = Array.isArray(data.entries) ? data.entries : [];
      await walkHttpFsTree(apiBase, children, rel, filesOut, dirsOut);
    } else {
      filesOut.push({
        name: entry.name,
        sourcePath: entry.path,
        relPath: rel,
        size: Number(entry.size) || 0,
      });
    }
  }
}

async function ensureHttpDirs(apiBase, destRoot, relDirs, sep) {
  const created = new Set();
  for (const rel of relDirs) {
    const segs = rel.split('/').filter(Boolean);
    let cur = destRoot;
    for (const seg of segs) {
      const next = joinPath(cur, seg, sep);
      const key = next.toLowerCase();
      if (!created.has(key)) {
        try {
          await api(`${apiBase}/mkdir`, 'POST', { path: cur, name: seg });
        } catch (err) {
          if (err?.status !== 409) throw err;
        }
        created.add(key);
      }
      cur = next;
    }
  }
}

async function ensureFsAccessDir(rootHandle, relPath) {
  const segs = relPath.split('/').filter(Boolean);
  let cur = rootHandle;
  for (const seg of segs) {
    cur = await cur.getDirectoryHandle(seg, { create: true });
  }
  return cur;
}

function createIconSvg(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  if (kind === 'folder') {
    p.setAttribute('d', 'M2 4.25A1.25 1.25 0 0 1 3.25 3h2.9l1.3 1.5h5.3A1.25 1.25 0 0 1 14 5.75v6A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75v-7.5Z');
    svg.classList.add('fmIconFolder');
  } else if (kind === 'drive') {
    p.setAttribute('d', 'M2.25 4.5A1.5 1.5 0 0 1 3.75 3h8.5a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-7Zm0 4.5h11.5M10.75 11h.01');
    svg.classList.add('fmIconDrive');
  } else {
    p.setAttribute('d', 'M4 2.25h5.25L12.75 5.75v8A1.25 1.25 0 0 1 11.5 15h-7.5A1.25 1.25 0 0 1 2.75 13.75V3.5A1.25 1.25 0 0 1 4 2.25Z');
    const fold = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    fold.setAttribute('d', 'M9 2.25v3.5h3.75');
    svg.append(fold);
    svg.classList.add('fmIconFile');
  }
  svg.append(p);
  return svg;
}

export function installFileManager({
  dialog,
  button,
  getHost,
  onOpenChange,
  restoreStageFocus,
}) {
  if (!dialog || !button) {
    return {
      open: () => {},
      close: () => {},
      isOpen: () => false,
      refreshHost: () => {},
    };
  }

  const REMOTE_API = '/api/fs';
  const DRIVES_VIEW = '__drives__';
  const explicitLocalApi =
    typeof window !== 'undefined' && typeof window.__TAILREMOTE_LOCAL_FS__ === 'string' && window.__TAILREMOTE_LOCAL_FS__
      ? window.__TAILREMOTE_LOCAL_FS__.replace(/\/+$/, '')
      : '';
  let activeLocalApi = explicitLocalApi || 'http://127.0.0.1:17581/api/fs';
  let localInitPromise = null;
  const hasFSAccess = typeof window.showDirectoryPicker === 'function';

  function localApiCandidates() {
    if (explicitLocalApi) return [explicitLocalApi];
    const list = [];
    const pushUrl = (raw) => {
      if (typeof raw !== 'string') return;
      const clean = raw.trim().replace(/\/+$/, '');
      if (clean && !list.includes(clean)) list.push(clean);
    };
    pushUrl('http://127.0.0.1:17581/api/fs');
    pushUrl('http://localhost:17581/api/fs');
    const host = getHost?.();
    if (Array.isArray(host?.viewerLocalFsUrls)) {
      for (const u of host.viewerLocalFsUrls) pushUrl(u);
    }
    return list;
  }

  // Local mode: 'http' (local TailRemote or simulator), 'fsaccess' (Chrome/Edge picked folder), or 'none' (fallback)
  let localMode = 'none';
  let localMeta = null;
  let localPath = '';
  let localParent = '';
  let localEntries = []; // unified: { name, path, isDir, size, mtime, handle? }
  let localSelected = new Set();
  let localFilter = '';
  let localSort = { col: 'name', dir: 1 };
  let localLoading = false;
  let localStack = []; // for 'fsaccess': [{ name, handle }]

  // Remote pane state
  let remoteMeta = null;
  let remotePath = '';
  let remoteParent = '';
  let remoteEntries = []; // { name, path, isDir, size, mtime }
  let remoteSelected = new Set();
  let remoteFilter = '';
  let remoteSort = { col: 'name', dir: 1 };
  let remoteLoading = false;

  // Cross-panel drag state (kept in closure too because some browsers restrict reading dataTransfer during dragover)
  let activeDrag = null; // { source: 'local' | 'remote', entries: [...] }

  // Active transfer state
  let activeXhr = null;
  let activeAbort = null;
  let transferCancelled = false;
  let transferBusy = false;

  // Modal prompt / confirm state
  let modalPrompt = null;
  let lastRowClick = { side: '', key: '', time: 0 };
  let renameTimer = null;
  let inlineRenaming = false;

  dialog.innerHTML = '';
  const shell = document.createElement('div');
  shell.className = 'fmShell';
  shell.innerHTML = `
    <header class="fmHeader">
      <div class="fmTitleGroup">
        <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 4.25A1.25 1.25 0 0 1 3.25 3h2.9l1.3 1.5h5.3A1.25 1.25 0 0 1 14 5.75v6A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75v-7.5Z" />
        </svg>
        <strong id="fmTitle"></strong>
        <span id="fmHostBadge" class="fmHostBadge"></span>
      </div>
      <div class="fmHeaderActions">
        <button type="button" id="fmClose" class="fmIconBtn" aria-label="Close">×</button>
      </div>
    </header>

    <div class="fmBody">
      <section class="fmPane fmPaneLocal" aria-label="Local files">
        <div class="fmPaneHead">
          <div class="fmPaneTitle">
            <strong id="fmLocalTitle"></strong>
            <span id="fmLocalSub" class="fmPaneSub"></span>
          </div>
          <div class="fmPaneBtns">
            <button type="button" id="fmLocalMkdir" class="fmBtnSm" hidden></button>
            <button type="button" id="fmLocalDelete" class="fmBtnSm fmDangerBtn" hidden disabled></button>
            <button type="button" id="fmLocalUploadFiles" class="fmBtnSm"></button>
          </div>
        </div>
        <div id="fmLocalRootsBar" class="fmRootsBar" hidden></div>
        <div id="fmLocalNav" class="fmNavBar" hidden>
          <button type="button" id="fmLocalUp" class="fmIconBtn" title="Up">↑</button>
          <div id="fmLocalAddressBar" class="fmAddressBar">
            <div id="fmLocalCrumbs" class="fmCrumbs"></div>
            <form id="fmLocalPathForm" class="fmPathForm" hidden>
              <input type="text" id="fmLocalPathInput" class="fmPathInput" spellcheck="false" autocomplete="off" />
            </form>
          </div>
          <button type="button" id="fmLocalRefresh" class="fmIconBtn" title="Refresh">↻</button>
        </div>
        <div id="fmLocalSearchRow" class="fmSearchRow" hidden>
          <input type="search" id="fmLocalSearch" class="fmSearchInput" />
        </div>
        <div id="fmLocalDropArea" class="fmListWrap fmLocalDropArea">
          <div id="fmLocalDropOverlay" class="fmDropOverlay" hidden></div>
          <div id="fmLocalEmpty" class="fmEmptyBox">
            <p id="fmLocalEmptyHint" class="fmEmptyText"></p>
            <div class="fmEmptyActions">
              <button type="button" id="fmLocalPickDirBig" class="primary"></button>
              <button type="button" id="fmLocalRetry"></button>
              <button type="button" id="fmLocalUploadFilesBig"></button>
              <button type="button" id="fmLocalUploadDirBig"></button>
            </div>
          </div>
          <table id="fmLocalTable" class="fmTable" hidden>
            <thead>
              <tr>
                <th class="fmColCheck"><input type="checkbox" id="fmLocalCheckAll" /></th>
                <th class="fmSortable" data-sort="name" id="fmLocalColName"></th>
                <th class="fmColSize fmSortable" data-sort="size" id="fmLocalColSize"></th>
                <th class="fmColDate fmSortable" data-sort="mtime" id="fmLocalColDate"></th>
              </tr>
            </thead>
            <tbody id="fmLocalBody"></tbody>
          </table>
        </div>
      </section>

      <div class="fmCenterActions">
        <button type="button" id="fmSendRight" class="fmTransferBtn primary" disabled title="Upload to remote">→</button>
        <button type="button" id="fmSendLeft" class="fmTransferBtn primary" disabled title="Download to local">←</button>
      </div>

      <section class="fmPane fmPaneRemote" aria-label="Remote files">
        <div class="fmPaneHead">
          <div class="fmPaneTitle">
            <strong id="fmRemoteTitle"></strong>
            <span id="fmRemoteSub" class="fmPaneSub"></span>
          </div>
          <div class="fmPaneBtns">
            <button type="button" id="fmRemoteMkdir" class="fmBtnSm"></button>
            <button type="button" id="fmRemoteDelete" class="fmBtnSm fmDangerBtn" disabled></button>
          </div>
        </div>
        <div id="fmRootsBar" class="fmRootsBar"></div>
        <div class="fmNavBar">
          <button type="button" id="fmRemoteUp" class="fmIconBtn" title="Up">↑</button>
          <div id="fmRemoteAddressBar" class="fmAddressBar editable">
            <div id="fmRemoteCrumbs" class="fmCrumbs"></div>
            <form id="fmPathForm" class="fmPathForm" hidden>
              <input type="text" id="fmPathInput" class="fmPathInput" spellcheck="false" autocomplete="off" />
            </form>
          </div>
          <button type="button" id="fmRemoteRefresh" class="fmIconBtn" title="Refresh">↻</button>
        </div>
        <div class="fmSearchRow">
          <input type="search" id="fmRemoteSearch" class="fmSearchInput" />
        </div>
        <div id="fmRemoteDropArea" class="fmListWrap">
          <div id="fmRemoteDropOverlay" class="fmDropOverlay" hidden></div>
          <div id="fmRemoteMessage" class="fmEmptyBox" hidden></div>
          <table id="fmRemoteTable" class="fmTable">
            <thead>
              <tr>
                <th class="fmColCheck"><input type="checkbox" id="fmRemoteCheckAll" /></th>
                <th class="fmSortable" data-sort="name" id="fmRemoteColName"></th>
                <th class="fmColSize fmSortable" data-sort="size" id="fmRemoteColSize"></th>
                <th class="fmColDate fmSortable" data-sort="mtime" id="fmRemoteColDate"></th>
              </tr>
            </thead>
            <tbody id="fmRemoteBody"></tbody>
          </table>
        </div>
      </section>
    </div>

    <footer id="fmProgressBar" class="fmProgressBar" hidden>
      <div class="fmProgressInfo">
        <span id="fmProgressText"></span>
        <span id="fmProgressMeta" class="fmProgressMeta"></span>
      </div>
      <div class="fmProgressTrack"><div id="fmProgressFill" class="fmProgressFill"></div></div>
      <button type="button" id="fmCancelTransfer" class="fmBtnSm"></button>
    </footer>

    <div id="fmModalBackdrop" class="fmModalBackdrop" hidden role="dialog" aria-modal="true" aria-labelledby="fmModalTitle">
      <div class="fmModalCard">
        <h3 id="fmModalTitle" class="fmModalTitle"></h3>
        <p id="fmModalMessage" class="fmModalMessage"></p>
        <input type="text" id="fmModalInput" class="fmModalInput" hidden autocomplete="off" spellcheck="false" />
        <div class="fmModalActions">
          <button type="button" id="fmModalCancel"></button>
          <button type="button" id="fmModalConfirm" class="primary"></button>
        </div>
      </div>
    </div>

    <div id="fmToastStack" class="fmToastStack" aria-live="polite" aria-atomic="false"></div>

    <input type="file" id="fmFileInput" multiple hidden />
    <input type="file" id="fmDirInput" webkitdirectory directory multiple hidden />
  `;
  dialog.append(shell);

  const q = (id) => shell.querySelector('#' + id);

  function localLabelName() {
    if (localMode === 'http' && localMeta?.name) return localMeta.name;
    if (localMode === 'fsaccess' && localStack.length) return localStack[localStack.length - 1].name;
    return t('fm.localTitle');
  }

  function sortEntries(entries, sortState) {
    const dir = sortState.dir >= 0 ? 1 : -1;
    const col = sortState.col || 'name';
    return [...entries].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (col === 'size') {
        const diff = (Number(a.size) || 0) - (Number(b.size) || 0);
        if (diff !== 0) return diff * dir;
      } else if (col === 'mtime') {
        const diff = (Number(a.mtime) || 0) - (Number(b.mtime) || 0);
        if (diff !== 0) return diff * dir;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }

  function renderSortHeaders(prefix, sortState) {
    const defs = [
      ['ColName', 'name', t('fm.colName')],
      ['ColSize', 'size', t('fm.colSize')],
      ['ColDate', 'mtime', t('fm.colModified')],
    ];
    for (const [suffix, col, label] of defs) {
      const th = q(prefix + suffix);
      if (!th) continue;
      const active = sortState.col === col;
      th.classList.toggle('sortActive', active);
      th.setAttribute('aria-sort', active ? (sortState.dir > 0 ? 'ascending' : 'descending') : 'none');
      th.textContent = active ? `${label} ${sortState.dir > 0 ? '▲' : '▼'}` : label;
    }
  }

  function applyLabels() {
    q('fmTitle').textContent = t('fm.title');
    q('fmLocalTitle').textContent = localMode === 'http' && localMeta?.name ? localMeta.name : t('fm.localTitle');
    q('fmLocalMkdir').textContent = t('fm.newFolder');
    q('fmLocalDelete').textContent = t('fm.delete');
    q('fmLocalPickDirBig').textContent = t('fm.openLocalFolder');
    q('fmLocalRetry').textContent = t('fm.retryLocal');
    q('fmLocalUploadFiles').textContent = t('fm.uploadFiles');
    q('fmLocalUploadFilesBig').textContent = t('fm.uploadFiles');
    q('fmLocalUploadDirBig').textContent = t('fm.uploadFolder');
    q('fmLocalEmptyHint').textContent = !explicitLocalApi
      ? t('fm.localHintConnect')
      : (hasFSAccess ? t('fm.localHintFull') : t('fm.localHintFallback'));
    q('fmLocalPickDirBig').hidden = !hasFSAccess;
    q('fmLocalRetry').hidden = Boolean(explicitLocalApi);
    q('fmLocalUploadFiles').hidden = localMode !== 'none';
    q('fmLocalSearch').placeholder = t('fm.filter');
    renderSortHeaders('fmLocal', localSort);

    const host = getHost?.();
    const remoteName = host?.name || t('fm.remoteTitle');
    q('fmRemoteTitle').textContent = remoteName;
    q('fmRemoteMkdir').textContent = t('fm.newFolder');
    q('fmRemoteDelete').textContent = t('fm.delete');
    q('fmRemoteSearch').placeholder = t('fm.filter');
    renderSortHeaders('fmRemote', remoteSort);
    q('fmCancelTransfer').textContent = t('conn.cancel');
    q('fmSendRight').title = t('fm.uploadSelected');
    q('fmSendLeft').title = t('fm.downloadSelected');
    q('fmModalCancel').textContent = t('conn.cancel');

    const plat = remoteMeta?.platform || host?.platform || '';
    q('fmHostBadge').textContent = plat ? `${remoteName} · ${plat}` : remoteName;
  }

  function showBanner(msg, isError = false) {
    const stack = q('fmToastStack');
    if (!stack || !msg) return;
    const toast = document.createElement('div');
    toast.className = 'fmToast' + (isError ? ' error' : ' success');
    toast.setAttribute('role', isError ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'fmToastIcon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = isError ? '!' : '✓';

    const text = document.createElement('span');
    text.className = 'fmToastText';
    text.textContent = msg;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'fmToastClose';
    closeBtn.setAttribute('aria-label', t('toast.dismiss'));
    closeBtn.textContent = '×';

    const dismiss = () => {
      if (!toast.isConnected) return;
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 180);
    };
    closeBtn.onclick = dismiss;

    toast.append(icon, text, closeBtn);
    stack.append(toast);
    // Keep stack tidy (max 4 toasts visible at once)
    while (stack.children.length > 4) {
      stack.firstElementChild?.remove();
    }
    requestAnimationFrame(() => toast.classList.add('visible'));
    setTimeout(dismiss, isError ? 5500 : 3500);
  }

  function closeInlineBar() {
    const prev = modalPrompt;
    modalPrompt = null;
    q('fmModalBackdrop').hidden = true;
    q('fmModalInput').value = '';
    prev?.onCancel?.();
  }

  function openInlineInput({ title, label, initialValue = '', confirmLabel, onConfirm, onCancel }) {
    modalPrompt = { type: 'input', onConfirm, onCancel };
    q('fmModalTitle').textContent = title || confirmLabel;
    q('fmModalMessage').textContent = label;
    const inp = q('fmModalInput');
    inp.hidden = false;
    inp.value = initialValue;
    q('fmModalConfirm').textContent = confirmLabel;
    q('fmModalConfirm').className = 'primary';
    q('fmModalBackdrop').hidden = false;
    inp.focus();
    inp.select();
  }

  function openInlineConfirm({ title, label, confirmLabel, danger = false, onConfirm, onCancel }) {
    modalPrompt = { type: 'confirm', onConfirm, onCancel };
    q('fmModalTitle').textContent = title || confirmLabel;
    q('fmModalMessage').textContent = label;
    q('fmModalInput').hidden = true;
    q('fmModalConfirm').textContent = confirmLabel;
    q('fmModalConfirm').className = danger ? 'fmDangerBtn' : 'primary';
    q('fmModalBackdrop').hidden = false;
    q('fmModalConfirm').focus();
  }

  async function submitModalPrompt() {
    if (!modalPrompt) return;
    const prompt = modalPrompt;
    const value = q('fmModalInput').value.trim();
    if (prompt.type === 'input' && !value) {
      q('fmModalInput').focus();
      return;
    }
    modalPrompt = null;
    q('fmModalBackdrop').hidden = true;
    q('fmModalInput').value = '';
    await prompt.onConfirm(value);
  }

  function confirmModalAsync({ title, label, confirmLabel, danger = false }) {
    return new Promise((resolve) => {
      openInlineConfirm({
        title,
        label,
        confirmLabel,
        danger,
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }

  async function checkOverwriteConflicts({ apiBase, dirPath, dirHandle, incomingNames }) {
    const uniqueNames = Array.from(new Set(incomingNames.filter(Boolean)));
    if (!uniqueNames.length) return { proceed: true, overwrite: false };
    const existingLower = new Set();
    try {
      if (apiBase && dirPath) {
        const data = await api(`${apiBase}/list?path=${encodeURIComponent(dirPath)}`);
        for (const e of data.entries || []) {
          if (e?.name) existingLower.add(e.name.toLowerCase());
        }
      } else if (dirHandle) {
        for await (const [name] of dirHandle.entries()) {
          existingLower.add(name.toLowerCase());
        }
      }
    } catch {
      return { proceed: true, overwrite: false };
    }

    const conflicts = uniqueNames.filter((n) => existingLower.has(n.toLowerCase()));
    if (!conflicts.length) return { proceed: true, overwrite: false };

    const label = conflicts.length === 1
      ? t('fm.overwriteConfirmOne', { name: conflicts[0] })
      : t('fm.overwriteConfirmMany', {
          count: conflicts.length,
          names: conflicts.slice(0, 3).join(', ') + (conflicts.length > 3 ? '…' : ''),
        });
    const ok = await confirmModalAsync({
      title: t('fm.overwriteTitle'),
      label,
      confirmLabel: t('fm.overwriteConfirmBtn'),
      danger: true,
    });
    return { proceed: ok, overwrite: ok };
  }

  function startInlineRename(side, entry, tr, nameWrap, span) {
    if (entry?.isVolume || inlineRenaming || transferBusy) return;
    if (side === 'local' && localMode === 'fsaccess' && typeof entry.handle?.move !== 'function') {
      showBanner(t('fm.renameUnsupportedLocal'), true);
      return;
    }
    inlineRenaming = true;
    tr.draggable = false;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'fmInlineRenameInput';
    input.value = entry.name;
    input.spellcheck = false;
    input.autocomplete = 'off';

    let finished = false;
    const cleanup = () => {
      inlineRenaming = false;
      tr.draggable = true;
      if (input.isConnected) input.replaceWith(span);
    };

    const commit = async () => {
      if (finished) return;
      finished = true;
      const newName = input.value.trim();
      cleanup();
      if (!newName || newName === entry.name) return;
      try {
        if (side === 'remote') {
          await api(`${REMOTE_API}/rename`, 'POST', { path: entry.path, newName });
          showBanner(t('fm.renamedDone', { name: newName }));
          await loadRemoteDir(remotePath);
        } else if (localMode === 'http' && activeLocalApi) {
          await api(`${activeLocalApi}/rename`, 'POST', { path: entry.path, newName });
          showBanner(t('fm.renamedDone', { name: newName }));
          await loadLocalHttpDir(localPath);
        } else if (localMode === 'fsaccess' && typeof entry.handle?.move === 'function') {
          await entry.handle.move(newName);
          showBanner(t('fm.renamedDone', { name: newName }));
          await loadLocalFsAccessDir();
        }
      } catch (err) {
        showBanner(err.message || t('fm.actionFailed'), true);
      }
    };

    input.addEventListener('click', (ev) => ev.stopPropagation());
    input.addEventListener('dblclick', (ev) => ev.stopPropagation());
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void commit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        finished = true;
        cleanup();
      }
    });
    input.addEventListener('blur', () => {
      if (!finished) {
        void commit();
      }
    });

    span.replaceWith(input);
    input.focus();
    const dotIdx = !entry.isDir ? entry.name.lastIndexOf('.') : -1;
    if (dotIdx > 0) input.setSelectionRange(0, dotIdx);
    else input.select();
  }

  function activeRootPath(currentPath, roots) {
    if (!currentPath || !roots?.length) return '';
    const normCur = currentPath.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase() || '/';
    let best = null;
    for (const root of roots) {
      const normRoot = root.path.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase() || '/';
      const matches = normRoot === '/'
        ? normCur.startsWith('/')
        : normCur === normRoot || normCur.startsWith(normRoot + '/');
      if (matches && (!best || normRoot.length > best.len)) {
        best = { path: root.path, len: normRoot.length };
      }
    }
    return best ? best.path : '';
  }

  q('fmModalConfirm').onclick = () => { void submitModalPrompt(); };
  q('fmModalCancel').onclick = closeInlineBar;
  q('fmModalBackdrop').addEventListener('click', (e) => {
    if (e.target === q('fmModalBackdrop')) closeInlineBar();
  });
  q('fmModalBackdrop').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeInlineBar();
    } else if (e.key === 'Enter' && modalPrompt?.type === 'input') {
      e.preventDefault();
      void submitModalPrompt();
    }
  });

  function updateActionButtons() {
    const rSel = Array.from(remoteSelected);
    const lSel = Array.from(localSelected);
    const hasLocalBrowser = localMode === 'http' || localMode === 'fsaccess';
    const remoteInDrives = remotePath === DRIVES_VIEW;
    const localInDrives = localMode === 'http' && localPath === DRIVES_VIEW;
    const lSelActionable = lSel.some((k) => !localEntries.find((e) => (e.path || e.name) === k)?.isVolume);
    const rSelActionable = rSel.some((k) => !remoteEntries.find((e) => e.path === k)?.isVolume);

    q('fmLocalMkdir').hidden = !hasLocalBrowser;
    q('fmLocalDelete').hidden = !hasLocalBrowser;
    q('fmLocalAddressBar').classList.toggle('editable', localMode === 'http');
    q('fmLocalUploadFiles').hidden = hasLocalBrowser;

    q('fmLocalMkdir').disabled = transferBusy || (localMode === 'http' && (!localPath || localInDrives));
    q('fmLocalDelete').disabled = !lSelActionable || transferBusy;

    q('fmRemoteMkdir').disabled = !remotePath || remoteInDrives || transferBusy;
    q('fmRemoteDelete').disabled = !rSelActionable || transferBusy;

    q('fmSendRight').disabled = !lSelActionable || !remotePath || remoteInDrives || transferBusy;
    q('fmSendLeft').disabled = !rSelActionable || localInDrives || transferBusy;
  }

  function formatDriveLabel(root) {
    const name = String(root?.name || '').trim();
    const path = String(root?.path || '').trim();
    if (!name) return path;
    const cleanPath = path.replace(/[\\/]+$/, '').toUpperCase();
    if (cleanPath && !name.toUpperCase().includes(cleanPath)) {
      return `${name} (${path})`;
    }
    return name;
  }

  function buildDriveEntries(roots) {
    return (roots || []).map((root) => ({
      name: formatDriveLabel(root),
      path: root.path,
      isDir: true,
      isVolume: true,
      size: 0,
      mtime: 0,
    }));
  }

  function renderRootBarChips({ bar, roots, currentPath, onSelectDrives, onSelectRoot }) {
    bar.innerHTML = '';
    if (!Array.isArray(roots) || roots.length === 0) return;
    const drivesBtn = document.createElement('button');
    drivesBtn.type = 'button';
    drivesBtn.className = 'fmRootChip fmRootDrivesChip';
    if (currentPath === DRIVES_VIEW) drivesBtn.classList.add('active');
    drivesBtn.textContent = '🖥 ' + t('fm.drives');
    drivesBtn.title = t('fm.drives');
    drivesBtn.onclick = onSelectDrives;
    bar.append(drivesBtn);

    const active = currentPath === DRIVES_VIEW ? '' : activeRootPath(currentPath, roots);
    for (const root of roots) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fmRootChip';
      if (active && active === root.path) btn.classList.add('active');
      btn.textContent = '💾 ' + (root.name || root.path);
      btn.title = root.path;
      btn.onclick = () => onSelectRoot(root.path);
      bar.append(btn);
    }
  }

  // ---- Render Remote Pane ----
  function renderRemoteRoots() {
    renderRootBarChips({
      bar: q('fmRootsBar'),
      roots: remoteMeta?.roots,
      currentPath: remotePath,
      onSelectDrives: () => { void loadRemoteDir(DRIVES_VIEW); },
      onSelectRoot: (rootPath) => { void loadRemoteDir(rootPath); },
    });
  }

  function renderRemoteCrumbs() {
    const wrap = q('fmRemoteCrumbs');
    wrap.innerHTML = '';
    const hasRoots = Boolean(remoteMeta?.roots?.length);
    const sep = remoteMeta?.separator || '/';
    const crumbs = remotePath === DRIVES_VIEW
      ? [{ label: t('fm.drives'), path: DRIVES_VIEW }]
      : (hasRoots ? [{ label: t('fm.drives'), path: DRIVES_VIEW }, ...splitBreadcrumbs(remotePath, sep)] : splitBreadcrumbs(remotePath, sep));
    crumbs.forEach((crumb, idx) => {
      if (idx > 0) {
        const sepEl = document.createElement('span');
        sepEl.className = 'fmCrumbSep';
        sepEl.textContent = '/';
        wrap.append(sepEl);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fmCrumbBtn';
      btn.textContent = crumb.label;
      btn.title = crumb.path === DRIVES_VIEW ? t('fm.drives') : crumb.path;
      btn.onclick = (ev) => {
        ev.stopPropagation();
        void loadRemoteDir(crumb.path);
      };
      wrap.append(btn);
    });
    q('fmRemoteUp').disabled = remotePath === DRIVES_VIEW || (!remoteParent && !hasRoots);
    q('fmRemoteSub').textContent = `${remoteEntries.length} ${t('fm.items')}`;
  }

  function renderRemoteList() {
    const tbody = q('fmRemoteBody');
    const msgBox = q('fmRemoteMessage');
    const table = q('fmRemoteTable');
    tbody.innerHTML = '';
    const filter = remoteFilter.trim().toLowerCase();
    const filtered = filter
      ? remoteEntries.filter((e) => e.name.toLowerCase().includes(filter))
      : remoteEntries;
    const visible = sortEntries(filtered, remoteSort);
    renderSortHeaders('fmRemote', remoteSort);

    if (remoteLoading) {
      table.hidden = true;
      msgBox.hidden = false;
      msgBox.textContent = t('fm.loading');
      return;
    }
    if (visible.length === 0) {
      table.hidden = true;
      msgBox.hidden = false;
      msgBox.textContent = filter ? t('fm.noMatches') : t('fm.emptyFolder');
      q('fmRemoteCheckAll').checked = false;
      updateActionButtons();
      return;
    }

    table.hidden = false;
    msgBox.hidden = true;
    for (const entry of visible) {
      const tr = document.createElement('tr');
      tr.draggable = !entry.isVolume;
      const isSelected = remoteSelected.has(entry.path);
      if (isSelected) tr.classList.add('selected');

      const tdCheck = document.createElement('td');
      tdCheck.className = 'fmColCheck';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isSelected;
      cb.disabled = Boolean(entry.isVolume);
      cb.onclick = (ev) => {
        ev.stopPropagation();
        if (entry.isVolume) return;
        if (cb.checked) remoteSelected.add(entry.path);
        else remoteSelected.delete(entry.path);
        tr.classList.toggle('selected', cb.checked);
        updateActionButtons();
      };
      tdCheck.append(cb);

      const tdName = document.createElement('td');
      tdName.className = 'fmColName';
      const nameWrap = document.createElement('span');
      nameWrap.className = 'fmNameCell';
      nameWrap.append(createIconSvg(entry.isVolume ? 'drive' : entry.isDir ? 'folder' : 'file'));
      const span = document.createElement('span');
      span.className = 'fmEntryName';
      span.textContent = entry.name;
      span.title = entry.name;
      nameWrap.append(span);
      tdName.append(nameWrap);

      const tdSize = document.createElement('td');
      tdSize.className = 'fmColSize';
      tdSize.textContent = entry.isDir ? '—' : formatBytes(entry.size);

      const tdDate = document.createElement('td');
      tdDate.className = 'fmColDate';
      tdDate.textContent = formatDate(entry.mtime);

      tr.onclick = (ev) => {
        if (inlineRenaming) return;
        clearTimeout(renameTimer);
        const now = Date.now();
        if (ev.ctrlKey || ev.metaKey) {
          if (remoteSelected.has(entry.path)) remoteSelected.delete(entry.path);
          else remoteSelected.add(entry.path);
          lastRowClick = { side: 'remote', key: entry.path, time: now };
          renderRemoteList();
          return;
        }
        const alreadySingleSelected =
          !entry.isVolume &&
          remoteSelected.size === 1 &&
          remoteSelected.has(entry.path) &&
          lastRowClick.side === 'remote' &&
          lastRowClick.key === entry.path &&
          now - lastRowClick.time >= 350;
        if (alreadySingleSelected) {
          renameTimer = setTimeout(() => {
            startInlineRename('remote', entry, tr, nameWrap, span);
          }, 260);
          return;
        }
        remoteSelected.clear();
        remoteSelected.add(entry.path);
        lastRowClick = { side: 'remote', key: entry.path, time: now };
        renderRemoteList();
      };
      tr.ondblclick = () => {
        clearTimeout(renameTimer);
        if (inlineRenaming) return;
        if (entry.isDir) void loadRemoteDir(entry.path);
        else void transferRemoteToLocal([entry]);
      };

      // Drag from Remote -> Local
      tr.addEventListener('dragstart', (ev) => {
        if (!remoteSelected.has(entry.path)) {
          remoteSelected.clear();
          remoteSelected.add(entry.path);
          renderRemoteList();
        }
        const dragged = remoteEntries.filter((e) => remoteSelected.has(e.path));
        activeDrag = { source: 'remote', entries: dragged };
        ev.dataTransfer.effectAllowed = 'copy';
        ev.dataTransfer.setData(DRAG_MIME, JSON.stringify({ source: 'remote', count: dragged.length }));
        ev.dataTransfer.setData('text/plain', dragged.map((d) => d.name).join(', '));
      });
      tr.addEventListener('dragend', () => {
        activeDrag = null;
        clearDropHighlights();
      });

      // Allow dropping Local/OS items directly onto a specific Remote folder row
      if (entry.isDir) {
        tr.addEventListener('dragover', (ev) => {
          if (activeDrag?.source === 'remote') return;
          ev.preventDefault();
          ev.stopPropagation();
          tr.classList.add('dropTargetRow');
          showRemoteDropOverlay(entry.name);
        });
        tr.addEventListener('dragleave', () => {
          tr.classList.remove('dropTargetRow');
        });
        tr.addEventListener('drop', async (ev) => {
          if (activeDrag?.source === 'remote') return;
          ev.preventDefault();
          ev.stopPropagation();
          tr.classList.remove('dropTargetRow');
          clearDropHighlights();
          await handleDropOntoRemote(ev, entry.path);
        });
      }

      tr.append(tdCheck, tdName, tdSize, tdDate);
      tbody.append(tr);
    }

    q('fmRemoteCheckAll').checked = visible.length > 0 && visible.every((e) => remoteSelected.has(e.path));
    updateActionButtons();
  }

  async function loadRemoteDir(targetPath) {
    if (targetPath === DRIVES_VIEW) {
      try {
        remoteMeta = await api(`${REMOTE_API}/roots`);
      } catch (err) {
        if (!remoteMeta) {
          showBanner(err.message || t('fm.loadError'), true);
          return;
        }
      }
      remotePath = DRIVES_VIEW;
      remoteParent = '';
      remoteEntries = buildDriveEntries(remoteMeta?.roots);
      remoteSelected.clear();
      remoteLoading = false;
      renderRemoteRoots();
      renderRemoteCrumbs();
      renderRemoteList();
      return;
    }
    const hadPrevious = Boolean(remotePath);
    if (!hadPrevious) {
      remoteLoading = true;
      renderRemoteList();
    }
    try {
      const url = targetPath
        ? `${REMOTE_API}/list?path=${encodeURIComponent(targetPath)}`
        : `${REMOTE_API}/list`;
      const data = await api(url);
      remotePath = data.path || '';
      remoteParent = data.parent || '';
      remoteEntries = Array.isArray(data.entries) ? data.entries : [];
      remoteSelected.clear();
      remoteLoading = false;
      renderRemoteRoots();
      renderRemoteCrumbs();
      renderRemoteList();
    } catch (err) {
      remoteLoading = false;
      if (hadPrevious) {
        renderRemoteRoots();
        renderRemoteCrumbs();
        renderRemoteList();
        showBanner(err.message || t('fm.loadError'), true);
      } else if (remoteMeta?.roots?.length) {
        await loadRemoteDir(DRIVES_VIEW);
        showBanner(err.message || t('fm.loadError'), true);
      } else {
        remoteEntries = [];
        renderRemoteList();
        q('fmRemoteTable').hidden = true;
        q('fmRemoteMessage').hidden = false;
        q('fmRemoteMessage').textContent = err.message || t('fm.loadError');
        showBanner(err.message || t('fm.loadError'), true);
      }
    }
  }

  async function initRemote() {
    try {
      remoteMeta = await api(`${REMOTE_API}/roots`);
      applyLabels();
      renderRemoteRoots();
      const initialPath = remotePath || remoteMeta.home || (remoteMeta.roots?.length ? DRIVES_VIEW : '');
      await loadRemoteDir(initialPath);
    } catch (err) {
      q('fmRemoteTable').hidden = true;
      q('fmRemoteMessage').hidden = false;
      q('fmRemoteMessage').textContent = err.status === 404
        ? t('fm.unsupportedHost')
        : (err.message || t('fm.loadError'));
      showBanner(err.message || t('fm.loadError'), true);
    }
  }

  // ---- Render Local Pane (HTTP Peer OR File System Access API) ----
  function currentLocalHandle() {
    return localMode === 'fsaccess' && localStack.length ? localStack[localStack.length - 1].handle : null;
  }

  function renderLocalRoots() {
    const bar = q('fmLocalRootsBar');
    if (localMode !== 'http' || !localMeta?.roots?.length) {
      bar.innerHTML = '';
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    renderRootBarChips({
      bar,
      roots: localMeta.roots,
      currentPath: localPath,
      onSelectDrives: () => { void loadLocalHttpDir(DRIVES_VIEW); },
      onSelectRoot: (rootPath) => { void loadLocalHttpDir(rootPath); },
    });
  }

  function renderLocalCrumbs() {
    const wrap = q('fmLocalCrumbs');
    wrap.innerHTML = '';
    if (localMode === 'http') {
      const hasRoots = Boolean(localMeta?.roots?.length);
      const sep = localMeta?.separator || '/';
      const crumbs = localPath === DRIVES_VIEW
        ? [{ label: t('fm.drives'), path: DRIVES_VIEW }]
        : (hasRoots ? [{ label: t('fm.drives'), path: DRIVES_VIEW }, ...splitBreadcrumbs(localPath, sep)] : splitBreadcrumbs(localPath, sep));
      crumbs.forEach((crumb, idx) => {
        if (idx > 0) {
          const sepEl = document.createElement('span');
          sepEl.className = 'fmCrumbSep';
          sepEl.textContent = '/';
          wrap.append(sepEl);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fmCrumbBtn';
        btn.textContent = crumb.label;
        btn.title = crumb.path === DRIVES_VIEW ? t('fm.drives') : crumb.path;
        btn.onclick = (ev) => {
          ev.stopPropagation();
          void loadLocalHttpDir(crumb.path);
        };
        wrap.append(btn);
      });
      q('fmLocalUp').disabled = localPath === DRIVES_VIEW || (!localParent && !hasRoots);
    } else if (localMode === 'fsaccess') {
      localStack.forEach((node, idx) => {
        if (idx > 0) {
          const sepEl = document.createElement('span');
          sepEl.className = 'fmCrumbSep';
          sepEl.textContent = '/';
          wrap.append(sepEl);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fmCrumbBtn';
        btn.textContent = node.name;
        btn.onclick = () => {
          localStack = localStack.slice(0, idx + 1);
          void loadLocalFsAccessDir();
        };
        wrap.append(btn);
      });
      q('fmLocalUp').disabled = localStack.length <= 1;
    }
    q('fmLocalSub').textContent = localMode !== 'none' ? `${localEntries.length} ${t('fm.items')}` : '';
  }

  function renderLocalList() {
    const hasDir = localMode === 'http' || (localMode === 'fsaccess' && localStack.length > 0);
    q('fmLocalNav').hidden = !hasDir;
    q('fmLocalSearchRow').hidden = !hasDir;
    q('fmLocalEmpty').hidden = hasDir;
    q('fmLocalTable').hidden = !hasDir;
    renderLocalRoots();
    if (!hasDir) {
      updateActionButtons();
      return;
    }

    renderLocalCrumbs();
    const tbody = q('fmLocalBody');
    tbody.innerHTML = '';
    const filter = localFilter.trim().toLowerCase();
    const filtered = filter
      ? localEntries.filter((e) => e.name.toLowerCase().includes(filter))
      : localEntries;
    const visible = sortEntries(filtered, localSort);
    renderSortHeaders('fmLocal', localSort);

    if (localLoading) {
      q('fmLocalTable').hidden = true;
      q('fmLocalEmpty').hidden = false;
      q('fmLocalEmptyHint').textContent = t('fm.loading');
      return;
    }

    for (const entry of visible) {
      const tr = document.createElement('tr');
      tr.draggable = !entry.isVolume;
      const key = entry.path || entry.name;
      const isSelected = localSelected.has(key);
      if (isSelected) tr.classList.add('selected');

      const tdCheck = document.createElement('td');
      tdCheck.className = 'fmColCheck';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isSelected;
      cb.disabled = Boolean(entry.isVolume);
      cb.onclick = (ev) => {
        ev.stopPropagation();
        if (entry.isVolume) return;
        if (cb.checked) localSelected.add(key);
        else localSelected.delete(key);
        tr.classList.toggle('selected', cb.checked);
        updateActionButtons();
      };
      tdCheck.append(cb);

      const tdName = document.createElement('td');
      tdName.className = 'fmColName';
      const nameWrap = document.createElement('span');
      nameWrap.className = 'fmNameCell';
      nameWrap.append(createIconSvg(entry.isVolume ? 'drive' : entry.isDir ? 'folder' : 'file'));
      const span = document.createElement('span');
      span.className = 'fmEntryName';
      span.textContent = entry.name;
      span.title = entry.name;
      nameWrap.append(span);
      tdName.append(nameWrap);

      const tdSize = document.createElement('td');
      tdSize.className = 'fmColSize';
      tdSize.textContent = entry.isDir ? '—' : formatBytes(entry.size);

      const tdDate = document.createElement('td');
      tdDate.className = 'fmColDate';
      tdDate.textContent = formatDate(entry.mtime);

      tr.onclick = (ev) => {
        if (inlineRenaming) return;
        clearTimeout(renameTimer);
        const now = Date.now();
        if (ev.ctrlKey || ev.metaKey) {
          if (localSelected.has(key)) localSelected.delete(key);
          else localSelected.add(key);
          lastRowClick = { side: 'local', key, time: now };
          renderLocalList();
          return;
        }
        const alreadySingleSelected =
          !entry.isVolume &&
          localSelected.size === 1 &&
          localSelected.has(key) &&
          lastRowClick.side === 'local' &&
          lastRowClick.key === key &&
          now - lastRowClick.time >= 350;
        if (alreadySingleSelected) {
          renameTimer = setTimeout(() => {
            startInlineRename('local', entry, tr, nameWrap, span);
          }, 260);
          return;
        }
        localSelected.clear();
        localSelected.add(key);
        lastRowClick = { side: 'local', key, time: now };
        renderLocalList();
      };
      tr.ondblclick = () => {
        clearTimeout(renameTimer);
        if (inlineRenaming) return;
        if (entry.isDir) {
          if (localMode === 'http') {
            void loadLocalHttpDir(entry.path);
          } else if (localMode === 'fsaccess' && entry.handle) {
            localStack.push({ name: entry.name, handle: entry.handle });
            void loadLocalFsAccessDir();
          }
        } else {
          void transferLocalToRemote([entry]);
        }
      };

      // Drag from Local -> Remote
      tr.addEventListener('dragstart', (ev) => {
        if (!localSelected.has(key)) {
          localSelected.clear();
          localSelected.add(key);
          renderLocalList();
        }
        const dragged = localEntries.filter((e) => localSelected.has(e.path || e.name));
        activeDrag = { source: 'local', entries: dragged };
        ev.dataTransfer.effectAllowed = 'copy';
        ev.dataTransfer.setData(DRAG_MIME, JSON.stringify({ source: 'local', count: dragged.length }));
        ev.dataTransfer.setData('text/plain', dragged.map((d) => d.name).join(', '));
      });
      tr.addEventListener('dragend', () => {
        activeDrag = null;
        clearDropHighlights();
      });

      // Allow dropping Remote items directly onto a specific Local folder row
      if (entry.isDir) {
        tr.addEventListener('dragover', (ev) => {
          if (activeDrag?.source !== 'remote') return;
          ev.preventDefault();
          ev.stopPropagation();
          tr.classList.add('dropTargetRow');
          showLocalDropOverlay(entry.name);
        });
        tr.addEventListener('dragleave', () => {
          tr.classList.remove('dropTargetRow');
        });
        tr.addEventListener('drop', async (ev) => {
          if (activeDrag?.source !== 'remote') return;
          ev.preventDefault();
          ev.stopPropagation();
          tr.classList.remove('dropTargetRow');
          const dragged = activeDrag.entries;
          activeDrag = null;
          clearDropHighlights();
          if (localMode === 'http') {
            await transferRemoteToLocal(dragged, { targetLocalPath: entry.path });
          } else if (localMode === 'fsaccess' && entry.handle) {
            await transferRemoteToLocal(dragged, { targetLocalHandle: entry.handle });
          }
        });
      }

      tr.append(tdCheck, tdName, tdSize, tdDate);
      tbody.append(tr);
    }

    q('fmLocalCheckAll').checked = visible.length > 0 && visible.every((e) => localSelected.has(e.path || e.name));
    updateActionButtons();
  }

  async function loadLocalHttpDir(targetPath) {
    if (!activeLocalApi) return;
    if (targetPath === DRIVES_VIEW) {
      try {
        localMeta = await api(`${activeLocalApi}/roots`);
      } catch {}
      localPath = DRIVES_VIEW;
      localParent = '';
      localEntries = buildDriveEntries(localMeta?.roots);
      localSelected.clear();
      localLoading = false;
      renderLocalList();
      return;
    }
    const hadPrevious = Boolean(localPath);
    if (!hadPrevious) {
      localLoading = true;
      renderLocalList();
    }
    try {
      const url = targetPath
        ? `${activeLocalApi}/list?path=${encodeURIComponent(targetPath)}`
        : `${activeLocalApi}/list`;
      const data = await api(url);
      localPath = data.path || '';
      localParent = data.parent || '';
      localEntries = Array.isArray(data.entries) ? data.entries : [];
      localSelected.clear();
      localLoading = false;
      renderLocalList();
    } catch (err) {
      localLoading = false;
      if (!hadPrevious) {
        if (localMeta?.roots?.length) {
          await loadLocalHttpDir(DRIVES_VIEW);
        } else {
          localEntries = [];
          renderLocalList();
        }
      } else {
        renderLocalList();
      }
      showBanner(err.message || t('fm.loadError'), true);
    }
  }

  async function initLocalHttp() {
    if (localInitPromise) return localInitPromise;
    localInitPromise = (async () => {
      for (const candidate of localApiCandidates()) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2000);
        try {
          const resp = await fetch(`${candidate}/roots`, { cache: 'no-store', signal: ctrl.signal });
          if (!resp.ok) continue;
          const data = await resp.json();
          if (!Array.isArray(data?.roots)) continue;
          activeLocalApi = candidate;
          localMeta = data;
          localMode = 'http';
          applyLabels();
          const initialLocal = localPath || localMeta.home || (localMeta.roots.length ? DRIVES_VIEW : '');
          await loadLocalHttpDir(initialLocal);
          return true;
        } catch {
          // Try next endpoint candidate (loopback HTTP vs localhost vs viewerLocalFsUrls HTTPS).
        } finally {
          clearTimeout(timer);
        }
      }
      if (localMode !== 'fsaccess') {
        localMode = 'none';
        applyLabels();
        renderLocalList();
      }
      return false;
    })();
    try {
      return await localInitPromise;
    } finally {
      localInitPromise = null;
    }
  }

  async function loadLocalFsAccessDir() {
    const dir = currentLocalHandle();
    if (!dir) {
      localEntries = [];
      renderLocalList();
      return;
    }
    localSelected.clear();
    const list = [];
    try {
      for await (const [name, handle] of dir.entries()) {
        let size = 0;
        let mtime = 0;
        const isDir = handle.kind === 'directory';
        if (!isDir) {
          try {
            const f = await handle.getFile();
            size = f.size || 0;
            mtime = Math.floor((f.lastModified || 0) / 1000);
          } catch {}
        }
        list.push({ name, path: name, isDir, size, mtime, handle });
      }
      list.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
      localEntries = list;
      renderLocalList();
    } catch (err) {
      showBanner(err.message || t('fm.loadError'), true);
    }
  }

  async function refreshLocalPane() {
    if (localMode === 'http') await loadLocalHttpDir(localPath);
    else if (localMode === 'fsaccess') await loadLocalFsAccessDir();
  }

  async function pickLocalFolder() {
    if (!hasFSAccess) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      localMode = 'fsaccess';
      localStack = [{ name: handle.name || 'Local', handle }];
      applyLabels();
      await loadLocalFsAccessDir();
    } catch (err) {
      if (err?.name !== 'AbortError') showBanner(err.message || t('fm.loadError'), true);
    }
  }

  // ---- Drop Visual Feedback ----
  function showRemoteDropOverlay(targetFolderName) {
    const area = q('fmRemoteDropArea');
    const ov = q('fmRemoteDropOverlay');
    area.classList.add('dragover');
    const label = targetFolderName ||
      (remotePath === DRIVES_VIEW ? t('fm.drives') : remotePath.split(/[\\/]/).filter(Boolean).pop()) ||
      t('fm.remoteTitle');
    ov.textContent = t('fm.dropToUpload', { target: label });
    ov.hidden = false;
  }

  function showLocalDropOverlay(targetFolderName) {
    const area = q('fmLocalDropArea');
    const ov = q('fmLocalDropOverlay');
    area.classList.add('dragover');
    const label = targetFolderName || localLabelName();
    ov.textContent = t('fm.dropToDownload', { target: label });
    ov.hidden = false;
  }

  function clearDropHighlights() {
    q('fmRemoteDropArea').classList.remove('dragover');
    q('fmLocalDropArea').classList.remove('dragover');
    q('fmRemoteDropOverlay').hidden = true;
    q('fmLocalDropOverlay').hidden = true;
    for (const el of shell.querySelectorAll('.dropTargetRow')) {
      el.classList.remove('dropTargetRow');
    }
  }

  // ---- Transfer Engine ----
  function setProgress(visible, text = '', pct = 0, meta = '') {
    q('fmProgressBar').hidden = !visible;
    if (visible) {
      q('fmProgressText').textContent = text;
      q('fmProgressMeta').textContent = meta;
      q('fmProgressFill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
    }
  }

  function uploadBlobToApi(apiBase, blob, filename, destDir, relPath, overwrite, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open('POST', `${apiBase}/upload`);
      xhr.setRequestHeader('X-Path', encodeURIComponent(destDir));
      xhr.setRequestHeader('X-Filename', encodeURIComponent(filename || 'file'));
      if (relPath) xhr.setRequestHeader('X-Relative-Path', encodeURIComponent(relPath));
      if (overwrite) xhr.setRequestHeader('X-Overwrite', '1');
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onProgress(ev.loaded, ev.total);
      };
      xhr.onload = () => {
        activeXhr = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          let msg = `HTTP ${xhr.status}`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed?.error) msg = parsed.error;
          } catch {}
          reject(new Error(msg));
        }
      };
      xhr.onerror = () => {
        activeXhr = null;
        reject(new Error(t('fm.uploadFailed')));
      };
      xhr.onabort = () => {
        activeXhr = null;
        reject(new Error(t('fm.cancelled')));
      };
      xhr.send(blob);
    });
  }

  async function uploadOsBatchToRemote(fileItems, dirRels, destDir = remotePath) {
    if (!destDir || destDir === DRIVES_VIEW) {
      if (fileItems.length || dirRels.length) showBanner(t('fm.selectDriveFirst'), true);
      return;
    }
    if ((!fileItems.length && !dirRels.length) || transferBusy) return;
    const topNames = [
      ...dirRels.map((d) => d.split('/')[0]),
      ...fileItems.map((it) => (it.relPath || it.file.name).split('/')[0]),
    ];
    const decision = await checkOverwriteConflicts({ apiBase: REMOTE_API, dirPath: destDir, incomingNames: topNames });
    if (!decision.proceed) return;
    const overwrite = decision.overwrite;

    transferBusy = true;
    transferCancelled = false;
    updateActionButtons();
    const totalBytes = fileItems.reduce((acc, it) => acc + (it.file.size || 0), 0);
    let doneBytes = 0;
    let uploadedFiles = 0;
    const startedAt = performance.now();
    const sep = remoteMeta?.separator || '/';

    try {
      if (dirRels.length) {
        setProgress(true, t('fm.preparingFolders'), 0, '');
        await ensureHttpDirs(REMOTE_API, destDir, dirRels, sep);
      }
      for (let i = 0; i < fileItems.length; i++) {
        if (transferCancelled) break;
        const { file, relPath } = fileItems[i];
        const label = t('fm.uploadingItem', { name: file.name, current: i + 1, total: fileItems.length });
        setProgress(true, label, totalBytes > 0 ? (doneBytes / totalBytes) * 100 : 0, `${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}`);
        await uploadBlobToApi(REMOTE_API, file, file.name, destDir, relPath, overwrite, (loaded) => {
          const cur = doneBytes + loaded;
          const pct = totalBytes > 0 ? (cur / totalBytes) * 100 : 100;
          const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
          setProgress(true, label, pct, `${formatBytes(cur)} / ${formatBytes(totalBytes)} · ${formatBytes(cur / elapsed)}/s`);
        });
        doneBytes += file.size || 0;
        uploadedFiles++;
      }
      if (!transferCancelled) {
        showBanner(t('fm.transferredDone', { files: uploadedFiles, folders: dirRels.length }));
      }
    } catch (err) {
      showBanner(err.message || t('fm.uploadFailed'), true);
    } finally {
      transferBusy = false;
      setProgress(false);
      updateActionButtons();
      await loadRemoteDir(remotePath);
    }
  }

  async function transferLocalToRemote(entries, targetRemotePath = remotePath) {
    const actionable = (entries || []).filter((e) => !e?.isVolume);
    if (!actionable.length || transferBusy) return;
    if (!targetRemotePath || targetRemotePath === DRIVES_VIEW) {
      showBanner(t('fm.selectDriveFirst'), true);
      return;
    }

    // Mode 1: Local is File System Access API
    if (localMode === 'fsaccess') {
      const files = [];
      const dirs = [];
      for (const entry of actionable) {
        if (entry.isDir && entry.handle) {
          await walkFsAccessDir(entry.handle, entry.name, files, dirs);
        } else if (entry.handle) {
          const file = await entry.handle.getFile();
          files.push({ file, relPath: entry.name });
        }
      }
      await uploadOsBatchToRemote(files, dirs, targetRemotePath);
      return;
    }

    // Mode 2: Local is HTTP peer (local TailRemote host or 2-machine simulator)
    if (localMode === 'http' && activeLocalApi) {
      const decision = await checkOverwriteConflicts({
        apiBase: REMOTE_API,
        dirPath: targetRemotePath,
        incomingNames: actionable.map((e) => e.name),
      });
      if (!decision.proceed) return;
      const overwrite = decision.overwrite;

      transferBusy = true;
      transferCancelled = false;
      updateActionButtons();
      const remoteSep = remoteMeta?.separator || '/';
      const files = [];
      const dirs = [];
      try {
        setProgress(true, t('fm.scanning'), 0, '');
        await walkHttpFsTree(activeLocalApi, actionable, '', files, dirs);
        if (dirs.length) {
          await ensureHttpDirs(REMOTE_API, targetRemotePath, dirs, remoteSep);
        }
        const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
        let doneBytes = 0;
        let count = 0;
        const startedAt = performance.now();

        for (let i = 0; i < files.length; i++) {
          if (transferCancelled) break;
          const item = files[i];
          const label = t('fm.uploadingItem', { name: item.name, current: i + 1, total: files.length });
          setProgress(true, label, totalBytes > 0 ? (doneBytes / totalBytes) * 100 : 0, `${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}`);
          const ctrl = new AbortController();
          activeAbort = ctrl;
          const resp = await fetch(`${activeLocalApi}/download?path=${encodeURIComponent(item.sourcePath)}`, {
            cache: 'no-store',
            signal: ctrl.signal,
          });
          activeAbort = null;
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          if (transferCancelled) break;
          await uploadBlobToApi(REMOTE_API, blob, item.name, targetRemotePath, item.relPath, overwrite, (loaded) => {
            const cur = doneBytes + loaded;
            const pct = totalBytes > 0 ? (cur / totalBytes) * 100 : 100;
            const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
            setProgress(true, label, pct, `${formatBytes(cur)} / ${formatBytes(totalBytes)} · ${formatBytes(cur / elapsed)}/s`);
          });
          doneBytes += item.size;
          count++;
        }
        if (!transferCancelled) {
          showBanner(t('fm.transferredDone', { files: count, folders: dirs.length }));
        }
      } catch (err) {
        if (err?.name !== 'AbortError') showBanner(err.message || t('fm.uploadFailed'), true);
      } finally {
        activeAbort = null;
        transferBusy = false;
        setProgress(false);
        updateActionButtons();
        await loadRemoteDir(remotePath);
      }
    }
  }

  async function transferRemoteToLocal(entries, opts = {}) {
    const actionable = (entries || []).filter((e) => !e?.isVolume);
    if (!actionable.length || transferBusy) return;

    // Mode 1: Local is HTTP peer (local TailRemote host or 2-machine simulator) -> supports FULL recursive folder & file transfer!
    if (localMode === 'http' && activeLocalApi) {
      const destDir = opts.targetLocalPath || localPath;
      if (!destDir || destDir === DRIVES_VIEW) {
        showBanner(t('fm.selectDriveFirst'), true);
        return;
      }
      const decision = await checkOverwriteConflicts({
        apiBase: activeLocalApi,
        dirPath: destDir,
        incomingNames: actionable.map((e) => e.name),
      });
      if (!decision.proceed) return;
      const overwrite = decision.overwrite;

      transferBusy = true;
      transferCancelled = false;
      updateActionButtons();
      const localSep = localMeta?.separator || '/';
      const files = [];
      const dirs = [];
      try {
        setProgress(true, t('fm.scanning'), 0, '');
        await walkHttpFsTree(REMOTE_API, actionable, '', files, dirs);
        if (dirs.length) {
          await ensureHttpDirs(activeLocalApi, destDir, dirs, localSep);
        }
        const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
        let doneBytes = 0;
        let count = 0;
        const startedAt = performance.now();

        for (let i = 0; i < files.length; i++) {
          if (transferCancelled) break;
          const item = files[i];
          const label = t('fm.downloadingItem', { name: item.name, current: i + 1, total: files.length });
          setProgress(true, label, totalBytes > 0 ? (doneBytes / totalBytes) * 100 : 0, `${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}`);
          const ctrl = new AbortController();
          activeAbort = ctrl;
          const resp = await fetch(`${REMOTE_API}/download?path=${encodeURIComponent(item.sourcePath)}`, {
            cache: 'no-store',
            signal: ctrl.signal,
          });
          activeAbort = null;
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          if (transferCancelled) break;
          await uploadBlobToApi(activeLocalApi, blob, item.name, destDir, item.relPath, overwrite, (loaded) => {
            const cur = doneBytes + loaded;
            const pct = totalBytes > 0 ? (cur / totalBytes) * 100 : 100;
            const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
            setProgress(true, label, pct, `${formatBytes(cur)} / ${formatBytes(totalBytes)} · ${formatBytes(cur / elapsed)}/s`);
          });
          doneBytes += item.size;
          count++;
        }
        if (!transferCancelled) {
          showBanner(t('fm.downloadedFoldersDone', { files: count, folders: dirs.length }));
        }
      } catch (err) {
        if (err?.name !== 'AbortError') showBanner(err.message || t('fm.downloadFailed'), true);
      } finally {
        activeAbort = null;
        transferBusy = false;
        setProgress(false);
        updateActionButtons();
        await loadLocalHttpDir(localPath);
      }
      return;
    }

    // Mode 2: Local is File System Access API -> supports FULL recursive folder & file streaming directly to local disk!
    const destHandle = opts.targetLocalHandle || currentLocalHandle();
    if (localMode === 'fsaccess' && destHandle) {
      const decision = await checkOverwriteConflicts({
        dirHandle: destHandle,
        incomingNames: entries.map((e) => e.name),
      });
      if (!decision.proceed) return;

      transferBusy = true;
      transferCancelled = false;
      updateActionButtons();
      const files = [];
      const dirs = [];
      try {
        setProgress(true, t('fm.scanning'), 0, '');
        await walkHttpFsTree(REMOTE_API, entries, '', files, dirs);
        for (const relDir of dirs) {
          await ensureFsAccessDir(destHandle, relDir);
        }
        const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
        let doneBytes = 0;
        let count = 0;
        const startedAt = performance.now();

        for (let i = 0; i < files.length; i++) {
          if (transferCancelled) break;
          const item = files[i];
          const label = t('fm.downloadingItem', { name: item.name, current: i + 1, total: files.length });
          setProgress(true, label, totalBytes > 0 ? (doneBytes / totalBytes) * 100 : 0, '');
          const ctrl = new AbortController();
          activeAbort = ctrl;
          const resp = await fetch(`${REMOTE_API}/download?path=${encodeURIComponent(item.sourcePath)}`, {
            cache: 'no-store',
            signal: ctrl.signal,
          });
          activeAbort = null;
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

          const segs = item.relPath.split('/').filter(Boolean);
          const leafName = segs.pop() || item.name;
          const parentHandle = segs.length ? await ensureFsAccessDir(destHandle, segs.join('/')) : destHandle;
          const fileHandle = await parentHandle.getFileHandle(leafName, { create: true });
          const writable = await fileHandle.createWritable();
          const reader = resp.body?.getReader();
          if (reader) {
            let received = 0;
            while (true) {
              if (transferCancelled) {
                await reader.cancel();
                await writable.abort();
                break;
              }
              const { done, value } = await reader.read();
              if (done) break;
              await writable.write(value);
              received += value.byteLength;
              const cur = doneBytes + received;
              const pct = totalBytes > 0 ? (cur / totalBytes) * 100 : 100;
              const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
              setProgress(true, label, pct, `${formatBytes(cur)} / ${formatBytes(totalBytes)} · ${formatBytes(cur / elapsed)}/s`);
            }
            if (!transferCancelled) await writable.close();
          } else {
            await writable.write(await resp.blob());
            await writable.close();
          }
          if (!transferCancelled) {
            doneBytes += item.size;
            count++;
          }
        }
        if (!transferCancelled) {
          showBanner(t('fm.downloadedFoldersDone', { files: count, folders: dirs.length }));
        }
      } catch (err) {
        if (err?.name !== 'AbortError') showBanner(err.message || t('fm.downloadFailed'), true);
      } finally {
        activeAbort = null;
        transferBusy = false;
        setProgress(false);
        updateActionButtons();
        await loadLocalFsAccessDir();
      }
      return;
    }

    // Mode 3: Browser fallback (no local folder open yet)
    const hasDirs = entries.some((e) => e.isDir);
    if (hasDirs && hasFSAccess) {
      showBanner(t('fm.openLocalFirstForFolders'), true);
      return;
    }
    const files = [];
    const dirs = [];
    await walkHttpFsTree(REMOTE_API, entries, '', files, dirs);
    for (const item of files) {
      const link = document.createElement('a');
      link.href = `${REMOTE_API}/download?path=${encodeURIComponent(item.sourcePath)}`;
      link.download = item.name;
      document.body.append(link);
      link.click();
      link.remove();
    }
    showBanner(t('fm.downloadedDone', { count: files.length }));
  }

  async function handleDropOntoRemote(ev, targetDir = remotePath) {
    if (activeDrag?.source === 'local') {
      const dragged = activeDrag.entries;
      activeDrag = null;
      await transferLocalToRemote(dragged, targetDir);
      return;
    }
    const files = [];
    const dirs = [];
    const dtItems = Array.from(ev.dataTransfer?.items || []);
    const osEntries = dtItems.map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
    if (osEntries.length) {
      for (const entry of osEntries) {
        try { await walkOsDropEntry(entry, '', files, dirs); } catch {}
      }
    } else {
      for (const file of Array.from(ev.dataTransfer?.files || [])) {
        files.push({ file, relPath: file.name });
      }
    }
    if (files.length || dirs.length) {
      await uploadOsBatchToRemote(files, dirs, targetDir);
    }
  }

  // ---- Wire Controls ----
  q('fmClose').onclick = () => close();
  q('fmCancelTransfer').onclick = () => {
    transferCancelled = true;
    try { activeXhr?.abort(); } catch {}
    try { activeAbort?.abort(); } catch {}
  };

  for (const [suffix, col] of [['ColName', 'name'], ['ColSize', 'size'], ['ColDate', 'mtime']]) {
    q('fmLocal' + suffix).onclick = () => {
      if (localSort.col === col) localSort.dir *= -1;
      else localSort = { col, dir: col === 'name' ? 1 : -1 };
      renderLocalList();
    };
    q('fmRemote' + suffix).onclick = () => {
      if (remoteSort.col === col) remoteSort.dir *= -1;
      else remoteSort = { col, dir: col === 'name' ? 1 : -1 };
      renderRemoteList();
    };
  }

  q('fmLocalPickDirBig').onclick = pickLocalFolder;
  q('fmLocalRetry').onclick = () => { void initLocalHttp(); };
  q('fmLocalUploadFiles').onclick = () => q('fmFileInput').click();
  q('fmLocalUploadFilesBig').onclick = () => q('fmFileInput').click();
  q('fmLocalUploadDirBig').onclick = () => q('fmDirInput').click();

  q('fmFileInput').onchange = (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (files.length) void uploadOsBatchToRemote(files.map((file) => ({ file, relPath: file.name })), []);
  };
  q('fmDirInput').onchange = (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (files.length) {
      const dirs = new Set();
      const items = files.map((file) => {
        const rel = file.webkitRelativePath || file.name;
        const parts = rel.split('/');
        if (parts.length > 1) dirs.add(parts.slice(0, -1).join('/'));
        return { file, relPath: rel };
      });
      void uploadOsBatchToRemote(items, Array.from(dirs));
    }
  };

  q('fmLocalUp').onclick = () => {
    if (localMode === 'http') {
      if (localParent) {
        void loadLocalHttpDir(localParent);
      } else if (localPath !== DRIVES_VIEW && localMeta?.roots?.length) {
        void loadLocalHttpDir(DRIVES_VIEW);
      }
    } else if (localMode === 'fsaccess' && localStack.length > 1) {
      localStack.pop();
      void loadLocalFsAccessDir();
    }
  };
  q('fmLocalRefresh').onclick = () => { void refreshLocalPane(); };
  q('fmLocalSearch').oninput = (e) => {
    localFilter = e.target.value || '';
    renderLocalList();
  };
  q('fmLocalCheckAll').onchange = (e) => {
    localSelected.clear();
    if (e.target.checked) {
      for (const item of localEntries) localSelected.add(item.path || item.name);
    }
    renderLocalList();
  };
  function enterLocalPathEdit() {
    if (localMode !== 'http') return;
    const form = q('fmLocalPathForm');
    const crumbs = q('fmLocalCrumbs');
    if (!form.hidden) return;
    form.hidden = false;
    crumbs.hidden = true;
    const inp = q('fmLocalPathInput');
    inp.value = localPath === DRIVES_VIEW ? '' : localPath;
    inp.focus();
    inp.select();
  }
  function exitLocalPathEdit() {
    q('fmLocalPathForm').hidden = true;
    q('fmLocalCrumbs').hidden = false;
  }
  q('fmLocalAddressBar').addEventListener('click', (e) => {
    if (localMode !== 'http') return;
    if (e.target.closest('.fmCrumbBtn') || e.target.closest('.fmPathForm')) return;
    enterLocalPathEdit();
  });
  q('fmLocalPathForm').onsubmit = (e) => {
    e.preventDefault();
    const next = q('fmLocalPathInput').value.trim();
    exitLocalPathEdit();
    if (next && localMode === 'http') void loadLocalHttpDir(next);
  };
  q('fmLocalPathInput').addEventListener('blur', () => {
    exitLocalPathEdit();
  });
  q('fmLocalPathInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      exitLocalPathEdit();
    }
  });

  q('fmLocalMkdir').onclick = () => {
    if (localMode === 'none' || (localMode === 'http' && localPath === DRIVES_VIEW)) return;
    openInlineInput({
      label: t('fm.newFolderPrompt'),
      confirmLabel: t('fm.create'),
      onConfirm: async (name) => {
        try {
          if (localMode === 'http') {
            await api(`${activeLocalApi}/mkdir`, 'POST', { path: localPath, name });
            showBanner(t('fm.folderCreated', { name }));
            await loadLocalHttpDir(localPath);
          } else if (localMode === 'fsaccess') {
            const dir = currentLocalHandle();
            if (!dir) return;
            await dir.getDirectoryHandle(name, { create: true });
            showBanner(t('fm.folderCreated', { name }));
            await loadLocalFsAccessDir();
          }
        } catch (err) {
          showBanner(err.message || t('fm.actionFailed'), true);
        }
      },
    });
  };
  q('fmLocalDelete').onclick = () => {
    const keys = Array.from(localSelected).filter((k) => !localEntries.find((e) => (e.path || e.name) === k)?.isVolume);
    if (!keys.length) return;
    const label = keys.length === 1
      ? t('fm.deleteConfirmOne', { name: localEntries.find((e) => (e.path || e.name) === keys[0])?.name || keys[0] })
      : t('fm.deleteConfirmLocal', { count: keys.length });
    openInlineConfirm({
      label,
      confirmLabel: t('fm.delete'),
      danger: true,
      onConfirm: async () => {
        try {
          if (localMode === 'http') {
            await api(`${activeLocalApi}/delete`, 'POST', { paths: keys });
            showBanner(t('fm.deletedDone', { count: keys.length }));
            await loadLocalHttpDir(localPath);
          } else if (localMode === 'fsaccess') {
            const dir = currentLocalHandle();
            if (!dir) return;
            for (const name of keys) await dir.removeEntry(name, { recursive: true });
            showBanner(t('fm.deletedDone', { count: keys.length }));
            await loadLocalFsAccessDir();
          }
        } catch (err) {
          showBanner(err.message || t('fm.actionFailed'), true);
        }
      },
    });
  };

  q('fmSendRight').onclick = () => {
    const chosen = localEntries.filter((e) => !e.isVolume && localSelected.has(e.path || e.name));
    void transferLocalToRemote(chosen);
  };
  q('fmSendLeft').onclick = () => {
    const chosen = remoteEntries.filter((e) => !e.isVolume && remoteSelected.has(e.path));
    void transferRemoteToLocal(chosen);
  };

  q('fmRemoteUp').onclick = () => {
    if (remoteParent) void loadRemoteDir(remoteParent);
    else if (remotePath !== DRIVES_VIEW && remoteMeta?.roots?.length) void loadRemoteDir(DRIVES_VIEW);
  };
  q('fmRemoteRefresh').onclick = () => { void loadRemoteDir(remotePath); };
  q('fmRemoteSearch').oninput = (e) => {
    remoteFilter = e.target.value || '';
    renderRemoteList();
  };
  q('fmRemoteCheckAll').onchange = (e) => {
    remoteSelected.clear();
    if (e.target.checked) {
      for (const item of remoteEntries) remoteSelected.add(item.path);
    }
    renderRemoteList();
  };

  function enterRemotePathEdit() {
    const form = q('fmPathForm');
    const crumbs = q('fmRemoteCrumbs');
    if (!form.hidden) return;
    form.hidden = false;
    crumbs.hidden = true;
    const inp = q('fmPathInput');
    inp.value = remotePath === DRIVES_VIEW ? '' : remotePath;
    inp.focus();
    inp.select();
  }
  function exitRemotePathEdit() {
    q('fmPathForm').hidden = true;
    q('fmRemoteCrumbs').hidden = false;
  }
  q('fmRemoteAddressBar').addEventListener('click', (e) => {
    if (e.target.closest('.fmCrumbBtn') || e.target.closest('.fmPathForm')) return;
    enterRemotePathEdit();
  });
  q('fmPathForm').onsubmit = (e) => {
    e.preventDefault();
    const next = q('fmPathInput').value.trim();
    exitRemotePathEdit();
    if (next) void loadRemoteDir(next);
  };
  q('fmPathInput').addEventListener('blur', () => {
    exitRemotePathEdit();
  });
  q('fmPathInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      exitRemotePathEdit();
    }
  });

  q('fmRemoteMkdir').onclick = () => {
    if (!remotePath || remotePath === DRIVES_VIEW) return;
    openInlineInput({
      label: t('fm.newFolderPrompt'),
      confirmLabel: t('fm.create'),
      onConfirm: async (name) => {
        try {
          await api(`${REMOTE_API}/mkdir`, 'POST', { path: remotePath, name });
          showBanner(t('fm.folderCreated', { name }));
          await loadRemoteDir(remotePath);
        } catch (err) {
          showBanner(err.message || t('fm.actionFailed'), true);
        }
      },
    });
  };

  q('fmRemoteDelete').onclick = () => {
    const paths = Array.from(remoteSelected).filter((p) => !remoteEntries.find((e) => e.path === p)?.isVolume);
    if (!paths.length) return;
    const label = paths.length === 1
      ? t('fm.deleteConfirmOne', { name: remoteEntries.find((e) => e.path === paths[0])?.name || paths[0] })
      : t('fm.deleteConfirmMany', { count: paths.length });
    openInlineConfirm({
      label,
      confirmLabel: t('fm.delete'),
      danger: true,
      onConfirm: async () => {
        try {
          await api(`${REMOTE_API}/delete`, 'POST', { paths });
          showBanner(t('fm.deletedDone', { count: paths.length }));
          await loadRemoteDir(remotePath);
        } catch (err) {
          showBanner(err.message || t('fm.actionFailed'), true);
        }
      },
    });
  };

  // ---- Panel-Level Drag & Drop (Both Directions!) ----
  const remoteDropArea = q('fmRemoteDropArea');
  remoteDropArea.addEventListener('dragover', (e) => {
    if (activeDrag?.source === 'remote') return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    showRemoteDropOverlay();
  });
  remoteDropArea.addEventListener('dragleave', (e) => {
    if (!remoteDropArea.contains(e.relatedTarget)) {
      q('fmRemoteDropArea').classList.remove('dragover');
      q('fmRemoteDropOverlay').hidden = true;
    }
  });
  remoteDropArea.addEventListener('drop', async (e) => {
    if (activeDrag?.source === 'remote') return;
    e.preventDefault();
    e.stopPropagation();
    clearDropHighlights();
    await handleDropOntoRemote(e, remotePath);
  });

  const localDropArea = q('fmLocalDropArea');
  localDropArea.addEventListener('dragover', (e) => {
    if (activeDrag?.source !== 'remote') return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    showLocalDropOverlay();
  });
  localDropArea.addEventListener('dragleave', (e) => {
    if (!localDropArea.contains(e.relatedTarget)) {
      q('fmLocalDropArea').classList.remove('dragover');
      q('fmLocalDropOverlay').hidden = true;
    }
  });
  localDropArea.addEventListener('drop', async (e) => {
    if (activeDrag?.source !== 'remote') return;
    e.preventDefault();
    e.stopPropagation();
    const dragged = activeDrag.entries;
    activeDrag = null;
    clearDropHighlights();
    await transferRemoteToLocal(dragged);
  });

  dialog.addEventListener('cancel', (e) => {
    if (modalPrompt) {
      e.preventDefault();
      closeInlineBar();
      return;
    }
    if (!q('fmPathForm').hidden || !q('fmLocalPathForm').hidden) {
      e.preventDefault();
      exitRemotePathEdit();
      exitLocalPathEdit();
    }
  });
  dialog.addEventListener('close', () => {
    closeInlineBar();
    clearDropHighlights();
    button.setAttribute('aria-expanded', 'false');
    onOpenChange?.(false);
    restoreStageFocus?.(button);
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  function open() {
    applyLabels();
    if (!dialog.open) {
      dialog.showModal();
      button.setAttribute('aria-expanded', 'true');
      onOpenChange?.(true);
    }
    void initRemote();
    if (localMode !== 'fsaccess') {
      void initLocalHttp();
    }
  }

  function refreshHost() {
    applyLabels();
    if (remotePath) {
      renderRemoteRoots();
      renderRemoteCrumbs();
    }
    if (localMode === 'http' && localPath) {
      renderLocalRoots();
      renderLocalCrumbs();
    }
    if (dialog.open && localMode === 'none') {
      void initLocalHttp();
    }
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  button.onclick = () => {
    if (dialog.open) close();
    else open();
  };

  applyLabels();

  return {
    open,
    close,
    isOpen: () => dialog.open,
    refreshHost,
  };
}

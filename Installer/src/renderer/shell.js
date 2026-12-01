const frame = document.querySelector('#catalog-frame');
const panels = [...document.querySelectorAll('[data-panel]')];
const navButtons = [...document.querySelectorAll('[data-view]')];
const list = document.querySelector('#download-list');
const installedList = document.querySelector('#installed-list');
const toast = document.querySelector('#toast');
let platform = 'windows';
let architecture = 'x64';
let siteBase = '';
let appConfig = null;
let browseUrl = '';
let hostReady = false;

function text(key) { return window.appToolhouseLocaleRuntime.text(key); }
function operationError(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  return '';
}
function errorText(error, fallback) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  return fallback;
}

function renderLocale() {
  const locale = window.appToolhouseLocaleRuntime.locale;
  document.documentElement.lang = locale;
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = text(element.dataset.i18n);
  });
  document.querySelector('#settings-language-select').value = locale;
  document.querySelector('#breadcrumb').dataset.i18n = currentView === 'browse' ? 'browseSoftware' : currentView;
  document.querySelector('#breadcrumb').textContent = text(document.querySelector('#breadcrumb').dataset.i18n);
  if (siteBase && hostReady) {
    const siteLocale = appConfig?.edition === 'open-source' ? 'en' : locale;
    const siteUrl = new URL(siteBase, document.baseURI);
    let frameUrl;
    if (appConfig?.mode === 'database') {
      // Keep the configured site prefix (for example /site/ in the bundled
      // Tauri asset host) when switching between the English and localized
      // directory routes.
      const basePath = siteUrl.pathname.endsWith('/') ? siteUrl.pathname : `${siteUrl.pathname}/`;
      const localizedPath = currentView === 'browse'
        ? (siteLocale === 'en' ? '' : `${siteLocale}/`)
        : (siteLocale === 'en' ? 'software/' : `${siteLocale}/software/`);
      frameUrl = new URL(localizedPath, new URL(basePath, siteUrl));
    } else {
      frameUrl = new URL(siteLocale === 'zh' ? 'zh/index.html' : 'index.html', siteUrl);
    }
    frameUrl.searchParams.set('surface', 'desktop');
    frameUrl.searchParams.set('platform', platform);
    frameUrl.searchParams.set('architecture', architecture);
    frameUrl.searchParams.set('catalog', appConfig?.configVersion || appConfig?.edition || 'current');
    browseUrl = frameUrl.toString();
    if (frame.src !== browseUrl) frame.src = browseUrl;
  }
  renderDownloads(lastDownloads);
}

let currentView = 'browse';
let lastDownloads = [];
function showToast(message, detail = '') {
  toast.textContent = detail ? `${message} ${detail}` : message;
  toast.title = detail;
  toast.classList.add('visible');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function setView(view) {
  currentView = view;
  panels.forEach((panel) => { panel.hidden = panel.dataset.panel !== view; });
  navButtons.forEach((button) => button.classList.toggle('selected', button.dataset.view === view));
  const key = view === 'browse' ? 'browseSoftware' : view;
  const breadcrumb = document.querySelector('#breadcrumb');
  breadcrumb.dataset.i18n = key;
  breadcrumb.textContent = text(key);
  if (view === 'browse' && browseUrl) {
    frame.src = 'about:blank';
    requestAnimationFrame(() => { frame.src = browseUrl; });
  }
}

function formatBytes(value) {
  if (!value) return '0 B';
  const unit = value >= 1_000_000 ? 'MB' : 'KB';
  return `${(value / (unit === 'MB' ? 1_000_000 : 1_000)).toFixed(1)} ${unit}`;
}

function stateText(item) {
  if (item.state === 'ready') return text('verified');
  if (item.state === 'failed') return text('failed');
  if (item.state === 'canceled') return text('canceled');
  if (item.state === 'stopping') return text('stopping');
  if (item.state === 'verifying') return text('verifying');
  if (item.state === 'downloading') {
    const percent = item.totalBytes ? ` · ${Math.min(100, Math.round(item.bytes / item.totalBytes * 100))}%` : '';
    return `${text('downloading')} · ${formatBytes(item.bytes)}${item.totalBytes ? ` / ${formatBytes(item.totalBytes)}` : ''}${percent}`;
  }
  return text('queued');
}

function renderDownloads(items) {
  lastDownloads = items;
  publishDownloadStates(items);
  const activeCount = items.filter((item) => ['queued', 'downloading', 'verifying', 'stopping'].includes(item.state)).length;
  const countBadge = document.querySelector('#download-count');
  countBadge.textContent = String(activeCount);
  countBadge.hidden = activeCount === 0;
  if (!items.length) {
    list.replaceChildren();
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = text('noDownloads');
    list.append(empty);
    return;
  }
  list.replaceChildren(...items.map((item) => {
    const row = document.createElement('article');
    row.className = 'download-row';
    const mark = document.createElement('span');
    mark.className = 'download-mark';
    mark.textContent = item.name;
    mark.setAttribute('aria-label', item.name);
    mark.style.width = 'auto';
    mark.style.minWidth = '64px';
    mark.style.maxWidth = '112px';
    mark.style.height = 'auto';
    mark.style.minHeight = '32px';
    mark.style.padding = '5px 7px';
    mark.style.fontSize = '9px';
    mark.style.lineHeight = '1.05';
    mark.style.textAlign = 'center';
    mark.style.overflowWrap = 'anywhere';
    const info = document.createElement('div'); info.className = 'download-info';
    const heading = document.createElement('div'); heading.className = 'download-title';
    const name = document.createElement('b'); name.textContent = item.name;
    const version = document.createElement('small'); version.textContent = `v${item.version} · ${item.platform === 'macos' ? 'macOS' : item.platform === 'android' ? 'Android' : 'Windows'}`;
    heading.append(name, version);
    const state = document.createElement('div'); state.className = `download-state ${item.state}`;
    const status = document.createElement('span'); status.textContent = stateText(item);
    state.append(status);
    let errorDetails;
    if (item.state === 'failed' && item.error) {
      errorDetails = document.createElement('details'); errorDetails.className = 'download-error';
      const summary = document.createElement('summary'); summary.textContent = text('technicalDetails');
      const message = document.createElement('p'); message.textContent = item.error;
      errorDetails.append(summary, message);
    }
    const progress = document.createElement('progress'); progress.max = item.totalBytes || item.bytes || 1; progress.value = item.bytes;
    if (item.state === 'ready') progress.value = progress.max;
    info.append(heading, state, progress);
    if (errorDetails) info.append(errorDetails);
    const actions = document.createElement('div'); actions.className = 'download-actions';
    if (['queued', 'downloading', 'verifying'].includes(item.state)) {
      const stop = document.createElement('button'); stop.className = 'small-primary'; stop.textContent = text('stop'); stop.addEventListener('click', async () => { stop.disabled = true; try { await window.appToolhouse.cancelDownload(item.id); renderDownloads(await window.appToolhouse.listDownloads()); } catch (error) { stop.disabled = false; showToast(text('requestFailed'), error instanceof Error ? error.message : ''); } }); actions.append(stop);
    } else if (item.state === 'stopping') {
      const stopping = document.createElement('button'); stopping.className = 'text-button'; stopping.textContent = text('stopping'); stopping.disabled = true; actions.append(stopping);
    }
    if (item.state === 'ready') {
      const open = document.createElement('button'); open.className = 'small-primary'; open.textContent = text('showFile'); open.addEventListener('click', async () => { try { await window.appToolhouse.revealDownload(item.id); } catch (error) { showToast(text('requestFailed'), error instanceof Error ? error.message : ''); } }); actions.append(open);
      const install = document.createElement('button'); install.className = 'small-primary'; install.textContent = item.platform === 'android' ? text('open') : text('install'); install.addEventListener('click', async () => { try { await launchReadyInstall(item); } catch (error) { showToast(text('installFailed'), error instanceof Error ? error.message : ''); } }); actions.append(install);
      if (item.platform !== 'android') {
        const record = document.createElement('button'); record.className = 'text-button'; record.textContent = text('markInstalled'); record.addEventListener('click', async () => {
          if (!window.confirm(text('confirmMarkInstalled'))) return;
          try { await saveInstallRecord(item); }
          catch (error) { showToast(text('requestFailed'), error instanceof Error ? error.message : ''); }
        }); actions.append(record);
      }
    }
    if (item.state === 'failed' || item.state === 'canceled') {
      const resume = document.createElement('button'); resume.className = 'small-primary'; resume.textContent = text('continue'); resume.addEventListener('click', async () => {
        try { await window.appToolhouse.resumeDownload(item.id); }
        catch (error) { showToast(text('requestFailed'), error instanceof Error ? error.message : ''); }
      }); actions.append(resume);
    }
    if (!['queued', 'downloading', 'verifying', 'stopping'].includes(item.state)) {
      const remove = document.createElement('button'); remove.className = 'text-button'; remove.textContent = text('removeFromList'); remove.addEventListener('click', async () => { try { await window.appToolhouse.removeDownload(item.id, false); renderDownloads(await window.appToolhouse.listDownloads()); } catch (error) { showToast(text('removeFailed'), operationError(error) || text('removeFailed')); } }); actions.append(remove);
      const deleteFile = document.createElement('button'); deleteFile.className = 'text-button danger-button'; deleteFile.textContent = text('deleteFile'); deleteFile.addEventListener('click', async () => { if (!window.confirm(text('confirmDeleteDownload'))) return; try { await window.appToolhouse.removeDownload(item.id, true); renderDownloads(await window.appToolhouse.listDownloads()); } catch (error) { showToast(text('deleteFailed'), operationError(error) || text('deleteFailed')); } }); actions.append(deleteFile);
    }
    row.append(mark, info, actions);
    return row;
  }));
}

function publishDownloadStates(items) {
  if (!frame.contentWindow || !frame.src || frame.src === 'about:blank') return;
  const origin = new URL(frame.src).origin;
  for (const item of items) frame.contentWindow.postMessage({ namespace: 'apptoolhouse', type: 'download-state', productId: item.productId, platform: item.platform, state: item.state }, origin);
}

function isPackageUrl(url) {
  return /\.(exe|dmg|zip|apk)(?:$|[?#])/i.test(url.pathname + url.search + url.hash);
}

function installBrowserDownloadInterceptor() {
  try {
    const document = frame.contentWindow?.document;
    if (!document || document.__apptoolhouseDownloadInterceptor) return;
    document.__apptoolhouseDownloadInterceptor = true;
    document.addEventListener('click', async (event) => {
      const ElementType = document.defaultView?.Element;
      const element = ElementType && event.target instanceof ElementType ? event.target.closest('a[href], [data-download-url]') : null;
      if (!element) return;
      const rawUrl = element.getAttribute('data-download-url') || element.href;
      if (!rawUrl) return;
      let url;
      try { url = new URL(rawUrl, document.baseURI); } catch { return; }
      if (!isPackageUrl(url)) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        await window.appToolhouse.requestDownloadUrl(url.toString(), element.getAttribute('data-download-platform') || platform, platform === 'android' ? undefined : architecture);
        renderDownloads(await window.appToolhouse.listDownloads());
        showToast(text('added'));
      } catch (error) {
        showToast(text('requestFailed'), errorText(error, 'Download URL is not recognized.'));
      }
    }, true);
  } catch { /* Cross-origin pages are handled by Tauri on_download. */ }
}

async function launchReadyInstall(item) {
  await window.appToolhouse.launchInstall(item.id);
  if (item.platform !== 'android' && window.confirm(text('confirmInstalled'))) await saveInstallRecord(item);
}

async function saveInstallRecord(item) {
  await window.appToolhouse.recordInstall(item.id);
  await refreshInstalls();
  showToast(text('installRecorded'));
}

function renderInstalls(items) {
  installedList.replaceChildren();
  if (!items.length) { const empty = document.createElement('div'); empty.className = 'empty-state'; empty.textContent = text('noInstalls'); installedList.append(empty); return; }
  installedList.append(...items.map((item) => { const row = document.createElement('article'); row.className = 'download-row'; const info = document.createElement('div'); info.className = 'download-info'; const title = document.createElement('div'); title.className = 'download-title'; const name = document.createElement('b'); name.textContent = item.name; const version = document.createElement('small'); version.textContent = `v${item.version} · ${item.platform === 'macos' ? 'macOS' : item.platform === 'android' ? 'Android' : 'Windows'}`; title.append(name, version); const state = document.createElement('div'); state.className = 'download-state ready'; const installedAt = /^\d+$/.test(String(item.installedAt)) ? new Date(Number(item.installedAt) * 1000) : new Date(item.installedAt); state.textContent = `${text('recorded')} · ${Number.isNaN(installedAt.getTime()) ? '' : installedAt.toLocaleString()}`; info.append(title); if (item.installLocation) { const location = document.createElement('div'); location.className = 'install-location'; location.textContent = `${text('location')}: ${item.installLocation}`; info.append(location); } info.append(state); const actions = document.createElement('div'); actions.className = 'download-actions'; if (item.uninstallerPath) { const uninstall = document.createElement('button'); uninstall.className = 'small-primary'; uninstall.textContent = text('openUninstaller'); uninstall.addEventListener('click', async () => { try { await window.appToolhouse.openUninstaller(item.productId); if (!window.confirm(text('confirmUninstalled'))) return; await window.appToolhouse.completeUninstall(item.productId); await refreshInstalls(); showToast(text('uninstallRecorded')); } catch (error) { showToast(text('uninstallerFailed'), error instanceof Error ? error.message : ''); } }); actions.append(uninstall); } const remove = document.createElement('button'); remove.className = 'text-button'; remove.textContent = text('removeRecord'); remove.addEventListener('click', async () => { if (!window.confirm(text('confirmRemoveRecord'))) return; await window.appToolhouse.removeInstallRecord(item.productId); await refreshInstalls(); }); actions.append(remove); row.append(info, actions); return row; }));
}
async function refreshInstalls() { renderInstalls(await window.appToolhouse.listInstalls()); }
let downloadRefreshInFlight = false;
async function refreshDownloads() {
  if (downloadRefreshInFlight) return;
  downloadRefreshInFlight = true;
  try { renderDownloads(await window.appToolhouse.listDownloads()); }
  finally { downloadRefreshInFlight = false; }
}

function setLocale(locale) {
  window.appToolhouseLocaleRuntime.set(locale);
  renderLocale();
}

navButtons.forEach((button) => button.addEventListener('click', () => { setView(button.dataset.view); if (button.dataset.view === 'installed') void refreshInstalls(); }));
frame.addEventListener('error', () => showToast('The software library could not be loaded', frame.src));
document.querySelector('#open-downloads').addEventListener('click', () => window.appToolhouse.openDownloadsFolder());
document.querySelector('#settings-open-folder').addEventListener('click', () => window.appToolhouse.openDownloadsFolder());
document.querySelector('#settings-open-source-notices').addEventListener('click', () => window.appToolhouse.openOpenSourceNotices());
document.querySelector('#settings-language-select').addEventListener('change', (event) => setLocale(event.target.value));

window.addEventListener('message', async (event) => {
  // WebView2 can expose a different WindowProxy for the embedded frame after
  // a route navigation. The origin is the security boundary; rejecting only
  // a mismatched object reference keeps downloads working after navigation.
  if (event.origin !== new URL(frame.src).origin) return;
  const message = event.data;
  if (!message || message.namespace !== 'apptoolhouse') return;
  if (message.type === 'locale-changed' && ['en', 'zh', 'de', 'fr', 'ja', 'ko'].includes(message.locale)) {
    setLocale(message.locale);
    return;
  }
  if (message.type === 'platform-changed' && ['windows', 'macos'].includes(message.platform)) {
    platform = message.platform;
    window.sessionStorage.setItem('apptoolhouse.platform', platform);
    if (browseUrl) {
      const nextBrowseUrl = new URL(browseUrl);
      nextBrowseUrl.searchParams.set('platform', platform);
      browseUrl = nextBrowseUrl.toString();
    }
    return;
  }
  if (message.type === 'request-install' && typeof message.productId === 'string' && ['windows', 'macos'].includes(message.platform)) {
    const item = lastDownloads.find((download) => download.productId === message.productId && download.platform === message.platform && download.state === 'ready');
    if (!item) return;
    try { await launchReadyInstall(item); }
    catch (error) { showToast(text('installFailed'), error instanceof Error ? error.message : ''); }
    return;
  }
  if (message.type !== 'request-download' || typeof message.productId !== 'string' || !['windows', 'macos', 'android'].includes(message.platform) || (message.architecture !== undefined && !['x64', 'arm64'].includes(message.architecture))) return;
  try {
    await window.appToolhouse.requestDownload(message.productId, message.platform, message.architecture);
    renderDownloads(await window.appToolhouse.listDownloads());
    showToast(text('added'));
  } catch (error) { showToast(text('requestFailed'), error instanceof Error ? error.message : ''); }
});

Promise.all([window.appToolhouse.getPlatform(), window.appToolhouse.getArchitecture()]).then(([value, arch]) => {
  platform = value;
  architecture = arch;
  // The native host is authoritative for the initial platform. This clears a
  // stale manual choice from an earlier run while still allowing the embedded
  // page to change platform after startup.
  window.sessionStorage.setItem('apptoolhouse.platform', value);
  hostReady = true;
  renderLocale();
});
window.appToolhouse.getAppConfig().then((config) => {
  appConfig = config;
  return appConfig.mode === 'database' ? window.appToolhouse.refreshCatalog().catch((error) => showToast('Using the last catalog snapshot', error instanceof Error ? error.message : '')) : null;
}).then(() => window.appToolhouse.getSiteUrl()).then((url) => {
  siteBase = url.endsWith('/') ? url : `${url}/`;
  renderLocale();
});
window.appToolhouse.listDownloads().then(renderDownloads);
window.appToolhouse.listInstalls().then(renderInstalls);
window.appToolhouse.onDownloadChanged(renderDownloads);
window.appToolhouse.onDownloadInterceptError?.((message) => showToast(text('requestFailed'), message));
// Events provide immediate updates; polling repairs missed events after a WebView
// reload, sleep/wake, or a listener registration race.
window.setInterval(() => {
  if (lastDownloads.some((item) => ['queued', 'downloading', 'verifying', 'stopping'].includes(item.state))) refreshDownloads();
}, 1000);
frame.addEventListener('load', () => { installBrowserDownloadInterceptor(); publishDownloadStates(lastDownloads); });
document.addEventListener('apptoolhouse:locale-changed', renderLocale);
document.addEventListener('apptoolhouse:downloads-changed', async () => renderDownloads(await window.appToolhouse.listDownloads()));
renderLocale();

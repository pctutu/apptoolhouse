(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  const invokeCommand = (command, args) => invoke(command, args);
  window.appToolhouse = {
    getPlatform: () => invokeCommand('get_platform'),
    getArchitecture: () => invokeCommand('get_architecture'),
    getSiteUrl: () => invokeCommand('get_site_url'),
    getAppConfig: () => invokeCommand('get_app_config'),
    refreshCatalog: () => invokeCommand('refresh_catalog'),
    listDownloads: () => invokeCommand('list_downloads'),
    resumeDownload: (id) => invokeCommand('resume_download', { id }),
    removeDownload: (id, deleteFile) => invokeCommand('remove_download', { id, deleteFile }),
    listInstalls: () => invokeCommand('list_installs'),
    requestDownload: async (productId, platform, architecture) => {
      const result = await invokeCommand('request_download', { productId, platform, architecture });
      window.dispatchEvent(new Event('apptoolhouse:downloads-changed'));
      return result;
    },
    requestDownloadUrl: async (url, platform, architecture) => {
      const result = await invokeCommand('request_download_url', { url, platform, architecture });
      window.dispatchEvent(new Event('apptoolhouse:downloads-changed'));
      return result;
    },
    cancelDownload: (id) => invokeCommand('cancel_download', { id }),
    revealDownload: (id) => invokeCommand('reveal_download', { id }),
    launchInstall: (id) => invokeCommand('launch_install', { id }),
    recordInstall: (id, installLocation, uninstallerPath) => invokeCommand('record_install', { id, installLocation, uninstallerPath: uninstallerPath || null }),
    openUninstaller: (productId) => invokeCommand('open_uninstaller', { productId }),
    completeUninstall: (productId) => invokeCommand('complete_uninstall', { productId }),
    removeInstallRecord: (productId) => invokeCommand('remove_install_record', { productId }),
    openDownloadsFolder: () => invokeCommand('open_downloads_folder'),
    openOpenSourceNotices: () => invokeCommand('open_open_source_notices'),
    onDownloadChanged: (callback) => window.__TAURI__?.event?.listen('downloads:changed', (event) => callback(event.payload)),
    onDownloadInterceptError: (callback) => window.__TAURI__?.event?.listen('downloads:intercept-error', (event) => callback(event.payload))
  };
})();

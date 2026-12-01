use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::ZipArchive;
use std::{collections::HashSet, fs::{self, OpenOptions}, io::Write, path::{Path, PathBuf}, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use tauri::webview::DownloadEvent;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallRecord { id: String, product_id: String, name: String, version: String, platform: String, package_path: String, install_location: String, uninstaller_path: Option<String>, installed_at: String }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadRecord { id: String, product_id: String, name: String, version: String, platform: String, architecture: Option<String>, filename: String, state: String, bytes: u64, total_bytes: Option<u64>, error: Option<String>, file_path: Option<String> }
#[derive(Default)] struct AppState { installs: Mutex<Vec<InstallRecord>>, downloads: Mutex<Vec<DownloadRecord>>, canceled: Mutex<HashSet<String>> }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig { mode: String, site_url: String, database_url: Option<String>, config_version: Option<String>, version: Option<String>, code: Option<u64>, refresh_seconds: Option<u64>, edition: Option<String> }
impl Default for AppConfig { fn default() -> Self { Self { mode: "database".into(), site_url: "https://pctutu.github.io/apptoolhouse/".into(), database_url: Some("https://pctutu.github.io/apptoolhouse/data/catalog.json".into()), config_version: Some("open-source-1.0.0-1".into()), version: Some("1.0.0".into()), code: Some(1), refresh_seconds: Some(3600), edition: Some("open-source".into()) } } }

fn log_path(app: &AppHandle) -> PathBuf { app.path().app_data_dir().unwrap().join("installed-apps.json") }
fn download_log_path(app: &AppHandle) -> PathBuf { app.path().app_data_dir().unwrap().join("download-history.json") }
fn load_installs(app: &AppHandle) -> Vec<InstallRecord> { fs::read_to_string(log_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
fn save_installs(app: &AppHandle, records: &[InstallRecord]) -> Result<(), String> { let path = log_path(app); fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?; fs::write(path, serde_json::to_vec_pretty(records).map_err(|e| e.to_string())?).map_err(|e| e.to_string()) }
fn load_downloads(app: &AppHandle) -> Vec<DownloadRecord> { fs::read_to_string(download_log_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
fn save_downloads(app: &AppHandle, records: &[DownloadRecord]) -> Result<(), String> { let path = download_log_path(app); fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?; let tmp = path.with_extension("json.tmp"); fs::write(&tmp, serde_json::to_vec_pretty(records).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?; match fs::rename(&tmp, &path) { Ok(()) => Ok(()), Err(first) if path.exists() => { fs::remove_file(&path).map_err(|e| format!("Cannot replace download history: {e}"))?; fs::rename(tmp, path).map_err(|e| format!("Cannot save download history: {e}; original error: {first}")) }, Err(error) => Err(error.to_string()) } }
fn download_dir(app: &AppHandle) -> Result<PathBuf, String> { let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("downloads"); fs::create_dir_all(&path).map_err(|e| e.to_string())?; Ok(path) }
fn catalog_path(app: &AppHandle) -> Result<PathBuf, String> { Ok(app.path().resource_dir().map_err(|e| e.to_string())?.join("catalog.json")) }
fn config_path(app: &AppHandle) -> Result<PathBuf, String> { Ok(app.path().resource_dir().map_err(|e| e.to_string())?.join("app-config.json")) }
fn cached_catalog_path(app: &AppHandle) -> Result<PathBuf, String> { Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("catalog.json")) }
fn load_config(app: &AppHandle) -> AppConfig { config_path(app).ok().and_then(|p| fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
fn load_catalog(app: &AppHandle) -> Result<serde_json::Value, String> { let c = load_config(app); let primary = if c.mode == "database" { cached_catalog_path(app)? } else { catalog_path(app)? }; let bytes = match fs::read(&primary) { Ok(bytes) => bytes, Err(_) => fs::read(catalog_path(app)?).map_err(|e| e.to_string())? }; serde_json::from_slice(&bytes).map_err(|e| e.to_string()) }
fn safe_filename(name: &str, version: &str, format: &str) -> String { let clean = |v: &str| v.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_".contains(c) { c } else { '-' }).collect::<String>(); format!("{}-{}.{}", clean(name).trim_matches('-'), clean(version), clean(format)) }
fn trusted_redirect_host(url: &reqwest::Url, hosts: &[String]) -> bool { let Some(host) = url.host_str() else { return false }; hosts.iter().any(|allowed| allowed == host) || (hosts.iter().any(|allowed| allowed == "github.com") && matches!(host, "objects.githubusercontent.com" | "release-assets.githubusercontent.com" | "github-releases.githubusercontent.com")) }
fn emit_downloads(app: &AppHandle, state: &AppState) { let _ = app.emit("downloads:changed", state.downloads.lock().unwrap().clone()); }
fn update_download(app: &AppHandle, state: &AppState, record: &DownloadRecord) { let (snapshot, persist) = { let mut downloads = state.downloads.lock().unwrap(); let mut persist = true; if let Some(slot) = downloads.iter_mut().find(|x| x.id == record.id) { persist = slot.state != record.state || record.bytes.saturating_sub(slot.bytes) >= 512 * 1024; *slot = record.clone(); } (downloads.clone(), persist) }; if persist { let _ = save_downloads(app, &snapshot); } emit_downloads(app, state); }
fn package_architecture(filename: &str) -> Option<&'static str> {
  let name = filename.to_ascii_lowercase();
  if ["arm64", "aarch64", "arm-v8", "armv8"].iter().any(|part| name.contains(part)) { Some("arm64") }
  else if ["armeabi-v7a", "armv7", "arm32"].iter().any(|part| name.contains(part)) { Some("armeabi-v7a") }
  else if ["x64", "x86_64", "amd64", "intel", "win64", "64-bit"].iter().any(|part| name.contains(part)) { Some("x64") }
  else { None }
}
fn package_matches_architecture(item: &serde_json::Value, architecture: &str) -> bool {
  if item.get("format").and_then(|v| v.as_str()) == Some("exe") { return true; }
  let declared = item.get("architecture").and_then(|v| v.as_str()).or_else(|| item.get("filename").and_then(|v| v.as_str()).and_then(package_architecture));
  declared.map(|value| value == architecture).unwrap_or(false)
}
fn select_package<'a>(product: &'a serde_json::Value, platform: &str, architecture: &str) -> Result<&'a serde_json::Value, String> {
  if platform != "windows" { return product.pointer(&format!("/release/packages/{platform}")).ok_or("No package is listed for this platform.".into()); }
  if let Some(items) = product.pointer("/release/packageVariants/windows").and_then(|v| v.as_array()) {
    return items.iter().find(|item| item.get("architecture").and_then(|v| v.as_str()).or_else(|| item.get("filename").and_then(|v| v.as_str()).and_then(package_architecture)) == Some(architecture)).or_else(|| items.iter().find(|item| package_matches_architecture(item, architecture))).ok_or("No package is published for this device architecture.".into());
  }
  product.pointer("/release/packages/windows").filter(|item| package_matches_architecture(item, architecture)).ok_or("No package is published for this device architecture.".into())
}
fn package_for(catalog: &serde_json::Value, product_id: &str, platform: &str, architecture: &str) -> Result<(reqwest::Url, String, Vec<String>, u64), String> {
  let product = catalog.as_array().and_then(|a| a.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(product_id))).ok_or("This app is not in the catalog.")?;
  if product.pointer("/listingReview/status").and_then(|v| v.as_str()) != Some("approved") { return Err("This listing has not passed human eligibility review.".into()); }
  if product.get("membership").and_then(|v| v.as_str()) == Some("included") { return Err("Member-only packages are not available in the desktop installer.".into()); }
  if platform == "android" && product.pointer("/release/packages/android/format").and_then(|v| v.as_str()) != Some("apk") { return Err("Android downloads must be APK packages.".into()); }
  let artifact = select_package(product, platform, architecture)?;
  let url = artifact.get("url").and_then(|v| v.as_str()).ok_or("The package URL is not configured.")?;
  let parsed = reqwest::Url::parse(url).map_err(|_| "The package source is not trusted.")?;
  let hosts = artifact.get("allowedHosts").and_then(|v| v.as_array()).ok_or("The package host allowlist is not configured.")?.iter().filter_map(|h| h.as_str().map(str::to_ascii_lowercase)).collect::<Vec<_>>();
  if parsed.scheme() != "https" || parsed.port_or_known_default() != Some(443) || !hosts.iter().any(|h| Some(h.as_str()) == parsed.host_str()) { return Err("The package source is not trusted.".into()); }
  let expected = artifact.get("sha256").and_then(|v| v.as_str()).filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("A valid SHA-256 checksum is required before downloading this package.")?.to_string();
  let size = artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0);
  Ok((parsed, expected, hosts, size))
}
fn spawn_download(app: AppHandle, id: String, parsed: reqwest::Url, expected: String, hosts: Vec<String>, size: u64) {
  tauri::async_runtime::spawn(async move {
    let state = app.state::<AppState>();
    if let Err(error) = download_package(app.clone(), &state, id.clone(), parsed, expected, hosts, size).await {
      let mut downloads = state.downloads.lock().unwrap();
      if let Some(record) = downloads.iter_mut().find(|r| r.id == id) { if record.state != "canceled" { record.state = "failed".into(); record.error = Some(error); } }
      let snapshot = downloads.clone(); drop(downloads); let _ = save_downloads(&app, &snapshot); emit_downloads(&app, &state);
    }
  });
}

#[tauri::command] fn get_platform() -> String { if cfg!(target_os = "macos") { "macos".into() } else { "windows".into() } }
#[tauri::command] fn get_architecture() -> String { if cfg!(target_arch = "aarch64") { "arm64".into() } else { "x64".into() } }
fn embedded_site_url(is_windows: bool) -> &'static str { if is_windows { "http://tauri.localhost/site/" } else { "tauri://localhost/site/" } }
fn configured_site_url(config: &AppConfig, is_windows: bool) -> String {
  if config.mode == "database" { format!("{}/", config.site_url.trim_end_matches('/')) }
  else { embedded_site_url(is_windows).into() }
}
#[tauri::command] fn get_site_url(app: AppHandle) -> String { configured_site_url(&load_config(&app), cfg!(target_os = "windows")) }
#[tauri::command] fn get_app_config(app: AppHandle) -> AppConfig { load_config(&app) }
#[tauri::command] async fn refresh_catalog(app: AppHandle) -> Result<String, String> { let c = load_config(&app); if c.mode != "database" { return Ok("html-mode".into()); } let url = c.database_url.ok_or("Database URL is not configured.")?; let parsed = reqwest::Url::parse(&url).map_err(|_| "Database URL is invalid.")?; if parsed.scheme() != "https" { return Err("Database URL must use HTTPS.".into()); } let bytes = reqwest::Client::new().get(parsed).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?; let _: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "Catalog endpoint did not return JSON.")?; let path = cached_catalog_path(&app)?; fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?; let tmp = path.with_extension("json.tmp"); fs::write(&tmp, &bytes).map_err(|e| e.to_string())?; fs::rename(tmp, path).map_err(|e| e.to_string())?; Ok("updated".into()) }
#[tauri::command] fn list_installs(app: AppHandle, state: State<'_, AppState>) -> Vec<InstallRecord> { let mut x = state.installs.lock().unwrap(); if x.is_empty() { *x = load_installs(&app); } x.clone() }
#[tauri::command] fn list_downloads(app: AppHandle, state: State<'_, AppState>) -> Vec<DownloadRecord> { let mut downloads = state.downloads.lock().unwrap(); if downloads.is_empty() { *downloads = load_downloads(&app); } downloads.clone() }

#[tauri::command]
fn remove_download(app: AppHandle, id: String, delete_file: bool, state: State<'_, AppState>) -> Result<bool, String> {
  let record = state.downloads.lock().unwrap().iter().find(|r| r.id == id).cloned().ok_or("Download not found.")?;
  if ["queued", "downloading", "verifying"].contains(&record.state.as_str()) { return Err("Stop the download before removing it.".into()); }
  if delete_file {
    let dir = download_dir(&app)?;
    let destination = dir.join(&record.filename);
    let part = destination.with_extension(format!("{}.part", destination.extension().and_then(|x| x.to_str()).unwrap_or("bin")));
    if let Some(path) = record.file_path.as_ref() { if !Path::new(path).starts_with(&dir) { return Err("Invalid package path.".into()); } }
    let actual = record.file_path.as_ref().map(PathBuf::from).filter(|path| path.starts_with(&dir));
    for path in actual.into_iter().chain([destination, part]) { match fs::remove_file(path) { Ok(()) => {}, Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}, Err(error) => return Err(error.to_string()) } }
  }
  let mut downloads = state.downloads.lock().unwrap(); downloads.retain(|x| x.id != id); let snapshot = downloads.clone(); drop(downloads); save_downloads(&app, &snapshot)?; emit_downloads(&app, &state); Ok(true)
}

#[tauri::command]
fn resume_download(app: AppHandle, id: String, state: State<'_, AppState>) -> Result<bool, String> {
  let record = state.downloads.lock().unwrap().iter().find(|r| r.id == id).cloned().ok_or("Download not found.")?;
  if !["failed", "canceled"].contains(&record.state.as_str()) { return Err("Only a stopped or failed download can continue.".into()); }
  let architecture = record.architecture.as_deref().unwrap_or(if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" });
  let (url, expected, hosts, size) = package_for(&load_catalog(&app)?, &record.product_id, &record.platform, architecture)?;
  { let mut downloads = state.downloads.lock().unwrap(); let item = downloads.iter_mut().find(|x| x.id == id).unwrap(); item.state = "queued".into(); item.error = None; item.file_path = None; let snapshot = downloads.clone(); save_downloads(&app, &snapshot)?; }
  emit_downloads(&app, &state); spawn_download(app, id, url, expected, hosts, size); Ok(true)
}

#[tauri::command]
fn cancel_download(app: AppHandle, id: String, state: State<'_, AppState>) -> Result<bool, String> {
  let mut downloads = state.downloads.lock().unwrap();
  let record = downloads.iter_mut().find(|x| x.id == id).ok_or("Download not found.")?;
  if !["queued", "downloading", "verifying"].contains(&record.state.as_str()) { return Ok(false); }
  state.canceled.lock().unwrap().insert(id);
  record.state = "stopping".into();
  record.error = Some("Waiting for the active transfer to stop.".into());
  let snapshot = downloads.clone();
  drop(downloads);
  save_downloads(&app, &snapshot)?;
  emit_downloads(&app, &state);
  Ok(true)
}

#[tauri::command]
async fn request_download(app: AppHandle, product_id: String, platform: String, _architecture: Option<String>, state: State<'_, AppState>) -> Result<String, String> {
  if !["windows", "macos", "android"].contains(&platform.as_str()) { return Err("Unsupported platform.".into()); }
  let catalog = load_catalog(&app)?;
  let product = catalog.as_array().and_then(|a| a.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(product_id.as_str()))).ok_or("This app is not in the catalog.")?;
  if product.pointer("/listingReview/status").and_then(|v| v.as_str()) != Some("approved") { return Err("This listing has not passed human eligibility review.".into()); }
  if product.get("membership").and_then(|v| v.as_str()) == Some("included") { return Err("Member-only packages are not available in the desktop installer.".into()); }
  if platform == "android" && product.pointer("/release/packages/android/format").and_then(|v| v.as_str()) != Some("apk") { return Err("Android downloads must be APK packages.".into()); }
  let native_architecture = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
  let artifact = select_package(product, &platform, if platform == "android" { "" } else { native_architecture })?;
  let url = artifact.get("url").and_then(|v| v.as_str()).ok_or("The package URL is not configured.")?;
  let parsed = reqwest::Url::parse(url).map_err(|_| "The package source is not trusted.")?;
  let hosts = artifact.get("allowedHosts").and_then(|v| v.as_array()).ok_or("The package host allowlist is not configured.")?.iter().filter_map(|h| h.as_str().map(str::to_ascii_lowercase)).collect::<Vec<_>>();
  if parsed.scheme() != "https" || parsed.port_or_known_default() != Some(443) || !hosts.iter().any(|h| Some(h.as_str()) == parsed.host_str()) { return Err("The package source is not trusted.".into()); }
  let expected = artifact.get("sha256").and_then(|v| v.as_str()).filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("A valid SHA-256 checksum is required before downloading this package.")?.to_string();
  let existing = { let downloads = state.downloads.lock().unwrap(); downloads.iter().find(|d| d.product_id == product_id && d.platform == platform && ["queued", "downloading", "verifying", "ready", "failed", "canceled", "stopping"].contains(&d.state.as_str())).cloned() };
  if let Some(existing) = existing {
    if ["failed", "canceled"].contains(&existing.state.as_str()) {
      { let mut downloads = state.downloads.lock().unwrap(); let item = downloads.iter_mut().find(|d| d.id == existing.id).ok_or("Download record disappeared.")?; item.state = "queued".into(); item.error = None; item.file_path = None; save_downloads(&app, &downloads)?; }
      emit_downloads(&app, &state);
      spawn_download(app, existing.id.clone(), parsed, expected, hosts, artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0));
      return Ok(existing.id);
    }
    return Err("This package is already in your download list.".into());
  }
  let id = Uuid::new_v4().to_string(); let name = product.get("name").and_then(|v| v.as_str()).unwrap_or("package").to_string(); let version = product.pointer("/release/version").and_then(|v| v.as_str()).unwrap_or("version").to_string(); let format = artifact.get("format").and_then(|v| v.as_str()).unwrap_or("bin");
  let destination = download_dir(&app)?.join(safe_filename(&name, &version, format));
  let record = DownloadRecord { id: id.clone(), product_id, name, version, platform, architecture: Some(native_architecture.into()), filename: destination.file_name().unwrap().to_string_lossy().into_owned(), state: "queued".into(), bytes: 0, total_bytes: Some(artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0)), error: None, file_path: None };
  { let mut downloads = state.downloads.lock().unwrap(); if downloads.iter().any(|d| d.product_id == record.product_id && d.platform == record.platform && ["queued", "downloading", "verifying", "ready", "stopping"].contains(&d.state.as_str())) { return Err("This package is already in your download list.".into()); } downloads.push(record.clone()); save_downloads(&app, &downloads)?; }
  emit_downloads(&app, &state);
  spawn_download(app, id.clone(), parsed, expected, hosts, artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0));
  Ok(id)
}

fn match_catalog_download(catalog: &serde_json::Value, parsed: &reqwest::Url) -> Option<(String, String, serde_json::Value, serde_json::Value)> {
  let mut matched: Option<(String, String, serde_json::Value, serde_json::Value)> = None;
  for product in catalog.as_array().into_iter().flatten() {
    for platform in ["windows", "macos", "android"] {
      if let Some(artifact) = product.pointer(&format!("/release/packages/{platform}")) {
        if artifact.get("url").and_then(|v| v.as_str()).and_then(|url| reqwest::Url::parse(url).ok()).as_ref() == Some(parsed) {
          matched = Some((product.get("id").and_then(|v| v.as_str()).unwrap_or_default().into(), platform.into(), product.clone(), artifact.clone()));
          break;
        }
      }
      if let Some(variants) = product.pointer(&format!("/release/packageVariants/{platform}")).and_then(|v| v.as_array()) {
        if let Some(artifact) = variants.iter().find(|item| item.get("url").and_then(|v| v.as_str()).and_then(|url| reqwest::Url::parse(url).ok()).as_ref() == Some(parsed)) {
          matched = Some((product.get("id").and_then(|v| v.as_str()).unwrap_or_default().into(), platform.into(), product.clone(), artifact.clone()));
          break;
        }
      }
    }
    if matched.is_some() { break; }
  }
  matched
}

fn request_download_url_sync(app: &AppHandle, raw_url: &str) -> Result<String, String> {
  let parsed = reqwest::Url::parse(raw_url).map_err(|_| "The download URL is invalid.".to_string())?;
  let extension = parsed.path().rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
  if !["exe", "dmg", "zip", "apk"].contains(&extension.as_str()) { return Err("This file type is not handled by the installer.".into()); }
  let catalog = load_catalog(app)?;
  let (product_id, platform, product, artifact) = match_catalog_download(&catalog, &parsed).ok_or("This download URL is not an approved catalog package.")?;
  if product.pointer("/listingReview/status").and_then(|v| v.as_str()) != Some("approved") { return Err("This listing has not passed human eligibility review.".into()); }
  if product.get("membership").and_then(|v| v.as_str()) == Some("included") { return Err("Member-only packages are not available in the desktop installer.".into()); }
  if artifact.get("format").and_then(|v| v.as_str()) != Some(extension.as_str()) { return Err("The package URL extension does not match the catalog format.".into()); }
  let hosts = artifact.get("allowedHosts").and_then(|v| v.as_array()).ok_or("The package host allowlist is not configured.")?.iter().filter_map(|h| h.as_str().map(str::to_ascii_lowercase)).collect::<Vec<_>>();
  if parsed.scheme() != "https" || parsed.port_or_known_default() != Some(443) || !hosts.iter().any(|h| Some(h.as_str()) == parsed.host_str()) { return Err("The package source is not trusted.".into()); }
  let expected = artifact.get("sha256").and_then(|v| v.as_str()).filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("A valid SHA-256 checksum is required before downloading this package.")?.to_string();
  let name = product.get("name").and_then(|v| v.as_str()).unwrap_or("package").to_string();
  let version = product.pointer("/release/version").and_then(|v| v.as_str()).unwrap_or("version").to_string();
  let format = artifact.get("format").and_then(|v| v.as_str()).unwrap_or("bin");
  let id = Uuid::new_v4().to_string();
  let architecture = artifact.get("architecture").and_then(|v| v.as_str()).or_else(|| artifact.get("filename").and_then(|v| v.as_str()).and_then(package_architecture)).map(str::to_string);
  let destination = download_dir(app)?.join(safe_filename(&name, &version, format));
  let record = DownloadRecord { id: id.clone(), product_id, name, version, platform, architecture, filename: destination.file_name().unwrap().to_string_lossy().into_owned(), state: "queued".into(), bytes: 0, total_bytes: Some(artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0)), error: None, file_path: None };
  let state = app.state::<AppState>();
  { let mut downloads = state.downloads.lock().unwrap(); if downloads.iter().any(|d| d.product_id == record.product_id && d.platform == record.platform && ["queued", "downloading", "verifying", "ready", "stopping"].contains(&d.state.as_str())) { return Err("This package is already in your download list.".into()); } downloads.push(record.clone()); save_downloads(app, &downloads)?; }
  emit_downloads(app, &state);
  spawn_download(app.clone(), id.clone(), parsed, expected, hosts, artifact.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0));
  Ok(id)
}

#[tauri::command]
fn request_download_url(app: AppHandle, url: String, platform: String, architecture: Option<String>) -> Result<String, String> {
  let _ = (platform, architecture);
  request_download_url_sync(&app, &url)
}

async fn download_package(app: AppHandle, state: &AppState, id: String, url: reqwest::Url, expected: String, allowed_hosts: Vec<String>, expected_size: u64) -> Result<(), String> {
  let destination = {
    let downloads = state.downloads.lock().unwrap();
    let record = downloads.iter().find(|r| r.id == id).ok_or("Download record disappeared.")?;
    download_dir(&app)?.join(&record.filename)
  };
  let part = destination.with_extension(format!("{}.part", destination.extension().and_then(|x| x.to_str()).unwrap_or("bin")));
  let existing = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
  let policy_hosts = allowed_hosts.clone();
  let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(900)).redirect(reqwest::redirect::Policy::custom(move |attempt| {
    if attempt.previous().len() >= 8 { return attempt.error("too many redirects"); }
    let next = attempt.url();
    if next.scheme() != "https" || next.port_or_known_default() != Some(443) || !trusted_redirect_host(next, &policy_hosts) { return attempt.error("redirect destination is not trusted"); }
    attempt.follow()
  })).build().map_err(|e| e.to_string())?;
  let mut request = client.get(url);
  if existing > 0 { request = request.header(reqwest::header::RANGE, format!("bytes={existing}-")); }
  let mut response_request = Box::pin(request.send());
  let response = loop {
    tokio::select! {
      response = &mut response_request => break response.map_err(|e| e.to_string())?,
      _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
        if state.canceled.lock().unwrap().remove(&id) {
          let mut downloads = state.downloads.lock().unwrap();
          if let Some(record) = downloads.iter_mut().find(|r| r.id == id) {
            record.state = "canceled".into();
            record.error = Some("Canceled by the user. Partial data is kept for retry.".into());
            let snapshot = downloads.clone();
            drop(downloads);
            let _ = save_downloads(&app, &snapshot);
            emit_downloads(&app, state);
          }
          return Ok(());
        }
      }
    }
  };
  if !response.status().is_success() { return Err(format!("Package server returned HTTP {}.", response.status())); }
  let resumed = existing > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
  let start = if resumed { existing } else { 0 };
  if resumed {
    let range = response.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !range.starts_with(&format!("bytes {existing}-")) { return Err("Package server returned an invalid resume range.".into()); }
  }
  let total = response.content_length().map(|len| len.saturating_add(start)).filter(|n| *n > 0).or((expected_size > 0).then_some(expected_size));
  let mut record = {
    let mut downloads = state.downloads.lock().unwrap();
    let record = downloads.iter_mut().find(|r| r.id == id).ok_or("Download record disappeared.")?;
    record.state = "downloading".into(); record.error = None; record.bytes = start; record.total_bytes = total;
    record.clone()
  };
  update_download(&app, state, &record);
  let mut file = if resumed { OpenOptions::new().create(true).append(true).open(&part) } else { OpenOptions::new().create(true).write(true).truncate(true).open(&part) }.map_err(|e| e.to_string())?;
  let mut hasher = Sha256::new();
  if resumed { hasher.update(fs::read(&part).map_err(|e| e.to_string())?); }
  let mut stream = response.bytes_stream();
  loop {
    let next = tokio::select! {
      chunk = stream.next() => chunk,
      _ = tokio::time::sleep(std::time::Duration::from_millis(150)) => {
        if state.canceled.lock().unwrap().remove(&id) {
          record.state = "canceled".into(); record.error = Some("Canceled by the user. Partial data is kept for retry.".into()); update_download(&app, state, &record); return Ok(());
        }
        continue;
      }
    };
    let Some(chunk) = next else { break };
    let chunk = chunk.map_err(|e| e.to_string())?;
    file.write_all(&chunk).map_err(|e| e.to_string())?; hasher.update(&chunk); record.bytes += chunk.len() as u64; update_download(&app, state, &record);
  }
  if state.canceled.lock().unwrap().remove(&id) { record.state = "canceled".into(); record.error = Some("Canceled by the user. Partial data is kept for retry.".into()); update_download(&app, state, &record); return Ok(()); }
  file.flush().map_err(|e| e.to_string())?;
  record.state = "verifying".into(); update_download(&app, state, &record);
  if state.canceled.lock().unwrap().remove(&id) { record.state = "canceled".into(); record.error = Some("Canceled by the user. Partial data is kept for retry.".into()); update_download(&app, state, &record); return Ok(()); }
  if !format!("{:x}", hasher.finalize()).eq_ignore_ascii_case(&expected) { let _ = fs::remove_file(&part); return Err("SHA-256 verification failed; the partial file was discarded.".into()); }
  if state.canceled.lock().unwrap().remove(&id) { record.state = "canceled".into(); record.error = Some("Canceled by the user. Partial data is kept for retry.".into()); update_download(&app, state, &record); return Ok(()); }
  fs::rename(&part, &destination).map_err(|e| format!("Cannot finalize download {:?} -> {:?}: {e}", part, destination))?;
  record.bytes = fs::metadata(&destination).map_err(|e| e.to_string())?.len(); record.total_bytes = Some(record.bytes); record.state = "ready".into(); record.error = None; record.file_path = Some(destination.to_string_lossy().into_owned()); update_download(&app, state, &record);
  Ok(())
}

#[tauri::command] fn remove_install_record(app: AppHandle, product_id: String, state: State<'_, AppState>) -> Result<bool, String> { let mut x = state.installs.lock().unwrap(); let old = x.len(); x.retain(|r| r.product_id != product_id); if old != x.len() { save_installs(&app, &x)?; } Ok(old != x.len()) }
#[tauri::command] fn open_package(path: String) -> Result<(), String> { open::that(path).map_err(|e| e.to_string()) }
fn open_verified_windows_package(_app: &AppHandle, record: &DownloadRecord, path: &Path) -> Result<(), String> {
  if path.extension().and_then(|v| v.to_str()).map(|v| v.eq_ignore_ascii_case("zip")) != Some(true) { return open::that(path).map_err(|e| e.to_string()); }
  let stage = std::env::temp_dir().join("AppToolhouse").join("install-staging").join(&record.id);
  if stage.exists() { fs::remove_dir_all(&stage).map_err(|e| e.to_string())?; }
  fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
  let setup = match extract_windows_setup(path, &stage) {
    Ok(setup) => setup,
    Err(error) => { let _ = fs::remove_dir_all(&stage); return Err(error); }
  };
  open::that(setup).map_err(|e| e.to_string())
}

fn extract_windows_setup(path: &Path, stage: &Path) -> Result<PathBuf, String> {
  let file = fs::File::open(path).map_err(|e| e.to_string())?;
  let mut archive = ZipArchive::new(file).map_err(|e| format!("Cannot open ZIP package: {e}"))?;
  if archive.len() > 10_000 { return Err("ZIP package contains too many files.".into()); }
  let mut setup_path = None;
  let mut expanded_bytes = 0u64;
  for index in 0..archive.len() {
    let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
    expanded_bytes = expanded_bytes.checked_add(entry.size()).ok_or("ZIP package is too large.")?;
    if expanded_bytes > 2_000_000_000 { return Err("ZIP package expands beyond the 2 GB safety limit.".into()); }
    let Some(enclosed) = entry.enclosed_name().map(|p| p.to_owned()) else { continue };
    let destination = stage.join(&enclosed);
    if entry.is_dir() { fs::create_dir_all(&destination).map_err(|e| e.to_string())?; continue; }
    if let Some(parent) = destination.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let mut output = fs::File::create(&destination).map_err(|e| e.to_string())?;
    std::io::copy(&mut entry, &mut output).map_err(|e| e.to_string())?;
    if enclosed.file_name().and_then(|v| v.to_str()).is_some_and(|v| v.eq_ignore_ascii_case("setup.exe")) { setup_path = Some(destination); }
  }
  setup_path.ok_or_else(|| "This ZIP package does not contain setup.exe.".into())
}
#[tauri::command] fn reveal_download(id: String, app: AppHandle, state: State<'_, AppState>) -> Result<(), String> { let x = state.downloads.lock().unwrap().iter().find(|r| r.id == id).cloned().ok_or("Download not found.")?; let p = x.file_path.ok_or("Verified package is not available.")?; if !Path::new(&p).starts_with(download_dir(&app)?) { return Err("Invalid package path.".into()); } open::that(p).map_err(|e| e.to_string()) }
#[tauri::command] fn open_downloads_folder(app: AppHandle) -> Result<(), String> { let p = app.path().app_data_dir().map_err(|e| e.to_string())?.join("downloads"); fs::create_dir_all(&p).map_err(|e| e.to_string())?; open::that(p).map_err(|e| e.to_string()) }
#[tauri::command] fn open_open_source_notices(app: AppHandle) -> Result<(), String> { let p = app.path().resource_dir().map_err(|e| e.to_string())?.join("resources").join("open-source-notices.html"); if !p.is_file() { return Err("Open source notices are not included in this edition.".into()); } open::that(p).map_err(|e| e.to_string()) }
#[tauri::command] fn record_install(app: AppHandle, id: String, install_location: String, uninstaller_path: Option<String>, state: State<'_, AppState>) -> Result<InstallRecord, String> { if install_location.trim().is_empty() || !Path::new(install_location.trim()).exists() { return Err("The installation location was not found. Enter an existing app folder or executable.".into()); } let d = state.downloads.lock().unwrap().iter().find(|x| x.id == id && x.state == "ready").cloned().ok_or("Verified package is not available.")?; let package_path = d.file_path.clone().ok_or("Verified package is not available.")?; let uninstaller_path = uninstaller_path.filter(|p| !p.trim().is_empty()).map(|p| p.trim().to_string()); if uninstaller_path.as_ref().is_some_and(|p| !Path::new(p).is_file()) { return Err("The official uninstaller path does not exist.".into()); } let r = InstallRecord { id: Uuid::new_v4().to_string(), product_id: d.product_id.clone(), name: d.name, version: d.version, platform: d.platform, package_path, install_location: install_location.trim().into(), uninstaller_path, installed_at: chrono_like_now() }; let mut x = state.installs.lock().unwrap(); x.retain(|i| i.product_id != d.product_id); x.push(r.clone()); save_installs(&app, &x)?; Ok(r) }
#[tauri::command] fn open_uninstaller(product_id: String, state: State<'_, AppState>) -> Result<bool, String> { let x = state.installs.lock().unwrap(); let r = x.iter().find(|i| i.product_id == product_id).ok_or("Installation record not found.")?; let p = r.uninstaller_path.as_ref().ok_or("No uninstaller was recorded.")?; if !Path::new(p).is_file() { return Err("The recorded uninstaller does not exist.".into()); } open::that(p).map_err(|e| e.to_string())?; Ok(true) }
#[tauri::command] fn complete_uninstall(app: AppHandle, product_id: String, state: State<'_, AppState>) -> Result<bool, String> { let mut x = state.installs.lock().unwrap(); let record = x.iter().find(|i| i.product_id == product_id).ok_or("Installation record not found.")?; if Path::new(&record.install_location).exists() { return Err("The recorded installation path still exists. The uninstall was not recorded as complete.".into()); } x.retain(|i| i.product_id != product_id); save_installs(&app, &x)?; Ok(true) }
#[tauri::command] fn launch_install(id: String, app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> { let x = state.downloads.lock().unwrap().iter().find(|r| r.id == id && r.state == "ready").cloned().ok_or("The download must finish successfully before installation.")?; let p = x.file_path.clone().ok_or("Verified package is not available.")?; if !Path::new(&p).starts_with(download_dir(&app)?) { return Err("Invalid package path.".into()); } if x.platform == "windows" { open_verified_windows_package(&app, &x, Path::new(&p))?; } else { open_package(p)?; } Ok(true) }
fn chrono_like_now() -> String { use std::time::{SystemTime, UNIX_EPOCH}; format!("{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()) }
pub fn run() { tauri::Builder::default().manage(AppState::default()).setup(|app| { let state = app.state::<AppState>(); *state.installs.lock().unwrap() = load_installs(app.handle()); let mut downloads = load_downloads(app.handle()); for r in &mut downloads { if ["queued", "downloading", "verifying"].contains(&r.state.as_str()) { r.state = "failed".into(); r.error = Some("The app closed before the download finished. Continue to resume.".into()); } } save_downloads(app.handle(), &downloads).map_err(std::io::Error::other)?;
    *state.downloads.lock().unwrap() = downloads;
    let config = app.config().app.windows.first().cloned().ok_or_else(|| std::io::Error::other("Main window configuration is missing."))?;
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, &config)?.on_download(move |_webview, event| {
      match event {
        DownloadEvent::Requested { url, .. } => {
          let extension = url.path().rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
          if ["exe", "dmg", "zip", "apk"].contains(&extension.as_str()) {
            if let Err(error) = request_download_url_sync(&handle, url.as_str()) { let _ = handle.emit("downloads:intercept-error", error); }
            return false;
          }
          true
        }
        DownloadEvent::Finished { .. } => true,
        _ => true
      }
    }).build()?;
    Ok(()) }).invoke_handler(tauri::generate_handler![get_platform, get_architecture, get_site_url, get_app_config, refresh_catalog, list_downloads, cancel_download, resume_download, remove_download, request_download, request_download_url, list_installs, remove_install_record, open_package, open_downloads_folder, open_open_source_notices, record_install, open_uninstaller, complete_uninstall, launch_install, reveal_download]).run(tauri::generate_context!()).expect("error while running AppToolhouse"); }

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;
  #[test]
  fn embedded_site_uses_the_platform_default_origin() {
    assert_eq!(embedded_site_url(true), "http://tauri.localhost/site/");
    assert_eq!(embedded_site_url(false), "tauri://localhost/site/");
  }

  #[test]
  fn remote_site_url_returns_only_the_configured_base_path() {
    let mut config = AppConfig::default();
    config.mode = "database".into();
    config.site_url = "https://pctutu.github.io/apptoolhouse/".into();
    assert_eq!(configured_site_url(&config, true), "https://pctutu.github.io/apptoolhouse/");
  }

  #[test]
  fn github_release_cdn_redirects_are_trusted_without_wildcarding_hosts() {
    let hosts = vec!["github.com".to_string()];
    for host in ["objects.githubusercontent.com", "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"] {
      let url = reqwest::Url::parse(&format!("https://{host}/asset")).unwrap();
      assert!(trusted_redirect_host(&url, &hosts));
    }
    let untrusted = reqwest::Url::parse("https://attacker.example/asset").unwrap();
    assert!(!trusted_redirect_host(&untrusted, &hosts));
  }

  #[test]
  fn native_download_interception_matches_only_exact_catalog_package_urls() {
    let product = serde_json::json!({
      "id": "approved-app",
      "release": { "packages": { "windows": { "format": "exe", "url": "https://downloads.example.test/app.exe", "allowedHosts": ["downloads.example.test"], "sizeBytes": 1, "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } } }
    });
    let catalog = serde_json::json!([product]);
    assert!(match_catalog_download(&catalog, &reqwest::Url::parse("https://downloads.example.test/app.exe").unwrap()).is_some());
    assert!(match_catalog_download(&catalog, &reqwest::Url::parse("https://downloads.example.test/other.exe").unwrap()).is_none());
  }

  #[test]
  fn windows_zip_extracts_setup_exe_from_nested_folder() {
    let root = std::env::temp_dir().join(format!("apptoolhouse-zip-test-{}", Uuid::new_v4()));
    let archive_path = root.with_extension("zip");
    fs::create_dir_all(&root).unwrap();
    let file = fs::File::create(&archive_path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    writer.start_file("Vendor/Setup.exe", zip::write::SimpleFileOptions::default()).unwrap();
    writer.write_all(b"installer").unwrap();
    writer.finish().unwrap();

    let setup = extract_windows_setup(&archive_path, &root).unwrap();
    assert_eq!(setup.file_name().unwrap(), "Setup.exe");
    assert_eq!(fs::read(setup).unwrap(), b"installer");
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_file(&archive_path);
  }

  #[test]
  fn windows_zip_without_setup_exe_is_rejected() {
    let root = std::env::temp_dir().join(format!("apptoolhouse-zip-test-{}", Uuid::new_v4()));
    let archive_path = root.with_extension("zip");
    fs::create_dir_all(&root).unwrap();
    let file = fs::File::create(&archive_path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    writer.start_file("README.txt", zip::write::SimpleFileOptions::default()).unwrap();
    writer.write_all(b"not an installer").unwrap();
    writer.finish().unwrap();

    assert!(extract_windows_setup(&archive_path, &root).unwrap_err().contains("does not contain setup.exe"));
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_file(&archive_path);
  }

  #[test]
  fn windows_zip_rejects_path_traversal() {
    let root = std::env::temp_dir().join(format!("apptoolhouse-zip-test-{}", Uuid::new_v4()));
    let archive_path = root.with_extension("zip");
    fs::create_dir_all(&root).unwrap();
    let file = fs::File::create(&archive_path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    writer.start_file("../outside.exe", zip::write::SimpleFileOptions::default()).unwrap();
    writer.write_all(b"unsafe").unwrap();
    writer.finish().unwrap();

    assert!(extract_windows_setup(&archive_path, &root).unwrap_err().contains("does not contain setup.exe"));
    assert!(!root.parent().unwrap().join("outside.exe").exists());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_file(&archive_path);
  }
}


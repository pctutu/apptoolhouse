import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installer = path.join(root, 'installer');
const edition = process.env.APPTOOLHOUSE_EDITION || 'all';
if (!['all', 'open-source', 'pctutu', 'apptoolhouse'].includes(edition)) throw new Error(`Unknown AppToolhouse edition: ${edition}`);
const target = path.join(installer, 'src-tauri', 'dist');
await promisify(execFile)('node', [path.join(installer, 'scripts', 'generate-brand-assets.mjs')]);
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(path.join(installer, 'src', 'renderer', 'index.html'), path.join(target, 'index.html'));
await cp(path.join(installer, 'src', 'renderer', 'shell.js'), path.join(target, 'shell.js'));
await cp(path.join(installer, 'src', 'renderer', 'shell.css'), path.join(target, 'shell.css'));
await cp(path.join(installer, 'src', 'renderer', 'locales.js'), path.join(target, 'locales.js'));
await cp(path.join(installer, 'src', 'renderer', 'tauri-bridge.js'), path.join(target, 'tauri-bridge.js'));
const resourceRoot = path.join(installer, 'src-tauri', 'resources');
await rm(path.join(resourceRoot, 'site'), { recursive: true, force: true });
await mkdir(resourceRoot, { recursive: true });
const siteFrontend = path.join(target, 'site');
await rm(siteFrontend, { recursive: true, force: true });
const editionSite = path.join(root, 'website', 'releases', edition);
const siteSource = await import('node:fs/promises').then(({ access }) => access(editionSite).then(() => editionSite).catch(() => path.join(root, 'website', 'out')));
await cp(siteSource, siteFrontend, { recursive: true });
const noticesSource = path.join(siteSource, 'open-source-notices.html');
await cp(noticesSource, path.join(resourceRoot, 'open-source-notices.html'));

// Keep installer routes and assets under the embedded /site/ path. The public
// website remains rooted at / and is not rewritten.
async function rewriteAssetPaths(directory, prefix) {
  const { readdir, readFile, writeFile } = await import('node:fs/promises');
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { await rewriteAssetPaths(file, prefix); continue; }
    if (!/\.(html?|css)$/i.test(entry.name)) continue;
    let source = await readFile(file, 'utf8');
    if (/\.css$/i.test(entry.name)) {
      source = source.replace(/url\(\/(?!\/)/g, `url(${prefix}/`);
    } else {
      source = source.replace(/<script\b[^>]*>/gi, (tag) =>
        tag.replace(new RegExp(`(\\b(?:href|src|action|poster)=["'])\\/(?!\\/)`, 'g'), `$1${prefix}/`)
      ).replace(new RegExp(`(<(?:a|link|img|source|video|form)\\b[^>]*\\b(?:href|src|action|poster)=["'])\\/(?!\\/)`, 'gi'), `$1${prefix}/`);
    }
    await writeFile(file, source, 'utf8');
  }
}
await rewriteAssetPaths(siteFrontend, '/site');
if (edition === 'open-source' && !(await import('node:fs/promises').then(({ access }) => access(path.join(resourceRoot, 'open-source-notices.html')).then(() => true).catch(() => false)))) throw new Error('Open Source edition is missing open-source-notices.html. Build it with npm run build:site:open-source first.');
await writeFile(path.join(target, 'catalog.json'), JSON.stringify((await import(pathToFileURL(path.join(root, 'packages', 'catalog', 'dist', 'index.js')).href)).products), 'utf8');
const appConfig = JSON.parse(await import('node:fs/promises').then(({ readFile }) => readFile(path.join(installer, 'src-tauri', 'app-config.json'), 'utf8')));
appConfig.edition = edition;
appConfig.version = '1.0.0';
appConfig.code = 1;
appConfig.configVersion = `${edition}-1.0.0-1`;
await writeFile(path.join(target, 'app-config.json'), JSON.stringify(appConfig, null, 2), 'utf8');
// Tauri resources are sourced from src-tauri/, not the frontend staging dir.
// Keep the selected edition beside catalog.json so the runtime never falls
// back to the default all-editions configuration.
await writeFile(path.join(installer, 'src-tauri', 'app-config.json'), JSON.stringify(appConfig, null, 2), 'utf8');
await cp(path.join(target, 'catalog.json'), path.join(installer, 'src-tauri', 'catalog.json'));

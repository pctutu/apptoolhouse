import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(root, 'installer', 'dist');
await mkdir(path.join(dist, 'renderer'), { recursive: true });
await cp(path.join(root, 'installer', 'src', 'renderer'), path.join(dist, 'renderer'), { recursive: true });
await rm(path.join(dist, 'site'), { recursive: true, force: true });
await cp(path.join(root, 'website', 'out'), path.join(dist, 'site'), { recursive: true });
await mkdir(path.join(dist, 'catalog'), { recursive: true });
await cp(path.join(root, 'packages', 'catalog', 'dist'), path.join(dist, 'catalog'), { recursive: true });

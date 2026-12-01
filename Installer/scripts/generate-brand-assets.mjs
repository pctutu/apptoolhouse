import sharp from 'sharp';
import pngToIco from 'png-to-ico';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const icons = path.join(root, 'src-tauri', 'icons');
await mkdir(icons, { recursive: true });

const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<rect width="1024" height="1024" rx="224" fill="#f15b43"/>
<path d="M512 190 230 806h116l55-126h222l55 126h116L512 190Zm0 190 70 194H442l70-194Z" fill="#fff"/>
</svg>`;
const iconSizes = [16, 32, 48, 64, 128, 256];
const iconBuffers = await Promise.all(iconSizes.map((size) => sharp(Buffer.from(markSvg)).resize(size, size).png().toBuffer()));
await writeFile(path.join(icons, 'app-mark.png'), iconBuffers.at(-1));
await writeFile(path.join(icons, 'icon.ico'), await pngToIco(iconBuffers));

const textStyle = `font-family="Segoe UI,Arial,sans-serif"`;
const sideSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
<rect width="164" height="314" fill="#f8fafc"/><rect width="164" height="7" fill="#f15b43"/>
<rect x="25" y="28" width="52" height="52" rx="13" fill="#f15b43"/><path d="m51 38-16 34h9l3-7h9l3 7h9L51 38Zm0 12 3 9h-6l3-9Z" fill="white"/>
<text x="25" y="111" fill="#1f2a3a" font-size="14" font-weight="700" ${textStyle}>AppToolhouse</text>
<text x="25" y="139" fill="#68778c" font-size="10" ${textStyle}>Discover useful</text><text x="25" y="155" fill="#68778c" font-size="10" ${textStyle}>software.</text>
<line x1="25" y1="274" x2="139" y2="274" stroke="#dbe3ec"/><circle cx="31" cy="292" r="4" fill="#54ad78"/><text x="42" y="296" fill="#68778c" font-size="9" ${textStyle}>Verified downloads</text>
</svg>`;
const headSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
<rect width="150" height="57" fill="#f8fafc"/><rect width="150" height="4" fill="#f15b43"/>
<rect x="13" y="13" width="30" height="30" rx="8" fill="#f15b43"/><path d="m28 18-9 20h5l2-4h5l2 4h5l-10-20Zm0 7 2 5h-4l2-5Z" fill="white"/>
<text x="52" y="33" fill="#1f2a3a" font-size="13" font-weight="700" ${textStyle}>AppToolhouse</text>
</svg>`;

async function writeBmp(file, svg, width, height) {
  const { data, info } = await sharp(Buffer.from(svg)).resize(width, height).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rowBytes = info.width * 3; const paddedRow = (rowBytes + 3) & ~3; const pixelBytes = paddedRow * info.height;
  const header = Buffer.alloc(54); header.write('BM', 0, 2, 'ascii'); header.writeUInt32LE(54 + pixelBytes, 2); header.writeUInt32LE(54, 10); header.writeUInt32LE(40, 14); header.writeInt32LE(info.width, 18); header.writeInt32LE(info.height, 22); header.writeUInt16LE(1, 26); header.writeUInt16LE(24, 28); header.writeUInt32LE(pixelBytes, 34);
  const pixels = Buffer.alloc(pixelBytes);
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) { const source = (y * info.width + x) * 3; const target = (info.height - 1 - y) * paddedRow + x * 3; pixels[target] = data[source + 2]; pixels[target + 1] = data[source + 1]; pixels[target + 2] = data[source]; }
  await writeFile(path.join(icons, file), Buffer.concat([header, pixels]));
}
await writeBmp('side.bmp', sideSvg, 164, 314);
await writeBmp('head.bmp', headSvg, 150, 57);


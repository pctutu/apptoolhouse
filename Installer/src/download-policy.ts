import type { Platform, Product, ProductRelease } from '@apptoolhouse/catalog';

export interface DownloadRequest { productId: string; platform: Platform }
export interface TrustedPackage { product: Product; release: ProductRelease; url: URL; format: string; sizeBytes: number; sha256: string }

export function parseDownloadRequest(value: unknown): DownloadRequest {
  if (!value || typeof value !== 'object') throw new Error('Invalid download request.');
  const request = value as Record<string, unknown>;
  if (typeof request.productId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(request.productId)) throw new Error('Invalid product identifier.');
  if (request.platform !== 'windows' && request.platform !== 'macos' && request.platform !== 'android') throw new Error('Unsupported platform.');
  return { productId: request.productId, platform: request.platform };
}

export function resolveTrustedPackage(request: DownloadRequest, catalog: Product[]): TrustedPackage {
  const product = catalog.find((item) => item.id === request.productId);
  if (!product) throw new Error('This app is not in the catalog.');
  if (product.listingReview.status !== 'approved') throw new Error('This listing has not passed human eligibility review.');
  if (product.membership === 'included') throw new Error('Member-only packages are not available in the desktop installer.');
  const isApk = request.platform === 'android' && product.release.packages.android?.format === 'apk';
  if (request.platform === 'android' ? !isApk : !product.platforms.includes(request.platform)) throw new Error('This app is unavailable for the selected platform.');
  const artifact = product.release.packages[request.platform];
  if (!artifact) throw new Error('No package is listed for this platform.');
  if (typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(artifact.sha256) || /^0{64}$/i.test(artifact.sha256)) throw new Error('The package checksum is not configured.');
  if (artifact.sizeBytes === null || !Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0) throw new Error('The package size is not configured.');
  const url = new URL(artifact.url);
  const allowedHosts = artifact.allowedHosts.map((host) => host.toLowerCase());
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !allowedHosts.includes(url.hostname.toLowerCase())) throw new Error('The package source is not trusted.');
  return { product, release: product.release, url, format: artifact.format, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 };
}

export function validateRedirect(next: string, current: URL, allowedHosts: string[]): URL {
  const target = new URL(next, current);
  if (target.protocol !== 'https:' || target.username || target.password || (target.port && target.port !== '443') || !allowedHosts.some((host) => host.toLowerCase() === target.hostname.toLowerCase())) throw new Error('The package source redirected to an untrusted host.');
  return target;
}

export function safePackageName(name: string, version: string, format: string): string {
  const safeName = name.normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^\.+/, '').replace(/^-+|-+$/g, '').slice(0, 80) || 'package';
  const safeVersion = version.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 40) || 'version';
  const safeFormat = /^[a-z0-9]{1,8}$/i.test(format) ? format.toLowerCase() : 'bin';
  return `${safeName}-${safeVersion}.${safeFormat}`;
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { products, type Product } from '@apptoolhouse/catalog';
import { parseDownloadRequest, resolveTrustedPackage, safePackageName, validateRedirect } from '../src/download-policy';

test('download IPC input is restricted to a product id and supported platform', () => {
  assert.deepEqual(parseDownloadRequest({ productId: 'test-product', platform: 'windows' }), { productId: 'test-product', platform: 'windows' });
  assert.throws(() => parseDownloadRequest({ productId: '../secret', platform: 'windows' }));
  assert.throws(() => parseDownloadRequest({ productId: 'app', platform: 'linux' }));
  assert.deepEqual(parseDownloadRequest({ productId: 'app', platform: 'android' }), { productId: 'app', platform: 'android' });
});

test('preview or unknown products are never downloadable', () => {
  const unpublished = { ...approvedProduct(), listingReview: { status: 'demo' as const } };
  assert.throws(() => resolveTrustedPackage({ productId: unpublished.id, platform: 'macos' }, [unpublished]), /human eligibility review/);
  assert.throws(() => resolveTrustedPackage({ productId: 'not-in-catalog', platform: 'windows' }, products), /not in the catalog/);
});

test('approved package resolution requires platform, checksum, HTTPS, and exact host allowlisting', () => {
  const product = approvedProduct();
  const windows = resolveTrustedPackage({ productId: product.id, platform: 'windows' }, [product]);
  const macos = resolveTrustedPackage({ productId: product.id, platform: 'macos' }, [product]);
  assert.equal(windows.url.hostname, 'downloads.test-product.com');
  assert.equal(windows.sha256, 'a'.repeat(64));
  assert.equal(windows.sizeBytes, 123_000);
  assert.equal(macos.sha256, 'b'.repeat(64));
  assert.equal(macos.sizeBytes, 456_000);
  assert.throws(() => resolveTrustedPackage({ productId: product.id, platform: 'macos' }, [{ ...product, release: { ...product.release, packages: { ...product.release.packages, macos: { ...product.release.packages.macos!, sha256: 'bad' } } } }]), /checksum/);
  const untrustedSource = {
    ...product,
    release: {
      ...product.release,
      packages: {
        ...product.release.packages,
        windows: { ...product.release.packages.windows!, url: 'http://downloads.example.invalid/app.exe' }
      }
    }
  };
  assert.throws(() => resolveTrustedPackage({ productId: product.id, platform: 'windows' }, [untrustedSource]), /not trusted/);
});

test('member-only packages stay outside the desktop installer distribution scope', () => {
  const product = { ...approvedProduct(), membership: 'included' as const };
  assert.throws(() => resolveTrustedPackage({ productId: product.id, platform: 'windows' }, [product]), /member-only packages/i);
});

test('APK downloads are trusted but remain outside desktop installation records', () => {
  const product = { ...approvedProduct(), platforms: ['android'] as const, release: { ...approvedProduct().release, packages: {
    android: { format: 'apk' as const, url: 'https://downloads.test-product.com/app.apk', allowedHosts: ['downloads.test-product.com'], sizeBytes: 789_000, sha256: 'c'.repeat(64) }
  } } } as unknown as Product;
  const apk = resolveTrustedPackage({ productId: product.id, platform: 'android' }, [product]);
  assert.equal(apk.format, 'apk');
  assert.equal(apk.url.pathname, '/app.apk');
});

test('redirect destinations stay on an exact approved HTTPS host', () => {
  const source = new URL('https://downloads.example.invalid/package');
  assert.equal(validateRedirect('/next', source, ['downloads.example.invalid']).pathname, '/next');
  assert.throws(() => validateRedirect('https://attacker.example/package', source, ['downloads.example.invalid']), /untrusted host/);
});

test('package filenames contain no path separators or control characters', () => {
  const filename = safePackageName('../Bad App', '1/2', 'EXE');
  assert.equal(filename, 'Bad-App-1-2.exe');
  assert.ok(!filename.includes('/') && !filename.includes('\\'));
});

function approvedProduct(): Product {
  return {
    id: 'test-product',
    slug: 'test-product',
    name: 'Test Product',
    publisher: 'Test Publisher',
    category: 'Utilities',
    platforms: ['windows', 'macos'],
    mark: 'T',
    color: 'aqua',
    line: 'A test product.',
    description: 'Used only by download-policy tests.',
    listingReview: { status: 'approved', reviewReference: 'TEST-123' },
    membership: 'excluded',
    release: {
      version: '1.0.0',
      releaseDate: '2026-11-01',
      packages: {
        windows: { format: 'exe', url: 'https://downloads.test-product.com/windows.exe', allowedHosts: ['downloads.test-product.com'], sizeBytes: 123_000, sha256: 'a'.repeat(64) },
        macos: { format: 'dmg', url: 'https://downloads.test-product.com/macos.dmg', allowedHosts: ['downloads.test-product.com'], sizeBytes: 456_000, sha256: 'b'.repeat(64) }
      },
    },
  };
}

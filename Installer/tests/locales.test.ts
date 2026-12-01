import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(path.resolve(__dirname, '../src/renderer/locales.js'), 'utf8');
const expectedLocales = ['en', 'zh', 'de', 'fr', 'ja', 'ko'];

function loadRuntime(systemLanguage = 'en-US', systemLanguages: string[] = [systemLanguage]) {
  const values = new Map<string, string>();
  const emitted: string[] = [];
  const document = {
    documentElement: { lang: '' },
    dispatchEvent: (event: { type: string }) => emitted.push(event.type)
  };
  const window = {} as Record<string, unknown>;
  const sandbox = {
    window,
    document,
    navigator: { language: systemLanguage, languages: systemLanguages },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value)
    },
    CustomEvent: class { type: string; constructor(type: string) { this.type = type; } }
  };
  vm.runInNewContext(source, sandbox);
  return {
    runtime: window.appToolhouseLocaleRuntime as { locale: string; set: (locale: string) => void; text: (key: string) => string },
    locales: window.appToolhouseLocales as Record<string, Record<string, string>>,
    values, document, emitted
  };
}

test('native strings cover each supported language and the same keys', () => {
  const { runtime, locales } = loadRuntime();
  assert.equal(runtime.locale, 'en');
  const englishKeys = Object.keys(locales.en).sort();
  for (const locale of expectedLocales) {
    assert.deepEqual(Object.keys(locales[locale]).sort(), englishKeys, `${locale} translation key set differs`);
    runtime.set(locale);
    assert.ok(runtime.text('settings').length > 0, `${locale} settings string missing`);
    assert.ok(runtime.text('verified').length > 0, `${locale} download status missing`);
    assert.ok(runtime.text('failed').length > 0, `${locale} download failure string missing`);
    assert.ok(runtime.text('technicalDetails').length > 0, `${locale} technical details label missing`);
    assert.ok(runtime.text('requestFailed').length > 0, `${locale} request failure string missing`);
    assert.ok(runtime.text('retry').length > 0, `${locale} retry label missing`);
  }
  runtime.set('zh');
  for (const key of ['language', 'browse', 'downloads', 'installed', 'settings', 'openFolder', 'noDownloads', 'install', 'markInstalled', 'removeFromList', 'deleteFile']) {
    assert.notEqual(runtime.text(key), locales.en[key], `zh translation is still English for ${key}`);
  }
});

test('first launch maps supported system languages and defaults others to English', () => {
  assert.equal(loadRuntime('de-DE').runtime.locale, 'de');
  assert.equal(loadRuntime('fr-CA').runtime.locale, 'fr');
  assert.equal(loadRuntime('ja-JP').runtime.locale, 'ja');
  assert.equal(loadRuntime('ko-KR').runtime.locale, 'ko');
  assert.equal(loadRuntime('zh-CN').runtime.locale, 'zh');
  assert.equal(loadRuntime('en-US', ['fr-FR', 'en-US']).runtime.locale, 'fr');
});

test('manual language choice persists and notifies the UI', () => {
  const { runtime, values, document, emitted } = loadRuntime('en-US');
  emitted.length = 0;
  runtime.set('ja');
  assert.equal(runtime.locale, 'ja');
  assert.equal(values.get('apptoolhouse.locale'), 'ja');
  assert.equal(document.documentElement.lang, 'ja');
  assert.deepEqual(emitted, ['apptoolhouse:locale-changed']);
});

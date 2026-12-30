import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {DICT as en} from '../i18n.js';
import ja from '../i18n-ja.js';
import de from '../i18n-de.js';

const tags = text => text.match(/<\/?[a-z][^>]*>/gi) ?? [];
const code = text => text.match(/<code>.*?<\/code>/g) ?? [];

for (const [lang, messages] of Object.entries({ja, de})) {
  test(`${lang} covers all English entries and preserves markup, links and code`, () => {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort());
    for (const [key, value] of Object.entries(messages)) {
      assert.ok(value.trim().length, key);
      assert.deepEqual(tags(value), tags(en[key]), key);
      assert.deepEqual(code(value), code(en[key]), key);
    }
  });
}

test('all public portals have a locale selector and translated page keys', async () => {
  for (const page of ['', 'tools/', 'benchmarks/', 'kb/']) {
    const html = await readFile(new URL('../' + page + 'index.html', import.meta.url), 'utf8');
    assert.match(html, /data-language-picker/);
    for (const lang of ['zh-CN', 'en', 'ja', 'de']) assert.ok(html.includes('hreflang="' + lang + '"'), page + lang);
    for (const [, key] of html.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)) {
      assert.ok(Object.hasOwn(en, key), page + key);
    }
  }
});

// Сборка сайта и витрины Требования без браузера (issue #68): fail-closed, детерминизм, приватность.
import assert from 'node:assert/strict';
import { hash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { build, fill, mngSteps, normalizeBasePath, ROOT } from '../scripts/build-site.mjs';
import { checkSite, links, target } from '../scripts/check-site.mjs';
import { checkPrivacy } from '../projects/mng-requirements/scripts/check-privacy.mjs';
import {
  versionAssets,
} from '../projects/mng-requirements/scripts/prepare-site.mjs';
import { listFiles, treeHash } from '../projects/mng-requirements/scripts/tree.mjs';

const SOURCE = path.join(ROOT, "projects/mng-requirements/site");
const tmp = mkdtempSync(path.join(os.tmpdir(), 'open-ai-site-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const copySource = (name) => {
  const dir = path.join(tmp, name);
  cpSync(SOURCE, dir, { recursive: true });
  return dir;
};

describe("Ресурсы", () => {
  test('версии ресурсов: только локальные файлы получают ?v=', () => {
    const html = versionAssets('<script src="app.js"></script><link rel="stylesheet" href="https://cdn.example/s.css" /><link rel="icon" href="favicon.svg" />', 'c0ffee1', 'x');
    assert.match(html, /src="app\.js\?v=c0ffee1"/);
    assert.match(html, /href="favicon\.svg\?v=c0ffee1"/);
    assert.match(html, /href="https:\/\/cdn\.example\/s\.css"/);
  });
});

describe('check-privacy (НФТ-4)', () => {
  const scan = (files) => {
    const dir = mkdtempSync(path.join(tmp, 'privacy-'));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return checkPrivacy(dir);
  };

  test('токены в публичных файлах', () => {
    const { errors } = scan({
      'a.js': `const t = "ghp_${'a'.repeat(36)}";`,
      'b.json': `{"t": "github_pat_${'B'.repeat(40)}"}`,
      'c.html': 'https://x-access-token:secret@github.com/',
    });
    assert.equal(errors.length, 3, errors.join('\n'));
  });

});

describe('шаблоны и адреса', () => {
  test('fill: неизвестное имя — ошибка сборки; asset получает ?v=хэш', () => {
    assert.throws(() => fill('{{nope}}', {}), /нет значения для \{\{nope\}\}/);
    assert.match(fill('{{asset:assets/hub.css}}', {}, { assetPrefix: '/x/' }), /^\/x\/assets\/hub\.css\?v=[0-9a-f]{10}$/);
  });

  test('normalizeBasePath', () => {
    assert.equal(normalizeBasePath(''), '/');
    assert.equal(normalizeBasePath('open-ai.ru'), '/open-ai.ru/');
    assert.equal(normalizeBasePath('/open-ai.ru/'), '/open-ai.ru/');
    assert.throws(() => normalizeBasePath('/a b/'), /Некорректный/);
    assert.throws(() => normalizeBasePath('/"><script>/'), /Некорректный/);
  });

  test('mngSteps: коды шагов из test-kit и a-in-kit; неожиданный код — ошибка', () => {
    assert.equal(mngSteps(SOURCE).length, 38);
    const dir = copySource('bad-steps');
    writeFileSync(path.join(dir, 'data/a-in-kit.json'), '{"steps":[{"id":"<img>"}]}');
    assert.throws(() => mngSteps(dir), /Неожиданные коды шагов витрины: <img>/);
  });
});

describe('сборка всего сайта', () => {
  test('повторная сборка побайтово та же (НФТ-5), проверка сайта проходит', () => {
    const a = build({ out: path.join(tmp, 'site-a'), basePath: '/open-ai.ru/' });
    const b = build({ out: path.join(tmp, 'site-b'), basePath: '/open-ai.ru/' });
    assert.deepEqual(treeHash(a.out), treeHash(b.out));
    const result = checkSite({ site: a.out, base: '/open-ai.ru/' });
    assert.deepEqual(result.errors, []);
    assert.ok(result.links > 20, `проверено ссылок: ${result.links}`);
    const index = readFileSync(path.join(a.out, 'index.html'), 'utf8');
    assert.ok(index.includes("Версия v2.9.6"));
    const notFound = readFileSync(path.join(a.out, '404.html'), 'utf8');
    assert.match(notFound, /var BASE = "\/open-ai\.ru\/";/);
    assert.ok(notFound.includes("AIN-24"));
  });

  test('check-site ловит битую ссылку, выход витрины из /mng/ и ссылку брошюры в витрину', () => {
    const out = path.join(tmp, 'site-c');
    build({ out });
    const append = (rel, html) => writeFileSync(path.join(out, rel), readFileSync(path.join(out, rel), 'utf8').replace('</body>', `${html}</body>`));
    append('mng/index.html', '<a href="../projects/ai-team-management-program/">x</a>');
    append('projects/ai-team-management-program/index.html', '<a href="../../mng/#catalog">x</a><img src="assets/none.png" alt="">');
    rmSync(path.join(out, 'projects/ai-team-management-program/brochure.pdf'));
    const { errors } = checkSite({ site: out });
    assert.deepEqual(errors.sort(), [
      'index.html: битая ссылка projects/ai-team-management-program/brochure.pdf',
      'mng/index.html: витрина ссылается за пределы /mng/: ../projects/ai-team-management-program/',
      'projects/ai-team-management-program/index.html: битая ссылка assets/none.png',
      'projects/ai-team-management-program/index.html: битая ссылка brochure.pdf',
      'projects/ai-team-management-program/index.html: брошюра ссылается внутрь витрины: ../../mng/#catalog',
      'нет projects/ai-team-management-program/brochure.pdf',
    ]);
  });

  test('links/target: относительные и абсолютные адреса, выход за пределы сайта', () => {
    assert.deepEqual(links('<a class="x" href="a/">A</a><script>var s = "<a href=\\"no\\">";</script><img src="b.png" alt="">').map((l) => l.url), ['a/', 'b.png']);
    assert.deepEqual(target('mng/index.html', '../', '/'), { path: '' });
    assert.deepEqual(target('404.html', '/open-ai.ru/mng/?x#y', '/open-ai.ru/'), { path: 'mng/' });
    assert.deepEqual(target('index.html', '/other/', '/open-ai.ru/'), { outside: true, path: '/other/' });
    assert.deepEqual(target('index.html', '../x', '/'), { outside: true, path: '../x' });
  });
});

test('В публикацию попадают все тексты и оба каталога версии 2.9.6', () => {
  const { out, mng } = build({ out: path.join(tmp, 'catalog') });
  const read = (root) => readFileSync(path.join(root, 'data/prompts.json'), 'utf8');
  const published = read(path.join(out, 'mng'));
  assert.equal(published, read(SOURCE));
  const { prompts, workingPrompts, siteVersion } = JSON.parse(published);
  assert.equal(prompts.length, 57);
  assert.equal(workingPrompts.length, 48);
  assert.deepEqual(mng, { version: siteVersion.version, ...treeHash(SOURCE) });
  const html = readFileSync(path.join(out, 'mng/index.html'), 'utf8');
  assert.ok(html.includes('app.js?v=' + mng.sha256.slice(0, 12)));
  assert.ok(html.includes('Требования (MNG)'));
  assert.doesNotMatch(html, /BCREQ|Mango BA|mango_ba_prompts/);
});

const catalog = JSON.parse(readFileSync(path.join(SOURCE, 'data/prompts.json'), 'utf8'));
for (const { id, content, contentHash } of catalog.prompts) {
  test(`Текст промпта ${id} соответствует опубликованному SHA-256`, () => {
    assert.equal(hash('sha256', content), contentHash);
  });
}

test('Публикация 2.9.6 содержит все 109 файлов и блоки передачи для каждого шага', () => {
  const files = listFiles(SOURCE);
  assert.equal(files.length, 109);
  assert.equal(files.filter((file) => file.startsWith('screenshots/') && file.endsWith('.png')).length, 85);
  const { steps } = JSON.parse(readFileSync(path.join(SOURCE, 'data/step-handoff.json'), 'utf8'));
  assert.deepEqual(Object.keys(steps).sort(), mngSteps(SOURCE).sort());
  const blocks = Object.keys(steps).sort().map((code) => steps[code].block);
  assert.equal(hash('sha256', JSON.stringify(blocks)), 'bfd85c8342980eb524a20f4f8fdf1d527538e2a3112b02610876f1ef4e4a8864');
});

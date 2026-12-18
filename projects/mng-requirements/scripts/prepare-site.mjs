import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { treeHash } from './tree.mjs';

export class SourceError extends Error {}

const HTML_PAGES = ['index.html', 'login.html', 'reports/index.html'];

// Подстановка с проверкой числа совпадений.
function replaceCounted(text, re, replacement, expected, label) {
  let count = 0;
  const result = text.replace(re, (...m) => {
    count += 1;
    return typeof replacement === 'function' ? replacement(...m) : replacement;
  });
  const ok = typeof expected === 'function' ? expected(count) : count === expected;
  if (!ok) throw new SourceError(`${label}: шаблон найден ${count} раз — структура витрины изменилась, правку нужно обновить`);
  return result;
}

const isLocal = (url) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#|\?)/i.test(url);

// ?v=<версия> у локальных <script src> и <link href> (стили, значок).
export function versionAssets(html, v, label) {
  let count = 0;
  const out = html.replace(/(<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)\s*=\s*")([^"?#]+\.(?:js|css|svg))(")/gi,
    (all, head, url, tail) => {
      if (!isLocal(url)) return all;
      count += 1;
      return `${head}${url}?v=${v}${tail}`;
    });
  if (!count) throw new SourceError(`${label}: нет локальных скриптов и стилей — структура витрины изменилась`);
  return out;
}

export function prepare(out) {
  cpSync(new URL('../site/', import.meta.url), out, { recursive: true });
  const edit = (rel, fn) => {
    const file = path.join(out, rel);
    writeFileSync(file, fn(readFileSync(file, 'utf8')));
  };
  const { siteVersion } = JSON.parse(readFileSync(path.join(out, 'data/prompts.json'), 'utf8'));
  const deploy = { version: siteVersion.version, ...treeHash(out) };
  const v = deploy.sha256.slice(0, 12);
  for (const rel of HTML_PAGES) edit(rel, (html) => versionAssets(html, v, rel));
  edit('app.js', (js) => replaceCounted(js, /"(data\/[\w.-]+\.json)"/g,
    (_, url) => `"${url}?v=${v}"`, (n) => n > 0, 'app.js'));
  writeFileSync(path.join(out, 'deploy.json'), JSON.stringify(deploy, null, 2) + '\n');
  return deploy;
}

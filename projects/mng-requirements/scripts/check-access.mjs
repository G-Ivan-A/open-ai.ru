#!/usr/bin/env node
// Проверка доступа к приватной спице до сборки (issue #68, ГК-2: fail-closed с явной причиной).
//
//   MNG_SITE_TOKEN=… node scripts/check-access.mjs [--lock source.json]
//
// Без токена CLI выбирает локальную тестовую витрину. Если задан (fine-grained PAT,
// Contents: Read-only на репозиторий спицы), он проверяется запросами
// GitHub API к закреплённому коммиту и каталогу site/ на нём. Любой отказ останавливает
// публикацию с причиной: репозиторий не виден без токена, токен недействителен или отозван (401), нет прав
// или исчерпан лимит (403/429), репозиторий не виден токену (404), коммит не найден (422),
// сеть недоступна. Сам токен не печатается ни при каких исходах.
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT, readLock } from './lock.mjs';

export const SECRET = 'MNG_SITE_TOKEN';

export class AccessError extends Error {}

const API = 'https://api.github.com';

function reason(status, what, lock, anonymous) {
  const repo = lock.repository;
  if (anonymous && [401, 403, 404].includes(status)) {
    return `${repo} недоступен без токена (${status} при запросе ${what}): репозиторий приватный, переименован `
      + `или удалён, либо в нём нет каталога витрины. Для приватного репозитория задайте секрет ${SECRET}: `
      + 'Settings → Secrets and variables → Actions → New repository secret '
      + `(fine-grained PAT, Repository access: ${repo}, Permissions: Contents — Read-only).`;
  }
  if (anonymous && status === 429) {
    return `Исчерпан лимит анонимных запросов GitHub API при запросе ${what} (429).`;
  }
  switch (status) {
    case 401:
      return `${SECRET} недействителен: токен отозван, истёк или введён с ошибкой (401 при запросе ${what}). `
        + `Выпустите новый fine-grained PAT (Contents: Read-only на ${repo}) и обновите секрет.`;
    case 403:
    case 429:
      return `${SECRET} не даёт доступа к ${what} (${status}): у токена нет права Contents: Read на ${repo}, `
        + 'требуется SSO-авторизация организации или исчерпан лимит запросов API.';
    case 404:
      return `${repo} не виден с токеном ${SECRET} (404 при запросе ${what}): токен выпущен без доступа к `
        + 'этому репозиторию, репозиторий переименован или удалён, либо в нём нет каталога витрины.';
    case 422:
      return `Коммит ${lock.commit} не найден в ${repo} (422): обновите source.json (scripts/lock.mjs --update).`;
    default:
      return `GitHub API ответил ${status} при запросе ${what}.`;
  }
}

// Возвращает описание проверенного источника; при отказе — AccessError с причиной.
// Без токена запросы анонимные: публичный репозиторий спицы проходит проверку, приватный —
// отказ с указанием задать секрет.
export async function checkAccess({ token, lock, fetchImpl = fetch }) {
  const anonymous = !token || !token.trim();
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'open-ai-ru-pages',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (!anonymous) headers.Authorization = `Bearer ${token.trim()}`;
  const get = async (url, what) => {
    let response;
    try {
      response = await fetchImpl(url, { headers });
    } catch (error) {
      throw new AccessError(`GitHub API недоступен при запросе ${what}: ${error.message}`);
    }
    if (!response.ok) throw new AccessError(reason(response.status, what, lock, anonymous));
    return response.json();
  };
  const commit = await get(`${API}/repos/${lock.repository}/commits/${lock.commit}`, `коммита ${lock.commit.slice(0, 7)}`);
  if (commit?.sha !== lock.commit) throw new AccessError(`GitHub API вернул коммит ${commit?.sha} вместо ${lock.commit}.`);
  const listing = await get(`${API}/repos/${lock.repository}/contents/${lock.path}?ref=${lock.commit}`,
    `каталога ${lock.path}/ на коммите ${lock.commit.slice(0, 7)}`);
  if (!Array.isArray(listing) || !listing.some((entry) => entry.name === 'index.html')) {
    throw new AccessError(`В ${lock.repository}/${lock.path} на коммите ${lock.commit} нет index.html — это не каталог витрины.`);
  }
  return { repository: lock.repository, commit: lock.commit, path: lock.path, entries: listing.length, anonymous };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--lock');
  try {
    const production = Boolean(process.env[SECRET]?.trim());
    const file = production ? 'source.production.json' : 'source.json';
    const lock = readLock(i > 0 ? path.resolve(process.argv[i + 1]) : path.join(PROJECT, file));
    console.log(production ? 'Режим: продакшн (спица)' : 'Режим: тестовый (tests/fixture)');
    if (process.argv.includes('--github-output')) {
      appendFileSync(process.env.GITHUB_OUTPUT,
        `mode=${production ? 'spoke' : 'fixture'}\nlock=projects/mng-requirements/${file}\n`);
    }
    if (!production) process.exit(0);
    if (lock.repository === "private/prompts") {
      const repository = process.env.MNG_SITE_REPOSITORY;
      if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")) throw new AccessError("Задайте секрет MNG_SITE_REPOSITORY (owner/repo).");
      lock.repository = repository;
    }
    const result = await checkAccess({ token: process.env[SECRET], lock });
    console.log(`✔ Доступ к ${result.repository}@${result.commit.slice(0, 7)}/${result.path}: ${result.entries} записей`
      + (result.anonymous ? ' (без токена: репозиторий публичный).' : '.'));
  } catch (error) {
    const message = error instanceof AccessError ? error.message : `Ошибка проверки доступа: ${error.message}`;
    console.error(process.env.GITHUB_ACTIONS ? `::error title=Нет доступа к витрине Требования::${message}` : `✘ ${message}`);
    process.exit(1);
  }
}

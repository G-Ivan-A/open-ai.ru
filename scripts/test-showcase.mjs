#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { serve } from './static-server.mjs';

const SEARCHES = ['AIN', 'Ш-3', 'контекст', 'глоссарий', 'требования', 'нет-такого-промпта-xyz'];

const sha = (text) => createHash('sha256').update(text).digest('hex');

export function launch() {
  return chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: 'chrome' });
}

async function newPage(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const page = await context.newPage();
  const errors = [];
  const external = new Set();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/^https?:\/\//, (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    external.add(url.host);
    return route.abort();
  });
  return { context, page, errors, external };
}

// Текст всех секций раздела (у некоторых разделов их несколько), пробелы нормализованы.
const hashText = (page, selector) => page.locator(selector)
  .evaluateAll((list) => list.map((node) => node.innerText.replace(/\s+/g, ' ').trim()).join('\n'))
  .then(sha);

async function clipboardOf(page, button) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await button.click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== '', null, { timeout: 5000 });
  return sha(await page.evaluate(() => navigator.clipboard.readText()));
}

async function catalogState(page) {
  return page.evaluate(() => ({
    count: document.querySelector('#result-count')?.innerText.trim(),
    ids: [...document.querySelectorAll('#prompt-grid [data-copy-id]')].map((b) => b.dataset.copyId),
  }));
}

// Полный прогон витрины по адресу url (каталог витрины, со слэшем на конце).
export async function survey(browser, origin, url, { steps }) {
  const { context, page, errors, external } = await newPage(browser, origin);
  const result = { catalog: {}, copies: {}, searches: {}, filters: {}, steps: {}, pages: {} };
  try {
    await page.goto(`${url}#catalog`);
    await page.waitForSelector('#prompt-grid [data-copy-id]');
    result.catalog = await catalogState(page);
    const buttons = page.locator('#prompt-grid [data-copy-id]');
    const total = await buttons.count();
    for (let i = 0; i < total; i += 1) {
      const button = buttons.nth(i);
      const key = `${i}:${await button.getAttribute('data-copy-id')}:${(await button.innerText()).trim()}`;
      result.copies[key] = await clipboardOf(page, button);
    }

    for (const query of SEARCHES) {
      await page.fill('#search-input', query);
      await page.waitForTimeout(150);
      result.searches[query] = await catalogState(page);
    }
    await page.fill('#search-input', '');
    await page.waitForTimeout(150);

    const tokens = await page.locator('[data-filter-token]').evaluateAll((list) => list.map((b) => b.dataset.filterToken));
    for (const token of tokens) {
      const chip = page.locator(`[data-filter-token="${token.replace(/"/g, '\\"')}"]`).first();
      // Недоступный при текущих данных фильтр (disabled) фиксируется как есть.
      if (await chip.isDisabled()) {
        result.filters[token] = 'disabled';
        continue;
      }
      await chip.click();
      await page.waitForTimeout(100);
      result.filters[token] = await catalogState(page);
      await chip.click();
      await page.waitForTimeout(100);
    }

    for (const code of steps) {
      for (const track of ['decomposed', 'system']) {
        const params = new URLSearchParams({ step: code, track });
        await page.evaluate((hash) => { location.hash = hash; }, `processes?${params}`);
        const card = page.locator(`[id="bcreq-testkit-${code}"]`);
        await card.and(page.locator(':focus')).waitFor({ timeout: 5000 }).catch(() => {});
        const entry = await page.evaluate((id) => ({
          focused: document.activeElement?.id === id,
          format: document.querySelector('#step-format-switch [data-active="true"]')?.dataset.stepFormat ?? null,
        }), `bcreq-testkit-${code}`);
        const copies = card.locator('.testkit-copy:visible');
        entry.copies = [];
        for (let i = 0, n = await copies.count(); i < n; i += 1) {
          entry.copies.push(await clipboardOf(page, copies.nth(i)));
        }
        result.steps[`${code}/${track}`] = entry;
      }
    }

    const pages = await page.locator('section[data-page]').evaluateAll((list) => [...new Set(list.map((s) => s.dataset.page))]);
    for (const name of pages) {
      await page.evaluate((hash) => { location.hash = hash; }, name);
      await page.locator(`section[data-page="${name}"]:not([hidden])`).first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(100);
      result.pages[name] = await hashText(page, `section[data-page="${name}"]`);
    }
  } finally {
    result.pageErrors = [...new Set(errors)];
    result.external = [...external].sort();
    await context.close();
  }
  return result;
}

export async function deployedChecks(browser, origin, base, version) {
  const { context, page, errors } = await newPage(browser, origin);
  const problems = [];
  const expect = (ok, message) => { if (!ok) problems.push(message); };
  const focusedStep = async (code) => page.locator(`[id="bcreq-testkit-${code}"]`).and(page.locator(':focus'))
    .waitFor({ timeout: 5000 }).then(() => true, () => false);
  try {
    // Вход: стартовая → «Открыть» витрины.
    await page.goto(`${origin}${base}`);
    await page.getByRole('link', { name: 'Открыть витрину Требования (MNG)' }).click();
    await page.waitForSelector('#prompt-grid [data-copy-id]', { state: "attached" });
    expect(new URL(page.url()).pathname === `${base}mng/`, `«Открыть» ведёт на ${page.url()}`);

    const footer = await page.locator('.site-footer').innerText();
    expect(footer.includes(`v${version}`), `в футере витрины нет v${version}: ${footer}`);

    // Выход: «Все проекты open-ai.ru» → стартовая страница.
    await page.locator('[data-deploy-home]').click();
    await page.waitForLoadState();
    expect(new URL(page.url()).pathname === base, `«Все проекты» ведёт на ${page.url()}`);
    expect((await page.locator('h1').innerText()).includes('Проекты open-ai.ru'), 'выход из витрины не на стартовую');

    // Прямой заход вглубь и перезагрузка вглуби.
    for (const [deep, code] of [['mng/ain-06', 'AIN-06'], ['mng/%D1%88-3', 'Ш-3'], ['mng/AIN-24/', 'AIN-24']]) {
      const response = await page.goto(`${origin}${base}${deep}`);
      expect(response.status() === 404, `${deep}: ожидался ответ 404.html Pages, получен ${response.status()}`);
      await page.waitForURL((u) => u.pathname === `${base}mng/`, { timeout: 5000 }).catch(() => {});
      expect(await focusedStep(code), `${deep}: шаг ${code} не открыт (${page.url()})`);
      await page.reload();
      expect(await focusedStep(code), `${deep}: после перезагрузки шаг ${code} не открыт (${page.url()})`);
    }
    await page.goto(`${origin}${base}mng/glossary`);
    await page.waitForURL((u) => u.hash === '#glossary', { timeout: 5000 }).catch(() => {});
    const glossary = await page.locator('section[data-page="glossary"]:not([hidden])').first()
      .waitFor({ timeout: 5000 }).then(() => true, () => false);
    expect(glossary, `/mng/glossary: раздел не открыт (${page.url()})`);

    // Неизвестный адрес под /mng/ — честная 404 со ссылками, а не пустая витрина.
    const missing = await page.goto(`${origin}${base}mng/no-such-page`);
    expect(missing.status() === 404 && (await page.locator('h1').innerText()).includes('не найдена'), '/mng/no-such-page: нет страницы 404');

  } finally {
    if (errors.length) problems.push(`ошибки JavaScript: ${[...new Set(errors)].join('; ')}`);
    await context.close();
  }
  return problems;
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  if (fallback === undefined) throw new Error(`Не задан ${name}`);
  return fallback;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const site = path.resolve(arg('--site', '_site'));
  const { version } = JSON.parse(readFileSync(path.join(site, "mng/deploy.json"), "utf8"));
  const redirect = readFileSync(path.join(site, '404.html'), 'utf8');
  const base = arg('--base', JSON.parse(redirect.match(/var BASE = (.*?);/)?.[1] ?? '"/open-ai.ru/"'));
  const reportFile = process.argv.includes('--report') ? path.resolve(arg('--report')) : null;
  const steps = redirect.match(/var STEPS = (\[.*?\]);/);
  if (!steps) throw new Error('404.html: нет списка шагов витрины');

  const server = await serve({ root: site, base });
  const browser = await launch();
  let problems = [];
  const report = {};
  try {
    const options = { steps: JSON.parse(steps[1]) };
    report.deployed = await survey(browser, server.url, `${server.url}${base}mng/`, options);
    // До проверок адресов вглубь: те намеренно получают 404.html.
    const missing = server.requests.filter(([url, status]) => status === 404 && url.startsWith(`${base}mng/`));
    if (missing.length) problems.push(`404 на витрине: ${missing.map(([url]) => url).join(', ')}`);
    const deployed = report.deployed;
    problems.push(...deployed.pageErrors, ...deployed.external);
    for (const [name, value] of [['карточек', deployed.catalog.ids.length], ['копирований', Object.keys(deployed.copies).length],
      ['шагов', Object.keys(deployed.steps).length], ['разделов', Object.keys(deployed.pages).length]]) {
      if (!value) problems.push(`витрина пуста: 0 ${name}`);
    }
    const unfocused = Object.entries(deployed.steps).filter(([, s]) => !s.focused).map(([k]) => k);
    if (unfocused.length) problems.push(`шаги не открываются: ${unfocused.join(', ')}`);
    problems.push(...await deployedChecks(browser, server.url, base, version));
    report.summary = {
      cards: deployed.catalog.ids.length,
      catalogCopies: Object.keys(deployed.copies).length,
      searches: Object.keys(deployed.searches).length,
      filters: Object.keys(deployed.filters).length,
      stepRoutes: Object.keys(deployed.steps).length,
      stepCopies: Object.values(deployed.steps).reduce((n, s) => n + s.copies.length, 0),
      pages: Object.keys(deployed.pages).length,
      blockedExternalHosts: deployed.external,
    };
  } catch (error) {
    // Сбой прогона (витрина не загрузилась, таймаут) — тоже расхождение, с причиной в отчёте.
    problems.push(`прогон прерван: ${error.message.split('\n')[0]}`);
  } finally {
    await browser.close();
    await server.close();
  }
  report.problems = problems;
  if (reportFile) writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Витрина v${version}: ${JSON.stringify(report.summary)}`);
  if (problems.length) {
    for (const problem of problems) console.error(`✘ ${problem}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Витрина Требования не прошла проверку::${problems.length} расхождений, см. лог шага`);
    process.exit(1);
  }
  console.log('✔ Витрина работает; вход, выход и адреса вглубь работают.');
}

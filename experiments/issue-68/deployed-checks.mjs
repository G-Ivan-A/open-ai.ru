// Только проверки входа/выхода/адресов вглубь из scripts/test-showcase.mjs (быстрая отладка).
//   node experiments/issue-68/deployed-checks.mjs [_site] [/open-ai.ru/]
import path from 'node:path';
import { deployedChecks, launch } from '../../scripts/test-showcase.mjs';
import { serve } from '../../scripts/static-server.mjs';
import { readFileSync } from "node:fs";

const site = path.resolve(process.argv[2] ?? '_site');
const base = process.argv[3] ?? '/open-ai.ru/';
const server = await serve({ root: site, base });
const browser = await launch();
try {
  const problems = await deployedChecks(browser, server.url, base, JSON.parse(readFileSync(path.join(site, "mng/deploy.json"))).version);
  console.log(problems.length ? problems.join('\n') : 'ok');
} finally {
  await browser.close();
  await server.close();
}

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './tree.mjs';

// The pinned gate points to the spoke's Pages root. Never store its slug in the public lock.
const promptFields = new Set(['body', 'content', 'prompt', 'compactPrompt', 'block', 'handoffBlock', 'text', 'id']);

export function sanitizeShowcase(dir) {
  const gate = readFileSync(path.join(dir, 'gate.js'), 'utf8');
  const match = gate.match(/const HOME_URL = "https:\/\/([\w-]+)\.github\.io\/([\w-]+)\//);
  if (!match) throw new Error('Не удалось определить адрес спицы из gate.js');
  const [, owner, slug] = match;
  const spoke = new RegExp(`(?:https://(?:github\\.com/${owner}/|${owner}\\.github\\.io/))?${slug}`, 'gi');
  const brand = new RegExp(`${slug.split('_')[0]}|\u043c\u0430\u043d\u0433\u043e`, 'gi');
  const protectedParts = /((?:https?:)?\/\/[^\s"<>]+|[\w-]+-ba-ai-runtime|\w+Object|\w+-js)/g;
  const label = (text) => text.split(protectedParts).map((part, i) => i % 2 ? part :
    part.replace(brand, (word) => word === word.toLowerCase() ? 'mng' : 'MNG')
      .replaceAll('BCREQ', 'Требования')).join('');

  for (const rel of listFiles(dir)) {
    if (!/\.(html|js|json)$/.test(rel)) continue;
    const file = path.join(dir, rel);
    const raw = readFileSync(file, 'utf8');
    // Keep runtime URLs (including paths in the KB) and vendor widget code intact.
    const clean = raw.replace(spoke, '[СПИЦА_ПРОМПТОВ]');
    let result;
    if (rel.endsWith('.json')) {
      result = JSON.stringify(JSON.parse(clean), (key, value) => {
        if (typeof value !== 'string' || promptFields.has(key)) return value;
        return label(value);
      }, 2) + '\n';
    } else {
      result = label(clean)
        .replace(/href="\[СПИЦА_ПРОМПТОВ\][^"]*"/g, 'aria-disabled="true"')
        .replace(/return `\$\{REPO_BLOB\}[^\n]+/, 'return "../projects/mng-requirements/";')
        .replaceAll('MNG BA Prompts', 'Требования (MNG)');
    }
    if (result.toLowerCase().includes(slug.toLowerCase())) throw new Error(`Остался адрес спицы в ${rel}`);
    if (result !== raw) writeFileSync(file, result);
  }
}

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './tree.mjs';

const TEXT = /\.(?:html?|js|mjs|css|json|svg|txt|md|xml|map)$/i;

const SECRETS = [
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'токен GitHub'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'токен GitHub (fine-grained)'],
  [/x-access-token/i, 'учётные данные x-access-token'],
  [/authorization:\s*(?:basic|bearer|token)\s+[A-Za-z0-9+/=_.-]{8,}/i, 'заголовок Authorization'],
];

export function checkPrivacy(dir) {
  const errors = [];
  for (const rel of listFiles(dir)) {
    if (!TEXT.test(rel)) continue;
    const text = readFileSync(path.join(dir, rel), 'utf8');
    for (const [re, what] of SECRETS) {
      if (re.test(text)) errors.push(`${rel}: ${what}`);
    }
  }
  return { errors: [...new Set(errors)] };
}

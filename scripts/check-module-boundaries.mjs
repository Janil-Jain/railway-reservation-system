#!/usr/bin/env node
// Enforces modular-monolith rules in apps/api/src:
//  1. A module may import another module ONLY through its public index.ts.
//  2. platform/ is infrastructure and must never import from modules/.
// Usage: node scripts/check-module-boundaries.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const SRC = resolve(import.meta.dirname, '../apps/api/src');
const MODULES = join(SRC, 'modules');
const PLATFORM = join(SRC, 'platform');
const IMPORT_RE =
  /(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;

const files = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
const moduleOf = (p) => (p.startsWith(MODULES + sep) ? relative(MODULES, p).split(sep)[0] : null);

const violations = [];
for (const file of files(SRC)) {
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    const target = resolve(dirname(file), spec).replace(/\.js$/, '.ts');
    const from = moduleOf(file);
    const to = moduleOf(target);
    if (file.startsWith(PLATFORM + sep) && to) {
      violations.push(`${relative(SRC, file)}: platform must not import modules ('${spec}')`);
    } else if (to && to !== from && target !== join(MODULES, to, 'index.ts')) {
      violations.push(`${relative(SRC, file)}: import '${spec}' bypasses modules/${to}/index.ts`);
    }
  }
}
if (violations.length) {
  console.error(`Module boundary violations:\n  ${violations.join('\n  ')}`);
  process.exit(1);
}
console.log('module boundaries ok');

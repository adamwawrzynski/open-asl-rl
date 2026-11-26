#!/usr/bin/env node
// Requirement coverage: every requirement ID of the given OpenSpec changes must appear in at least one test title.
// Usage: node scripts/check-requirement-coverage.mjs <change> [<change> ...] [--prefix=DEF,TUN] [--tests=packages/arena/test,...]
// A requirement ID is the `### Requirement: <ID> — ...` heading of a delta spec under openspec/changes/<change>/specs/.
// A test file covers an ID when the ID appears in it as a tag (`[ID]`, `[ID.Sn]` or `ID:` in an it/describe title).
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const changes = args.filter((a) => !a.startsWith('--'));
const opt = (name, dflt) => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split('=')[1];
const prefixes = opt('prefix', '').split(',').filter(Boolean);
const testDirs = opt('tests', 'packages').split(',');
if (changes.length === 0) {
  console.error('usage: check-requirement-coverage.mjs <change> [...] [--prefix=A,B] [--tests=dir,dir]');
  process.exit(2);
}

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.test\.[cm]?[tj]sx?$/.test(name) || /^test_.*\.py$/.test(name)) out.push(p);
  }
  return out;
}

const ids = new Map(); // id -> change
for (const change of changes) {
  const specRoot = join('openspec', 'changes', change, 'specs');
  if (!existsSync(specRoot)) {
    console.error(`no delta specs: ${specRoot}`);
    process.exit(2);
  }
  for (const cap of readdirSync(specRoot)) {
    const file = join(specRoot, cap, 'spec.md');
    if (!existsSync(file)) continue;
    for (const m of readFileSync(file, 'utf8').matchAll(/^### Requirement: ([A-Z]+-\d+)\b/gm)) ids.set(m[1], change);
  }
}

const tests = testDirs.flatMap((d) => walk(d, []));
const titles = tests.map((f) => [f, readFileSync(f, 'utf8')]);
let missing = 0;
for (const [id, change] of [...ids].sort()) {
  if (prefixes.length > 0 && !prefixes.some((p) => id.startsWith(p))) continue;
  const re = new RegExp(`(?<![A-Z0-9-])${id}(?!\\d)`);
  const hits = titles.filter(([, text]) => re.test(text)).map(([f]) => f);
  if (hits.length === 0) {
    missing += 1;
    console.log(`MISSING ${id} (${change})`);
  } else {
    console.log(`ok      ${id} (${hits.length} file${hits.length === 1 ? '' : 's'})`);
  }
}
console.log(missing === 0 ? 'coverage clean' : `${missing} requirement(s) without a test title`);
process.exit(missing === 0 ? 0 : 1);

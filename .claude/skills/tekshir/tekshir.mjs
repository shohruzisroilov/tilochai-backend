#!/usr/bin/env node
// Typecheck, test va build'ni ishga tushiradi va faqat natija + xatolarni chiqaradi.
// Maqsad: Claude to'liq log o'qib token sarflamasin. Uchala repoda bir xil fayl.
//
//   node .claude/skills/tekshir/tekshir.mjs            # hammasi
//   node .claude/skills/tekshir/tekshir.mjs typecheck  # faqat bittasi (typecheck | test | build)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const isBackend = /backend/.test(pkg.name);

// CI'dagi bilan bir xil soxta qiymatlar: testlar DB'ga ulanmaydi, build esa URL borligini tekshiradi.
const env = { ...process.env };
if (isBackend) {
  env.DATABASE_URL ??= 'postgresql://dummy:dummy@localhost:5432/dummy';
  env.JWT_SECRET ??= 'ci-test-jwt-secret-key-min-16-chars';
  env.ADMIN_SECRET ??= 'ci-test-admin-secret-key-min-16-chars';
} else {
  env.VITE_API_URL ??= 'https://ci.invalid';
}

if (isBackend && !existsSync('node_modules/.prisma/client/index.js')) {
  spawnSync('npx', ['prisma', 'generate'], { env, shell: true, stdio: 'ignore' });
}

const all = ['typecheck', 'test', 'build'];
const steps = process.argv.slice(2).filter((s) => all.includes(s));
const ERR = /error|✖|fail|Error:|Assertion|expected|actual|not ok|\.tsx?\(\d+,\d+\)|\.tsx?:\d+/i;
const NOISE = /^\s+at |node:internal|^\s*$|^ℹ (cancelled|skipped|todo|duration)/;

let failed = 0;
for (const step of steps.length ? steps : all) {
  const t0 = Date.now();
  const r = spawnSync('npm', ['run', step], { env, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status === 0) {
    const summary = step === 'test' ? (out.match(/ℹ pass \d+/)?.[0] ?? '') : '';
    console.log(`✓ ${step} (${secs}s) ${summary}`.trim());
    continue;
  }
  failed++;
  const lines = out.split(/\r?\n/).filter((l) => ERR.test(l) && !NOISE.test(l));
  const uniq = [...new Set(lines)].slice(0, 40);
  console.log(`✗ ${step} (${secs}s), exit ${r.status}:`);
  console.log((uniq.length ? uniq : out.split(/\r?\n/).filter((l) => !NOISE.test(l)).slice(-25)).join('\n'));
}
process.exit(failed ? 1 : 0);

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, type CliIo } from '../src/cli';
import type { RunManifest } from '../src/provenance';
import { loadImitationAcceptConfig, runImitationValidation } from '../src/validate/imitation-run';
import type { SearchConfig } from '../src/validate/search-run';
import { stubPool, world } from './fixtures/search-world';
import { PIN, SAME, acceptWorld, script } from './fixtures/imitation-validate';
import { createHash } from 'node:crypto';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-ratios-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const R3: SearchConfig = { file: '/work/r3.json', primaryBudget: 16, grid: [8, 16, 32], enginePin: PIN, p90CoreSecondsPerGame: { 16: 160 } };
const manifest: RunManifest = {
  id: 'run-ratios',
  command: 'pnpm arena validate --mode imitation',
  argv: [],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-26T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'b', dirty: false, diffHash: null },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: null,
};
const fingerprint = (spec: string): string => (spec === 'heuristic2' ? 'heuristic2@2.1#default' : spec === 'pass' ? 'pass@1#pass' : `${spec.slice(0, 4)}@1#${createHash('sha1').update(spec).digest('hex').slice(0, 12)}`);

describe('IME-003 validation.json is the --acceptance-ratios file of arena imitation-cost, end to end', () => {
  it('[IME-003] the acceptance run writes the ratios, the cost command reads that very file and cross-checks both ratios against its own pass', async () => {
    // the guard reads the world's own r4 path (absent here), not the real experiments/r4-value.json of the repository, whose pin is the real engine pin
    const w = acceptWorld(dir, { absolute: true });
    const acceptOut = join(dir, 'accept');
    // the acceptance: student 500 ms, default H2 1000 ms, teacher 40000 ms per game
    const file = await runImitationValidation(
      { outDir: acceptOut, prefix: 'r5acc', workers: 1, maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', resamples: 50, r3: R3, config: loadImitationAcceptConfig(w.configPath, { r3: R3, repoRoot: w.root, r4Path: w.r4Path }), seeds: { att: 2, pass: 1, def: 1 } },
      { runTasks: stubPool(script(SAME)), manifest, engine: { commit: PIN, dirty: false }, fingerprint, loadavg: () => [1, 1, 1] },
    );
    expect(file.studentOverTeacher).toBeCloseTo(0.0125, 12);
    expect(file.studentOverH2).toBeCloseTo(0.5, 12);

    // the cost pass: the same costs per bot, played by the cost command through the CLI with a stub pool
    const costOut = join(dir, 'cost');
    const pool = stubPool(world({ ms: (spec) => (spec.startsWith('imit+') ? 500 : spec.startsWith('mcts2+') ? 40_000 : 1000) }));
    const c: CliIo & { out: string; err: string } = {
      out: '',
      err: '',
      stdout: { write: (s: string) => ((c.out += s), true) },
      stderr: { write: (s: string) => ((c.err += s), true) },
      env: {},
      hooks: { engine: () => ({ commit: PIN, dirty: false }), runTasks: pool, loadavg: () => [1, 2, 3] },
    };
    const code = await main(['imitation-cost', '--config', w.configPath, '--model', w.modelFile, '--out', costOut, '--seeds', '2', '--no-decision-samples', '--acceptance-ratios', join(acceptOut, 'validation.json')], c);
    expect(code, c.err).toBe(0);
    expect(existsSync(join(costOut, 'imitation-cost.json'))).toBe(true);
    const summary = JSON.parse(readFileSync(join(costOut, 'imitation-cost.json'), 'utf8')) as { crossCheck: { name: string; pass: number; acceptance: number; agrees: boolean }[] };
    expect(summary.crossCheck.map((x) => x.name)).toEqual(['student / teacher', 'student / default Heuristic 2']);
    expect(summary.crossCheck.map((x) => x.acceptance)).toEqual([file.studentOverTeacher, file.studentOverH2]);
    expect(summary.crossCheck.map((x) => x.agrees)).toEqual([true, true]);
  });
});

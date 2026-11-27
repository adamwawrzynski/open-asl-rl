import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunManifest } from '../src/provenance';
import { runPpoSelect } from '../src/ppo/select';
import { PPO_MCTS2_SPEC } from '../src/validate/ppo-plan';
import { runPpoValidation } from '../src/validate/ppo-run';
import { ENGINE_COMMIT, ENV, GIT } from './ppoTrainFixtures';
import { writeRunDir } from './ppoRunDirs';

/**
 * [PPO-007] One REAL tiny acceptance: a synthetic finished run whose chosen model is the policy-value parity fixture, acceptGames 4 (2 seed clusters), the cells against `heuristic` and `pass`
 * (A, C, D1) played by the real worker pool on `sk-s7` side `am`; the mcts2@16 cells (B, D2) are skipped by the test-only `onlyCells` hook (measured: about 6-7 core-seconds per mcts2@16 game here,
 * 8 such games would add about 30 s to the suite). The file shapes of validation.json and validation.md are asserted, not the verdict.
 */

const REPO = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const FIXTURE = join(REPO, 'vendor/open-asl/packages/bots/test/fixtures/imitation-parity-value/model.json');

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'validate-ppo-smoke-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MANIFEST: RunManifest = {
  id: 'smoke',
  command: 'arena validate --mode ppo (smoke)',
  argv: ['validate', '--mode', 'ppo'],
  cwd: '/work',
  params: {},
  startedAt: new Date().toISOString(),
  env: ENV,
  git: { commit: GIT.commit, branch: GIT.branch, dirty: false, diffHash: null },
  engineGit: { commit: ENGINE_COMMIT, branch: null, dirty: false, diffHash: null },
  diffFile: null,
};

describe('PPO-007 the acceptance, real and tiny', () => {
  it('PPO-007 plays the R1 and pass cells x 4 games through the real pool and writes validation.json and validation.md with their shapes', async () => {
    const model = readFileSync(FIXTURE, 'utf8');
    const runDir = writeRunDir(join(root, 'run'), { config: { acceptGames: 4 }, modelText: () => model });
    const chosen = join(root, 'chosen.json');
    runPpoSelect({ runs: [runDir], out: chosen });
    const out = join(root, 'accept');
    const t0 = Date.now();
    const file = await runPpoValidation({ chosenPath: chosen, outDir: out, workers: 2, resamples: 1000, onlyCells: ['A', 'C', 'D1'] }, { manifest: MANIFEST, engine: { commit: ENGINE_COMMIT, dirty: false } });
    const ms = Date.now() - t0;
    console.log(`validate --mode ppo smoke: 12 games in ${ms} ms; ${file.cells.map((c) => `${c.id} ${c.wins}/${c.games}`).join(', ')}; ${file.summary}`);

    const v = JSON.parse(readFileSync(join(out, 'validation.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(v)).toEqual(['version', 'mode', 'run', 'engine', 'chosen', 'trainingRun', 'config', 'plan', 'fingerprints', 'cells', 'decision', 'failures', 'loadAverage', 'outcome', 'summary']);
    expect(v).toMatchObject({ version: 1, mode: 'ppo', config: { seedPrefix: 'r6acc', acceptGames: 4, clusters: 2, seeds: ['r6acc-0', 'r6acc-1'] } });
    expect(file.failures).toEqual([]);
    expect(file.cells.map((c) => [c.id, c.games, c.wins + c.losses + c.draws + c.capped])).toEqual([
      ['A', 4, 4],
      ['B', 0, 0],
      ['C', 4, 4],
      ['D1', 4, 4],
      ['D2', 0, 0],
    ]);
    expect(file.cells.find((c) => c.id === 'B')!.opponent).toBe(PPO_MCTS2_SPEC);
    // cell A is complete: PA1 is decided and is the outcome; the skipped cells leave the verdict open (PA2 insufficient, completeness false)
    expect(['pass', 'fail']).toContain(file.decision.pa1.status);
    expect(file.outcome).toBe(file.decision.pa1.status);
    expect(file.decision.pa2.status).toBe('insufficient');
    expect(file.decision.completeness.complete).toBe(false);
    for (const c of ['A', 'C']) expect(file.fingerprints[file.cells.find((x) => x.id === c)!.learner]).toMatch(/^imit@/);
    for (const k of ['pa1', 'pa2', 'pa3']) expect(file.decision).toHaveProperty(k);
    expect(file.decision.gains.r1.clusters).toBe(2);
    expect(readdirSync(out).filter((f) => /^games-\d+\.jsonl\.gz$/.test(f)).length).toBeGreaterThan(0);
    const md = readFileSync(join(out, 'validation.md'), 'utf8');
    for (const s of ['# PPO acceptance', '## Cells', '## Criteria', 'PA1 (criterion)', '## Gain over the reference', 'r6acc-0', 'r6acc-1', '0.5']) expect(md).toContain(s);
  }, 180_000);
});

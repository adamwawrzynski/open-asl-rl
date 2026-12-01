import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunManifest } from '../src/provenance';
import type { SearchConfig } from '../src/validate/search-run';
import { searchCanaries } from '../src/validate/search-plan';
import { valueGrid } from '../src/validate/value-choice';
import { loadValueConfig, runValueValidation, type ValueExperimentConfig, type ValueValidateDeps, type ValueValidateOptions, type ValueValidationFile } from '../src/validate/value-run';
import { renderValueReport } from '../src/validate/value-report';
import { stubPool, type Game, type Play, type Script } from './fixtures/search-world';
import { writeModel } from './fixtures/value-validate';

let root: string;
let outDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'value-run-'));
  outDir = join(root, 'out');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// thousands of stub games in the full-size tests: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });
const ENGINE = '35a3629d0f1e4c8a9b7d6e5f4a3b2c1d0e9f8a7b';

const manifest: RunManifest = {
  id: 'run-val-1',
  command: 'pnpm arena validate --mode value --phase select --out out',
  argv: ['validate', '--mode', 'value', '--phase', 'select', '--out', 'out'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-25T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r4-value', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: ENGINE, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};

const R3: SearchConfig = { file: '/work/experiments/r3-search.json', primaryBudget: 32, grid: [8, 32, 128], enginePin: ENGINE, p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210 } };

interface World {
  configPath: string;
  modelFile: string;
  modelHash: string;
}
/** A repo root with a model and `experiments/r4-value.json` (the controller's fields; `extra` adds or replaces, `undefined` removes). */
function world(extra: Record<string, unknown> = {}): World {
  const model = writeModel(root);
  mkdirSync(join(root, 'experiments'), { recursive: true });
  const doc: Record<string, unknown> = { schema: 1, lambdas: [0.1, 1, 10], validationModulo: 5, modelPath: model.relative, modelHash: model.hash, enginePin: ENGINE, ...extra };
  for (const [k, v] of Object.entries(doc)) if (v === undefined) delete doc[k];
  const configPath = join(root, 'experiments', 'r4-value.json');
  writeFileSync(configPath, `${JSON.stringify(doc, null, 2)}\n`);
  return { configPath, modelFile: model.path, modelHash: model.hash };
}
const load = (w: World, phase: 'select' | 'accept' = 'select', over: Partial<{ r3: SearchConfig; engine: { commit: string | null; dirty: boolean } }> = {}): ValueExperimentConfig =>
  loadValueConfig(w.configPath, { r3: R3, phase, repoRoot: root, ...over });

describe('the experiment config of R4', () => {
  it('[VEX-001] reads the model (resolved against the repo root, loaded, its hash checked), the engine pin and a chosen configuration', () => {
    const w = world({ chosen: { sims: 16, opponentTurns: 1, spec: 'x', decidedAt: 'y' } });
    const c = load(w, 'accept');
    expect(c).toMatchObject({ file: w.configPath, modelFile: w.modelFile, modelHash: w.modelHash, enginePin: ENGINE, lambdas: [0.1, 1, 10], validationModulo: 5, chosenPresent: true });
    expect(c.chosen).toEqual({ sims: 16, opponentTurns: 1 });
    expect(load(world(), 'select').chosenPresent).toBe(false);
  });

  it('[VEX-001] a missing or invalid file, a missing or unreadable model, a model whose hash is not the config\'s (both named) and a missing pin are refused', () => {
    expect(() => loadValueConfig(join(root, 'nope.json'), { r3: R3, phase: 'select', repoRoot: root })).toThrow(/nope\.json/);
    writeFileSync(join(root, 'bad.json'), '{ nope');
    expect(() => loadValueConfig(join(root, 'bad.json'), { r3: R3, phase: 'select', repoRoot: root })).toThrow(/JSON/);
    expect(() => load(world({ modelPath: undefined }))).toThrow(/modelPath/);
    expect(() => load(world({ modelPath: 'models/none.json' }))).toThrow(/models\/none\.json/);
    writeFileSync(join(root, 'models', 'broken.json'), JSON.stringify({ schema: 2 }));
    expect(() => load(world({ modelPath: 'models/broken.json' }))).toThrow(/model/);
    const w = world({ modelHash: 'f'.repeat(12) });
    expect(() => load(w)).toThrow(new RegExp(`${'f'.repeat(12)}.*${w.modelHash}|${w.modelHash}.*${'f'.repeat(12)}`));
    expect(() => load(world({ modelHash: undefined }))).toThrow(/modelHash/);
    expect(() => load(world({ enginePin: undefined }))).toThrow(/enginePin/);
  });

  it('[VEX-001] the engine pin must equal the pin of the R3 config (both named, no override), and the running engine must be that clean commit', () => {
    const w = world({ enginePin: 'a'.repeat(40) });
    expect(() => load(w)).toThrow(new RegExp(`${'a'.repeat(40)}.*${ENGINE}|${ENGINE}.*${'a'.repeat(40)}`));
    expect(() => load(world(), 'select', { engine: { commit: ENGINE, dirty: false } })).not.toThrow();
    expect(() => load(world(), 'select', { engine: { commit: 'b'.repeat(40), dirty: false } })).toThrow(/pin/);
    expect(() => load(world(), 'select', { engine: { commit: ENGINE, dirty: true } })).toThrow(/dirty/);
    expect(() => load(world(), 'select', { engine: { commit: null, dirty: false } })).toThrow(/commit/);
  });

  it('[VEX-004] the accept phase refuses a missing chosen configuration ("run the select phase first"), a malformed one and one outside the grid of P', () => {
    expect(() => load(world(), 'accept')).toThrow(/select phase first/);
    expect(() => load(world({ chosen: { sims: 16 } }), 'accept')).toThrow(/chosen/);
    expect(() => load(world({ chosen: { sims: 16, opponentTurns: 2 } }), 'accept')).toThrow(/chosen/);
    expect(() => load(world({ chosen: { sims: 7, opponentTurns: 1 } }), 'accept')).toThrow(/grid/);
    for (const c of valueGrid(32)) expect(() => load(world({ chosen: c }), 'accept')).not.toThrow();
  });
});

// ---- the scripted world of the fake runner

const isValue = (spec: string): boolean => spec.startsWith('mcts2+') && (JSON.parse(Buffer.from(spec.slice(6), 'base64url').toString('utf8')) as { value?: string }).value !== undefined;
const cfgOf = (spec: string): { sims: number; opponentTurns: number } => {
  const o = JSON.parse(Buffer.from(spec.slice(6), 'base64url').toString('utf8')) as { sims: number; opponentTurns?: number };
  return { sims: o.sims, opponentTurns: o.opponentTurns ?? 1 };
};

interface Rates {
  /** The win probability of an arm in its group (the candidate by `sims-opponentTurns` in the select phase). */
  cand: (sims: number, ot: number) => number;
  a0: number;
  h2Sv1: number;
  candPass: number;
  h2Pass: number;
  /** The defender candidate's win probability against the default attacker. */
  candDef: number;
  /** Wall milliseconds. */
  ms: (spec: string) => number;
}
const SAME: Rates = { cand: () => 0.5, a0: 0.5, h2Sv1: 0.3, candPass: 0.8, h2Pass: 0.8, candDef: 0.7, ms: (s) => (isValue(s) ? 10_000 : s.startsWith('mcts2+') ? 40_000 : 1000) };

/** Common random numbers: every arm sees the same u on the same (scenario, seed, mirror), so equal rates give equal outcomes. */
function script(r: Rates, over: (g: Game) => Play | undefined = () => undefined): Script {
  return (g) => {
    const special = over(g);
    let pAttacker: number;
    let bot: string;
    if (g.defender !== 'heuristic2' && g.defender !== 'pass') {
      bot = g.defender; // the candidate defends (DEF)
      pAttacker = 1 - r.candDef;
    } else if (g.attacker === 'heuristic2') {
      bot = 'heuristic2';
      pAttacker = g.defender === 'pass' ? r.h2Pass : r.h2Sv1;
    } else {
      bot = g.attacker;
      pAttacker = isValue(bot) ? (g.defender === 'pass' ? r.candPass : r.cand(cfgOf(bot).sims, cfgOf(bot).opponentTurns)) : r.a0;
    }
    return { winner: g.u < pAttacker ? 'attacker' : 'defender', ms: r.ms(bot), ...special };
  };
}

const fingerprint = (spec: string): string => (spec === 'heuristic2' ? 'heuristic2@2.1#default' : spec === 'pass' ? 'pass@1#pass' : `${spec.slice(0, 5)}@1#${createHash('sha1').update(spec).digest('hex').slice(0, 12)}`);

const SMALL = { select: 2, sv1: 10, pass: 10, def: 2 };

function optionsOf(w: World, phase: 'select' | 'accept', over: Partial<ValueValidateOptions> = {}, phaseConfig?: ValueExperimentConfig): ValueValidateOptions {
  return {
    phase,
    outDir,
    prefix: phase === 'select' ? 'r4sel' : 'r4acc',
    workers: 2,
    maxSteps: 3000,
    taskTimeoutMs: 1_800_000,
    record: 'actions',
    resamples: 200,
    r3: R3,
    config: phaseConfig ?? load(w, phase),
    seeds: SMALL,
    reportPath: join(root, 'reports', `${phase}.md`),
    ...over,
  };
}
function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<ValueValidateDeps> = {}): ValueValidateDeps {
  return { runTasks: pool, manifest, diff: 'diff --git a/x b/x\n', engine: { commit: ENGINE, dirty: false }, fingerprint, loadavg: () => [1.5, 1.25, 1], now: () => new Date('2026-11-26T10:00:00.000Z'), ...over };
}

/** The select phase: 16/1 is the cheapest of the qualifying configurations; 16/0 is cheaper still but loses 0.3. */
const SELECT_RATES: Rates = {
  ...SAME,
  cand: (s, o) => (s === 16 && o === 0 ? 0.2 : 0.5),
  ms: (spec) => (!isValue(spec) ? (spec.startsWith('mcts2+') ? 40_000 : 1000) : ({ '32-1': 30_000, '32-0': 25_000, '16-1': 20_000, '16-0': 10_000, '8-1': 21_000, '8-0': 22_000 } as Record<string, number>)[`${cfgOf(spec).sims}-${cfgOf(spec).opponentTurns}`]!),
};

const chosen = { sims: 16, opponentTurns: 1 };
const selectPaths = (): { validation: string; report: string } => ({ validation: join(outDir, 'validation.json'), report: join(root, 'reports', 'select.md') });
const readConfig = (w: World): Record<string, unknown> => JSON.parse(readFileSync(w.configPath, 'utf8')) as Record<string, unknown>;

describe('the select phase (VEX-004)', () => {
  it('[VEX-004] plays A0 and the 6 candidates, writes validation.json and the report, picks the cheapest qualifying arm and writes it into the config after the report', async () => {
    const w = world();
    const pool = stubPool(script(SELECT_RATES));
    const file = await runValueValidation(optionsOf(w, 'select'), depsOf(pool));
    expect(file).toMatchObject({ version: 1, mode: 'value', phase: 'select', outcome: 'chosen' });
    expect(file.choice!.kind).toBe('chosen');
    expect(file.chosen).toMatchObject({ sims: 16, opponentTurns: 1, decidedAt: '2026-11-26T10:00:00.000Z' });
    expect(file.chosen!.spec).toMatch(/^mcts2\+/);
    expect(cfgOf(file.chosen!.spec)).toEqual({ sims: 16, opponentTurns: 1 });
    expect(file.summary).toMatch(/chosen: sims 16, opponentTurns 1/);
    expect(pool.log.played).toHaveLength(7 * 56);
    expect(file.arms).toHaveLength(7);
    expect(file.arms.every((a) => a.games === 56)).toBe(true);
    expect(file.arms[0]).toMatchObject({ arm: 'a0', games: 56 });
    expect(file.arms[1]!.winRate).toBe(file.arms[0]!.winRate); // common random numbers: equal rates give equal outcomes
    expect(pool.log.opts[0]).toMatchObject({ maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', workers: 2 });
    const { validation, report } = selectPaths();
    expect(JSON.parse(readFileSync(validation, 'utf8'))).toMatchObject({ mode: 'value', phase: 'select', outcome: 'chosen' });
    expect(existsSync(report)).toBe(true);
    const cfg = readConfig(w);
    expect(cfg['chosen']).toEqual(file.chosen);
    expect(cfg).toMatchObject({ schema: 1, lambdas: [0.1, 1, 10], validationModulo: 5, modelPath: 'models/model.json', enginePin: ENGINE });
    expect(readdirSync(dirname(w.configPath)).filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(file.config).toMatchObject({ seedPrefix: 'r4sel', los: 'grid', maxSteps: 3000, taskTimeoutMs: 1_800_000 });
    expect(file.loadAverage).toEqual({ before: [1.5, 1.25, 1], after: [1.5, 1.25, 1] });
  });

  it('[VEX-004] the report names the grid, the arms table with Wilson intervals and costs, why each arm qualifies or not, the rule, the choice, the pin, the command, the load average and the seeds', async () => {
    const w = world();
    const file = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(script(SELECT_RATES))));
    const text = readFileSync(selectPaths().report, 'utf8');
    expect(text).toBe(renderValueReport(file));
    expect(text).toMatch(/Chosen configuration: sims 16, opponentTurns 1/);
    for (const c of valueGrid(32)) expect(text).toContain(`sims ${c.sims}, opponentTurns ${c.opponentTurns}`);
    expect(text).toMatch(/Wilson/);
    expect(text).toMatch(/median/i);
    expect(text).toMatch(/p90/);
    expect(text).toMatch(/qualifies/);
    expect(text).toMatch(/0\.03/);
    expect(text).toContain(ENGINE);
    expect(text).toContain(manifest.command);
    expect(text).toMatch(/load average/i);
    expect(text).toContain('r4sel-0');
    expect(text).toContain(w.modelHash);
  });

  it('[VEX-004] no configuration within 0.03 of A0 is "no configuration chosen": nothing is written into the config, the report says so', async () => {
    const w = world();
    const before = readFileSync(w.configPath, 'utf8');
    const file = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(script({ ...SELECT_RATES, cand: () => 0.2 }))));
    expect(file.outcome).toBe('none');
    expect(file.summary).toBe('no configuration chosen');
    expect(file.chosen).toBeUndefined();
    expect(readFileSync(w.configPath, 'utf8')).toBe(before);
    expect(readFileSync(selectPaths().report, 'utf8')).toMatch(/no configuration chosen/);
    expect(readFileSync(selectPaths().report, 'utf8')).toMatch(/stops/i);
  });

  it('[VEX-004] a failed game of A0 is a placeholder (a non-win without cost, the keys stay paired) and the result is "insufficient data (rerun the same --out)"; the rerun plays only that game and chooses', async () => {
    const w = world();
    const flaky = (failing: boolean): Script => script(SELECT_RATES, (g) => (failing && g.scenario === 'sk-s7' && g.seed === 'r4sel-0' && !g.mirror && g.attacker.startsWith('mcts2+') && !isValue(g.attacker) ? { fail: 'timeout' } : undefined));
    const first = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(flaky(true))));
    expect(first.outcome).toBe('insufficient data');
    expect(first.summary).toBe('insufficient data (rerun the same --out)');
    expect(first.arms[0]).toMatchObject({ arm: 'a0', games: 56, failed: 1 });
    expect(first.failures).toEqual([expect.objectContaining({ arm: 'a0', group: 'select', scenario: 'sk-s7', seed: 'r4sel-0', mirror: false, reason: 'timeout' })]);
    expect(readConfig(w)['chosen']).toBeUndefined();
    const pool2 = stubPool(flaky(false));
    const again = await runValueValidation(optionsOf(w, 'select'), depsOf(pool2, { manifest: { ...manifest, id: 'run-val-2' } }));
    expect(pool2.log.played).toHaveLength(1);
    expect(again.outcome).toBe('chosen');
    expect(again.failures).toEqual([]);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { previousRuns?: { id: string }[] };
    expect(run.previousRuns?.map((r) => r.id)).toEqual(['run-val-1']);
  });

  it('[VEX-004] a second run on the same --out plays no game at all (resumable); the result is the same', async () => {
    const w = world();
    const first = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(script(SELECT_RATES))));
    const pool2 = stubPool(script(SELECT_RATES));
    const second = await runValueValidation(optionsOf(w, 'select', { force: true }), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(0);
    expect(second.choice).toEqual(first.choice);
  });

  it('[VEX-004] the chosen configuration is written only after the report: when the report cannot be written, the config has no chosen', async () => {
    const w = world();
    mkdirSync(join(root, 'blocked'), { recursive: true });
    writeFileSync(join(root, 'blocked', 'file'), 'x');
    await expect(runValueValidation(optionsOf(w, 'select', { reportPath: join(root, 'blocked', 'file', 'r.md') }), depsOf(stubPool(script(SELECT_RATES))))).rejects.toThrow();
    expect(readConfig(w)['chosen']).toBeUndefined();
  });

  it('[VEX-004] an existing chosen is refused unless --force, before any game and before anything is written; --force replaces it', async () => {
    const w = world({ chosen: { sims: 4, opponentTurns: 0, spec: 'old', decidedAt: 'then' } });
    const pool = stubPool(script(SELECT_RATES));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/--force/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(join(outDir, 'run.json'))).toBe(false);
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
    expect(existsSync(selectPaths().report)).toBe(false);
    const file = await runValueValidation(optionsOf(w, 'select', { force: true }), depsOf(pool));
    expect(file.outcome).toBe('chosen');
    expect(readConfig(w)['chosen']).toMatchObject({ sims: 16, opponentTurns: 1 });
  });

  it('[VEX-004] the select phase carries the swallowed errors of every arm in its rows', async () => {
    const w = world();
    const file = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(script(SELECT_RATES, (g) => (isValue(g.attacker) && cfgOf(g.attacker).sims === 32 && cfgOf(g.attacker).opponentTurns === 1 ? { stats: { swallowedErrors: 1 } } : undefined)))));
    expect(file.arms.find((a) => a.label.includes('sims 32, opponentTurns 1'))!.swallowedErrors).toBe(56);
    expect(file.arms.find((a) => a.arm === 'a0')!.swallowedErrors).toBe(0);
  });
});

describe('fix round 1: incomplete select data and the engine diagnostics', () => {
  const isCand = (g: Game, sims: number, ot: number): boolean => isValue(g.attacker) && cfgOf(g.attacker).sims === sims && cfgOf(g.attacker).opponentTurns === ot;

  it('[VEX-004] a failed game of a CANDIDATE (the cheapest one) is "insufficient data": nothing is chosen, the config is untouched, the report names the arm; the rerun plays only that game and chooses the cheapest', async () => {
    const w = world();
    const before = readFileSync(w.configPath, 'utf8');
    const flaky = (on: boolean): Script => script(SELECT_RATES, (g) => (on && isCand(g, 16, 1) && g.scenario === 'sk-s7' && g.seed === 'r4sel-0' && !g.mirror ? { fail: 'crash' } : undefined));
    const first = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(flaky(true))));
    expect(first.outcome).toBe('insufficient data');
    expect(first.summary).toBe('insufficient data (rerun the same --out)');
    expect(first.choice!.kind).toBe('insufficient data');
    expect(first.chosen).toBeUndefined();
    expect(readFileSync(w.configPath, 'utf8')).toBe(before);
    expect(first.failures).toEqual([expect.objectContaining({ arm: 's16o1', group: 'select', reason: 'crash' })]);
    const text = readFileSync(selectPaths().report, 'utf8');
    expect(text).toMatch(/insufficient data \(rerun the same --out\)/);
    expect(text).toMatch(/sims 16, opponentTurns 1[^\n]*1 failed game/);
    expect(text).not.toMatch(/Chosen configuration/);
    const pool2 = stubPool(flaky(false));
    const again = await runValueValidation(optionsOf(w, 'select'), depsOf(pool2, { manifest: { ...manifest, id: 'run-val-2' } }));
    expect(pool2.log.played).toHaveLength(1);
    expect(again.outcome).toBe('chosen');
    expect(again.chosen).toMatchObject({ sims: 16, opponentTurns: 1 });
    expect(readConfig(w)['chosen']).toMatchObject({ sims: 16, opponentTurns: 1 });
  });

  it('[VEX-004] a CAPPED game of a candidate stays an exclusion with a reason (deterministic): the next cheapest qualifier is chosen', async () => {
    const w = world();
    const file = await runValueValidation(optionsOf(w, 'select'), depsOf(stubPool(script(SELECT_RATES, (g) => (isCand(g, 16, 1) && g.scenario === 'sk-s7' && g.seed === 'r4sel-0' && !g.mirror ? { capped: true } : undefined)))));
    expect(file.outcome).toBe('chosen');
    expect(file.chosen).toMatchObject({ sims: 8, opponentTurns: 1 });
    expect(file.choice!.table.find((r) => r.arm === 'sims 16, opponentTurns 1')!.reason).toMatch(/capped/);
  });

  it('[VEX-005] the engine diagnostics (dispatchErrors, outcomeThrows) of ANY game of ANY arm are swallowed errors: they are persisted in diagnostics.jsonl, feed VC6, are split from the searchStats in validation.json and the report, and reject', async () => {
    const w = world({ chosen });
    const diag = (on: boolean): Script => script(SAME, (g) => (on && g.attacker === 'heuristic2' && g.defender === 'pass' && g.scenario === 'sk-s7' && g.seed === 'r4acc-1' && !g.mirror ? { diag: { dispatchErrors: 2, outcomeThrows: 1 } } : undefined));
    const file = await runValueValidation(optionsOf(w, 'accept'), depsOf(stubPool(diag(true))));
    expect(file.decision!.vc6.swallowedErrors).toBe(3);
    expect(file.decision!.vc6.verdict).toBe('fail');
    expect(file.outcome).toBe('rejected');
    expect(file.integrity).toEqual({ searchStats: 0, dispatchErrors: 2, outcomeThrows: 1, total: 3 });
    const lines = readFileSync(join(outDir, 'diagnostics.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([{ key: expect.any(String), dispatchErrors: 2, outcomeThrows: 1 }]);
    const text = readFileSync(join(root, 'reports', 'accept.md'), 'utf8');
    expect(text).toMatch(/searchStats[^\n]*0[^\n]*dispatch[^\n]*2[^\n]*outcome[^\n]*1/i);
    // a rerun reads them back from the file (the game is not played again)
    const pool2 = stubPool(diag(false));
    const again = await runValueValidation(optionsOf(w, 'accept'), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.integrity.total).toBe(3);
    expect(again.outcome).toBe('rejected');
  });

  it('[VEX-005] searchStats and engine diagnostics add up in the total, and the select phase reports them too', async () => {
    const w = world({ chosen });
    const file = await runValueValidation(optionsOf(w, 'accept'), depsOf(stubPool(script(SAME, (g) => (g.scenario === 'lma-8' && g.attacker.startsWith('mcts2+') && !isValue(g.attacker) ? { stats: { swallowedErrors: 1 }, diag: { dispatchErrors: 1, outcomeThrows: 0 } } : undefined)))));
    expect(file.integrity).toEqual({ searchStats: 20, dispatchErrors: 20, outcomeThrows: 0, total: 40 });
    expect(file.decision!.vc6.swallowedErrors).toBe(40);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'value-run-'));
    outDir = join(root, 'out');
    const sel = await runValueValidation(optionsOf(world(), 'select'), depsOf(stubPool(script(SELECT_RATES, (g) => (g.scenario === 'sk-s7' && g.seed === 'r4sel-0' ? { diag: { dispatchErrors: 0, outcomeThrows: 1 } } : undefined)))));
    expect(sel.integrity.outcomeThrows).toBeGreaterThan(0);
    expect(sel.integrity.total).toBe(sel.integrity.outcomeThrows);
    expect(readFileSync(selectPaths().report, 'utf8')).toMatch(/outcomeThrows|outcome throws/i);
  });
});

describe('refusals before any game (the run function)', () => {
  const attempts: [string, (w: World) => { o?: Partial<ValueValidateOptions>; d?: Partial<ValueValidateDeps> }, RegExp][] = [
    ['select with r4acc', () => ({ o: { prefix: 'r4acc' } }), /accept phase/],
    ['select with sval', () => ({ o: { prefix: 'sval' } }), /r4sel/],
    ['timeout 300000', () => ({ o: { taskTimeoutMs: 300_000 } }), /300000/],
    ['timeout 120000', () => ({ o: { taskTimeoutMs: 120_000 } }), /300000/],
    ['another engine commit', () => ({ d: { engine: { commit: 'b'.repeat(40), dirty: false } } }), /pin/],
    ['a dirty engine', () => ({ d: { engine: { commit: ENGINE, dirty: true } } }), /dirty/],
    ['no engine commit', () => ({ d: { engine: { commit: null, dirty: false } } }), /commit/],
    ['a config pin that is not the R3 pin', () => ({ o: { r3: { ...R3, enginePin: 'c'.repeat(40) } } }), /pin/],
    ['a candidate that resolves like A0', () => ({ d: { fingerprint: (s: string) => (isValue(s) ? fingerprint(`mcts2+${Buffer.from('{"sims":32}').toString('base64url')}`) : fingerprint(s)) } }), /A0/],
    ['a candidate that resolves to the default', () => ({ d: { fingerprint: (s: string) => (isValue(s) ? 'heuristic2@2.1#default' : fingerprint(s)) } }), /default/],
  ];
  it.each(attempts)('[VEX-001] %s: refused, nothing played or written', async (_name, make, pattern) => {
    const w = world();
    const { o = {}, d = {} } = make(w);
    const pool = stubPool(script(SELECT_RATES));
    await expect(runValueValidation(optionsOf(w, 'select', o), depsOf(pool, d))).rejects.toThrow(pattern);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(outDir)).toBe(false);
    expect(existsSync(selectPaths().report)).toBe(false);
  });

  it('[VEX-001] an --out that holds the other phase\'s result (validation.json or run.json) is refused; so is one played with another engine, --max-steps or --record', async () => {
    const w = world();
    mkdirSync(outDir, { recursive: true });
    const pool = stubPool(script(SELECT_RATES));
    writeFileSync(join(outDir, 'validation.json'), JSON.stringify({ version: 1, mode: 'value', phase: 'accept' }));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/accept phase/);
    rmSync(join(outDir, 'validation.json'));
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, params: { phase: 'accept', maxSteps: 3000, record: 'actions' } }));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/accept phase/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, engineGit: { ...manifest.engineGit, commit: 'old' } }));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/another engine/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, params: { maxSteps: 6000, record: 'actions' } }));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/--max-steps/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, params: { maxSteps: 3000, record: 'trajectory' } }));
    await expect(runValueValidation(optionsOf(w, 'select'), depsOf(pool))).rejects.toThrow(/--record/);
    expect(pool.log.calls).toHaveLength(0);
  });

  it('[VEX-004] the accept phase refuses a config without chosen before any game', async () => {
    const w = world();
    const pool = stubPool(script(SAME));
    await expect(runValueValidation(optionsOf(w, 'accept', {}, load(w, 'select')), depsOf(pool))).rejects.toThrow(/select phase first/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(outDir)).toBe(false);
  });
});

describe('the accept phase (VEX-005, VEX-006)', () => {
  const accept = (rates: Rates, over: (g: Game) => Play | undefined = () => undefined, options: Partial<ValueValidateOptions> = {}): Promise<{ file: ValueValidationFile; pool: ReturnType<typeof stubPool>; w: World }> => {
    const w = world({ chosen });
    const pool = stubPool(script(rates, over));
    return runValueValidation(optionsOf(w, 'accept', options), depsOf(pool)).then((file) => ({ file, pool, w }));
  };

  it('[VEX-005] a candidate as strong as A0 at a quarter of its cost is accepted: the report names the full spec, the model hash and the parameter hash, and every check', async () => {
    const { file, pool, w } = await accept({ ...SAME, h2Sv1: 0.3, a0: 0.5, cand: () => 0.5 });
    expect(file.outcome).toBe('accepted');
    expect(file.decision!.verdict).toBe('accepted');
    expect(file.decision!.vc2.ratio).toBeCloseTo(0.25, 5);
    expect(file.decision!.deliveryEligible).toBe(true);
    expect(file.candidate!.spec).toMatch(/^mcts2\+/);
    expect(cfgOf(file.candidate!.spec)).toEqual(chosen);
    expect(file.candidate!.modelHash).toBe(w.modelHash);
    expect(file.candidate!.paramsHash).toBe(file.candidate!.fingerprint.slice(file.candidate!.fingerprint.lastIndexOf('#') + 1));
    expect(file.canaries).toMatchObject({ scenarios: searchCanaries() });
    expect(file.canaries.source).toMatch(/survey/);
    expect(pool.log.played).toHaveLength(1400 * 0 + (10 * 14 * 2) * 3 /* sv1: cand, a0, h2 */ + (10 * 14 * 2) * 2 /* pass: cand, h2 */ + (2 * 14 * 2) /* def: cand; the h2 def games are sv1 games */);
    const text = readFileSync(join(root, 'reports', 'accept.md'), 'utf8');
    expect(text).toBe(renderValueReport(file));
    expect(text.split('\n').find((l) => l.trim().length > 0 && !l.startsWith('#'))).toMatch(/accepted/i);
    expect(text).toContain(file.candidate!.spec);
    expect(text).toContain(w.modelHash);
    expect(text).toContain(file.candidate!.paramsHash);
    for (const id of ['VC1', 'VC2', 'VC3', 'VC4', 'VC5', 'VC6']) expect(text).toContain(id);
    expect(text).toMatch(/PASS/);
    expect(text).toMatch(/\(scenario, seed\) clusters/);
    expect(text).toMatch(/gain over the default H2 attacker/i);
    expect(text).toMatch(/delivery/i);
    for (const c of searchCanaries()) expect(text).toContain(c);
    expect(text).toContain(ENGINE);
    expect(text).toMatch(/load average/i);
    expect(text).toMatch(/swallowed/i);
    expect(readConfig(w)['chosen']).toEqual(chosen); // the accept phase never touches the config
  });

  it('[VEX-005] median core-seconds at 70% of A0\'s: rejected on cost, the report says "no accepted improvement" with the numbers and names no accepted spec', async () => {
    const { file } = await accept({ ...SAME, ms: (s) => (isValue(s) ? 28_000 : s.startsWith('mcts2+') ? 40_000 : 1000) });
    expect(file.outcome).toBe('rejected');
    expect(file.decision!.vc2.verdict).toBe('fail');
    const text = readFileSync(join(root, 'reports', 'accept.md'), 'utf8');
    expect(text).toMatch(/no accepted improvement/);
    expect(text).toMatch(/0\.7/);
    expect(text).not.toMatch(/Accepted:/);
    expect(text).toMatch(/not accepted/i);
  });

  it('[VEX-005] a candidate that wins 0.3 fewer games than A0 is rejected on VC1', async () => {
    const { file } = await accept({ ...SAME, cand: () => 0.2 });
    expect(file.outcome).toBe('rejected');
    expect(file.decision!.vc1.verdict).toBe('fail');
  });

  it('[VEX-005] a failed game of any arm is a placeholder: "insufficient data (rerun the same --out)", VC6 fails, the denominators and the pairing stay; the rerun plays only that game', async () => {
    const w = world({ chosen });
    const failing = (on: boolean): Script => script(SAME, (g) => (on && g.scenario === 'sk-s7' && g.seed === 'r4acc-3' && g.attacker === 'heuristic2' && g.defender === 'pass' ? { fail: 'crash' } : undefined));
    const first = await runValueValidation(optionsOf(w, 'accept'), depsOf(stubPool(failing(true))));
    expect(first.outcome).toBe('insufficient data');
    expect(first.summary).toBe('insufficient data (rerun the same --out)');
    expect(first.decision!.vc6.verdict).toBe('fail');
    expect(first.arms.find((a) => a.group === 'pass' && a.arm === 'h2')).toMatchObject({ games: 280, failed: 2 });
    expect(first.failures.map((f) => [f.arm, f.group, f.reason])).toEqual([['h2', 'pass', 'crash'], ['h2', 'pass', 'crash']]);
    expect(readFileSync(join(root, 'reports', 'accept.md'), 'utf8')).toMatch(/insufficient data \(rerun the same --out\)/);
    const pool2 = stubPool(failing(false));
    const again = await runValueValidation(optionsOf(w, 'accept'), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(2);
    expect(again.outcome).toBe('accepted');
  });

  it('[VEX-005] a capped candidate game is "rejected", a capped game of A0 is "insufficient data"', async () => {
    const cand = await accept(SAME, (g) => (isValue(g.attacker) && g.defender === 'pass' && g.scenario === 'sk-s7' && g.seed === 'r4acc-0' ? { capped: true } : undefined));
    expect(cand.file.outcome).toBe('rejected');
    expect(cand.file.arms.find((a) => a.group === 'pass' && a.arm === 'candidate')!.capped).toBe(2);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'value-run-'));
    outDir = join(root, 'out');
    const a0 = await accept(SAME, (g) => (g.attacker.startsWith('mcts2+') && !isValue(g.attacker) && g.scenario === 'sk-s7' && g.seed === 'r4acc-0' ? { capped: true } : undefined));
    expect(a0.file.outcome).toBe('insufficient data');
  });

  it('[VEX-005] swallowed errors are the sum of the searchStats of the candidate and of A0 over all their games, and any of them rejects', async () => {
    const { file } = await accept(SAME, (g) => {
      if (isValue(g.attacker) && g.defender === 'pass' && g.scenario === 'sk-s7' && g.seed === 'r4acc-1') return { stats: { swallowedErrors: 2 } };
      if (g.attacker.startsWith('mcts2+') && !isValue(g.attacker) && g.scenario === 'lma-8') return { stats: { swallowedErrors: 1 } };
      if (isValue(g.defender)) return g.scenario === 'sk-s7' ? { stats: { swallowedErrors: 3 } } : undefined;
      return undefined;
    });
    // candidate: pass sk-s7 seed 1 (2 games) x 2; A0: lma-8, 10 seeds x 2 x 1; candidate as defender: sk-s7, 2 seeds x 2 x 3
    expect(file.decision!.vc6.swallowedErrors).toBe(4 + 20 + 12);
    expect(file.outcome).toBe('rejected');
    expect(file.candidate!.searchStats.swallowedErrors).toBeGreaterThan(0);
  });

  it('[VEX-006] the gain over the default H2 attacker is reported whatever the verdict, and a cheaper search that is no better is not eligible for delivery', async () => {
    const { file } = await accept({ ...SAME, h2Sv1: 0.5, a0: 0.5, cand: () => 0.5 });
    expect(file.outcome).toBe('accepted');
    expect(file.decision!.deliveryEligible).toBe(false);
    const text = readFileSync(join(root, 'reports', 'accept.md'), 'utf8');
    expect(text).toMatch(/not better than plain Heuristic 2/);
    const rejected = await (async () => {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), 'value-run-'));
      outDir = join(root, 'out');
      return accept({ ...SAME, ms: () => 20_000 });
    })();
    expect(rejected.file.outcome).toBe('rejected');
    expect(readFileSync(join(root, 'reports', 'accept.md'), 'utf8')).toMatch(/gain/i);
    expect(rejected.file.decision!.gainOverH2.games).toBe(280);
  });

  it('[VEX-005] the SV1 per-scenario table lists the wins of the candidate, A0 and the default H2 for each of the 14 scenarios, and the arms carry median, p90 and totals per group', async () => {
    const { file } = await accept(SAME);
    expect(file.sv1Scenarios).toHaveLength(14);
    expect(file.sv1Scenarios[0]).toMatchObject({ games: 20 });
    expect(file.sv1Scenarios.reduce((n, r) => n + r.candidateWins, 0)).toBe(file.arms.find((a) => a.group === 'sv1' && a.arm === 'candidate')!.wins);
    const row = file.arms.find((a) => a.group === 'sv1' && a.arm === 'a0')!;
    expect(row).toMatchObject({ median: 40, p90: 40, games: 280 });
    expect(file.arms.map((a) => `${a.group}.${a.arm}`)).toEqual(['sv1.candidate', 'sv1.a0', 'sv1.h2', 'pass.candidate', 'pass.h2', 'def.candidate', 'def.h2']);
    const text = readFileSync(join(root, 'reports', 'accept.md'), 'utf8');
    expect(text).toMatch(/SV1 per scenario/);
    expect(text).toMatch(/Total core-s/);
  });
});

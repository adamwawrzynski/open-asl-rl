import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunManifest } from '../src/provenance';
import { searchCanaries } from '../src/validate/search-plan';
import type { SearchConfig } from '../src/validate/search-run';
import {
  ImitationValidationRefusal,
  loadImitationAcceptConfig,
  runImitationValidation,
  type ImitationAcceptConfig,
  type ImitationValidateDeps,
  type ImitationValidateOptions,
} from '../src/validate/imitation-run';
import { renderImitationReport } from '../src/validate/imitation-report';
import { stubPool, type Game, type Play, type Script } from './fixtures/search-world';
import { DATASET_HASH, PIN, SAME, TEACHER, acceptWorld, isStudentSpec, script, studentSpec, type AcceptWorld, type AcceptWorldOptions, type Rates } from './fixtures/imitation-validate';

let root: string;
let outDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ime-accept-run-'));
  outDir = join(root, 'out');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// thousands of stub games in a full-size run: a loaded machine needs more than the default 5 s
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const manifest: RunManifest = {
  id: 'run-ime-1',
  command: 'pnpm arena validate --mode imitation --out out',
  argv: ['validate', '--mode', 'imitation', '--out', 'out'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-26T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r5-imitation', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};

const R3: SearchConfig = { file: '/work/experiments/r3-search.json', primaryBudget: 16, grid: [8, 16, 32], enginePin: PIN, p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210 } };

function load(w: AcceptWorld, over: Partial<{ r3: SearchConfig; engine: { commit: string | null; dirty: boolean }; r4Path: string }> = {}): ImitationAcceptConfig {
  return loadImitationAcceptConfig(w.configPath, { r3: R3, repoRoot: w.root, r4Path: w.r4Path, ...over });
}
const make = (o: AcceptWorldOptions = {}): AcceptWorld => acceptWorld(root, o);

describe('IME-004 the experiment config of the acceptance run', () => {
  it('[IME-004] reads the frozen teacher, the student (model resolved against the repo root, loaded, hash and dataset hash checked) and the gate record', () => {
    const w = make();
    const c = load(w);
    expect(c).toMatchObject({ file: w.configPath, enginePin: PIN, teacher: TEACHER });
    expect(c.student).toMatchObject({ modelPath: 'models/model.json', modelFile: w.modelFile, modelHash: w.modelHash, datasetHash: DATASET_HASH });
    expect(c.gate).toMatchObject({ file: w.gatePath, decision: 'pass', modelHash: w.modelHash, datasetHash: DATASET_HASH });
  });

  it('[IME-004] a missing or invalid config, and a config without the frozen teacher (named) are refused', () => {
    expect(() => loadImitationAcceptConfig(join(root, 'nope.json'), { r3: R3, repoRoot: root })).toThrow(/nope\.json/);
    writeFileSync(join(root, 'bad.json'), '{ nope');
    expect(() => loadImitationAcceptConfig(join(root, 'bad.json'), { r3: R3, repoRoot: root })).toThrow(/JSON/);
    expect(() => load(make({ config: { teacher: undefined } }))).toThrow(/teacher/);
  });

  it('[IME-004] an unfrozen config, without the student or with a student field missing, is refused and names the field', () => {
    expect(() => load(make({ config: { student: undefined } }))).toThrow(/student/);
    for (const field of ['modelPath', 'modelHash', 'datasetHash', 'gateRecord']) {
      expect(() => load(make({ student: { [field]: undefined } })), field).toThrow(new RegExp(`student\\.${field}`));
    }
    expect(() => load(make({ student: { modelHash: 7 } }))).toThrow(/student\.modelHash/);
  });

  it('[IME-004] the model must be at the declared path and load: a missing file (the path named) and a file that is not a model are refused', () => {
    expect(() => load(make({ noModel: true }))).toThrow(/models\/model\.json/);
    const w = make();
    writeFileSync(w.modelFile, JSON.stringify({ schema: 2 }));
    expect(() => load(w)).toThrow(/model/);
  });

  it('[IME-004] a model whose hash is not the config\'s is refused with both hashes named', () => {
    const w = make({ student: { modelHash: 'f'.repeat(64) } });
    expect(() => load(w)).toThrow(new RegExp(`${'f'.repeat(64)}`));
    expect(() => load(w)).toThrow(new RegExp(w.modelHash));
  });

  it('[IME-004] a dataset hash that is not the model\'s provenance dataset hash is refused with both named', () => {
    const w = make({ student: { datasetHash: 'a'.repeat(64) } });
    expect(() => load(w)).toThrow(new RegExp('a'.repeat(64)));
    expect(() => load(w)).toThrow(new RegExp(DATASET_HASH));
  });

  it('[IME-004] the engine pin must equal the pin of the R3 config (both named); it must also equal R4\'s when that file exists; an R4 file without a pin or no R4 file is fine', () => {
    const a = make({ config: { enginePin: 'a'.repeat(40) } });
    expect(() => load(a)).toThrow(new RegExp(`${'a'.repeat(40)}.*${PIN}|${PIN}.*${'a'.repeat(40)}`));
    expect(() => load(make({ r4: { enginePin: 'b'.repeat(40) } }))).toThrow(new RegExp('b'.repeat(40)));
    expect(() => load(make({ r4: { enginePin: PIN } }))).not.toThrow();
    expect(() => load(make({ r4: '{"schema":1}' }))).not.toThrow();
    expect(() => load(make())).not.toThrow();
    expect(() => load(make({ r4: '{ nope' }))).toThrow(/r4-value\.json/);
  });

  it('[IME-004] the running engine must be that clean commit (a wrong, dirty or unknown commit is refused)', () => {
    const w = make();
    expect(() => load(w, { engine: { commit: PIN, dirty: false } })).not.toThrow();
    expect(() => load(w, { engine: { commit: 'b'.repeat(40), dirty: false } })).toThrow(/pin/);
    expect(() => load(w, { engine: { commit: PIN, dirty: true } })).toThrow(/dirty/);
    expect(() => load(w, { engine: { commit: null, dirty: false } })).toThrow(/commit/);
  });

  it('[IME-004] each hash check stands alone: a config AND a gate record that both carry the wrong model hash (or dataset hash) are still refused, by the model itself', () => {
    const rewriteGate = (w: AcceptWorld, patch: (g: { model: Record<string, unknown>; dataset: Record<string, unknown> }) => void): void => {
      const g = JSON.parse(readFileSync(w.gatePath, 'utf8')) as { model: Record<string, unknown>; dataset: Record<string, unknown> };
      patch(g);
      writeFileSync(w.gatePath, JSON.stringify(g));
    };
    const a = make({ student: { modelHash: 'f'.repeat(64) } });
    rewriteGate(a, (g) => (g.model['hash'] = 'f'.repeat(64)));
    expect(() => load(a)).toThrow(/has hash/);
    const b = make({ student: { datasetHash: 'a'.repeat(64) } });
    rewriteGate(b, (g) => (g.dataset['hash'] = 'a'.repeat(64)));
    expect(() => load(b)).toThrow(/was trained on the dataset/);
    // and the gate record alone with another model hash (the config and the model agree)
    const c = make();
    rewriteGate(c, (g) => (g.model['hash'] = 'c'.repeat(64)));
    expect(() => load(c)).toThrow(/not the gate of this model/);
  });

  it('[IME-004] the gate record must exist, be a gate record and say pass: a missing one, a failing one (its decision named) and a malformed one are refused', () => {
    expect(() => load(make({ gate: null }))).toThrow(/gate/);
    expect(() => load(make({ gate: { decision: 'fail: not better than baseline', pass: false } }))).toThrow(/fail: not better than baseline/);
    expect(() => load(make({ gate: { pass: false } }))).toThrow(/pass/);
    expect(() => load(make({ gate: { decision: 'fail: top-3 too low' } }))).toThrow(/fail: top-3 too low/);
    const w = make();
    writeFileSync(w.gatePath, '{ nope');
    expect(() => load(w)).toThrow(/JSON/);
    expect(() => load(make({ gate: { schema: 2 } }))).toThrow(/schema/);
  });

  it('[IME-004] the gate record must be the one of this model and dataset: another model hash, another dataset hash and another model file are refused', () => {
    expect(() => load(make({ gate: { model: { path: 'x', hash: 'c'.repeat(64), fileSha256: 'x', datasetHash: DATASET_HASH } } }))).toThrow(/gate/);
    expect(() => load(make({ gate: { dataset: { path: 'x', hash: 'e'.repeat(64), engineCommit: PIN } } }))).toThrow(new RegExp('e'.repeat(64)));
    const w = make();
    const gate = JSON.parse(readFileSync(w.gatePath, 'utf8')) as { model: { fileSha256: string } };
    gate.model.fileSha256 = createHash('sha256').update('another file').digest('hex');
    writeFileSync(w.gatePath, JSON.stringify(gate));
    expect(() => load(w)).toThrow(/sha256|file/);
  });
});

// ---- the scripted world of the fake runner

const fingerprint = (spec: string): string =>
  spec === 'heuristic2' ? 'heuristic2@2.1#default' : spec === 'pass' ? 'pass@1#pass' : `${spec.slice(0, spec.indexOf('+') === -1 ? spec.length : spec.indexOf('+'))}@1#${createHash('sha1').update(spec).digest('hex').slice(0, 12)}`;

const SMALL = { att: 10, pass: 3, def: 3 };

function optionsOf(w: AcceptWorld, over: Partial<ImitationValidateOptions> = {}, config?: ImitationAcceptConfig): ImitationValidateOptions {
  return {
    outDir,
    prefix: 'r5acc',
    workers: 2,
    maxSteps: 3000,
    taskTimeoutMs: 1_800_000,
    record: 'actions',
    resamples: 200,
    r3: R3,
    config: config ?? load(w),
    seeds: SMALL,
    reportPath: join(root, 'reports', 'validation.md'),
    ...over,
  };
}
function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<ImitationValidateDeps> = {}): ImitationValidateDeps {
  return { runTasks: pool, manifest, diff: 'diff --git a/x b/x\n', engine: { commit: PIN, dirty: false }, fingerprint, loadavg: () => [1.5, 1.25, 1], now: () => new Date('2026-11-26T10:00:00.000Z'), ...over };
}
const validationPath = (): string => join(outDir, 'validation.json');
const reportPath = (): string => join(root, 'reports', 'validation.md');
const isStudentGame = (g: Game): boolean => isStudentSpec(g.attacker) || isStudentSpec(g.defender);
const GAMES = 3 * 280 + 2 * 84 + 2 * 84 - 84; // 3 groups of arms; the default H2 DEF games are its ATT games

describe('IME-004 the run with a fake runner', () => {
  it('[IME-004] plays every game of the plan once through the pool, writes validation.json and the report, and is accepted when the student keeps up with the teacher', async () => {
    const w = make();
    const pool = stubPool(script(SAME));
    const file = await runImitationValidation(optionsOf(w), depsOf(pool));
    expect(file).toMatchObject({ version: 1, mode: 'imitation', outcome: 'accepted', summary: 'accepted' });
    expect(file.decision.verdict).toBe('accepted');
    expect(pool.log.played).toHaveLength(GAMES);
    expect(file.plan).toMatchObject({ totalGames: GAMES, perGroup: { att: 280, pass: 84, def: 84 } });
    expect(file.arms).toHaveLength(7);
    expect(file.arms.map((a) => `${a.group}.${a.arm}`)).toEqual(['att.student', 'att.h2', 'att.teacher', 'pass.student', 'pass.h2', 'def.student', 'def.h2']);
    expect(pool.log.opts[0]).toMatchObject({ maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', workers: 2 });
    expect(JSON.parse(readFileSync(validationPath(), 'utf8'))).toMatchObject({ mode: 'imitation', outcome: 'accepted' });
    expect(existsSync(reportPath())).toBe(true);
    expect(file.config).toMatchObject({ seedPrefix: 'r5acc', los: 'grid', maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions' });
    expect(file.loadAverage).toEqual({ before: [1.5, 1.25, 1], after: [1.5, 1.25, 1] });
    expect(file.engine).toEqual({ commit: PIN, pin: PIN });
  });

  it('[IME-004] the student arm\'s numbers: win rate, median core-seconds and the games of the teacher in ATT only', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const row = (id: string) => file.arms.find((a) => `${a.group}.${a.arm}` === id)!;
    expect(row('att.student')).toMatchObject({ games: 280, median: 0.5, kind: 'student' });
    expect(row('att.teacher')).toMatchObject({ games: 280, median: 40 });
    expect(row('att.h2').median).toBe(1);
    expect(row('att.student').winRate).toBeGreaterThan(row('att.h2').winRate);
    expect(file.decision.pc3).toMatchObject({ verdict: 'pass', reference: 'teacher' });
    expect(file.decision.gainOverH2.gain).toBeGreaterThan(0);
  });

  it('[IME-004] the full student spec, the model hash, the dataset hash and the parameter hash are in the file, with the teacher and the gate', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const spec = studentSpec(w.modelFile);
    expect(file.student).toMatchObject({ spec, modelHash: w.modelHash, datasetHash: DATASET_HASH, modelPath: 'models/model.json', modelFile: w.modelFile });
    expect(file.student.fingerprint).toBe(fingerprint(spec));
    expect(file.student.paramsHash).toBe(fingerprint(spec).slice(fingerprint(spec).lastIndexOf('#') + 1));
    expect(file.teacher).toMatchObject({ id: 'mcts2', spec: TEACHER.spec, kind: 'search', source: TEACHER.source });
    expect(file.config.gateRecord).toMatchObject({ file: w.gatePath, decision: 'pass' });
    expect(file.config.r3Config).toMatchObject({ primaryBudget: 16, enginePin: PIN });
    expect(file.canaries).toMatchObject({ scenarios: searchCanaries() });
  });

  it('[IME-004] the games are planned with the student spec on the student seat and the same seeds in every arm; each game is played once', async () => {
    const w = make();
    const pool = stubPool(script(SAME));
    await runImitationValidation(optionsOf(w), depsOf(pool));
    const tasks = pool.log.calls[0]!;
    expect(tasks).toHaveLength(GAMES);
    expect(new Set(tasks.map((t) => t.seed.split('-')[0]))).toEqual(new Set(['r5acc']));
    expect(tasks.filter((t) => Object.values(t.bots).includes(studentSpec(w.modelFile))).length).toBe(280 + 84 + 84);
    expect(tasks.filter((t) => Object.values(t.bots).includes(TEACHER.spec))).toHaveLength(280);
  });

  it('[IME-004] provenance: run.json holds the command, the commits, the mode and the parameters, and the local diff is stored beside the games', async () => {
    const w = make();
    await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest;
    expect(run).toMatchObject({ id: 'run-ime-1', command: manifest.command, git: { commit: 'cafe123', dirty: true }, engineGit: { commit: PIN } });
    expect(run.params).toMatchObject({ mode: 'imitation', maxSteps: 3000, record: 'actions', seedPrefix: 'r5acc', teacher: TEACHER.spec, studentSpec: studentSpec(w.modelFile), modelHash: w.modelHash, modelFile: w.modelFile, datasetHash: DATASET_HASH });
    expect(readFileSync(join(outDir, 'diffs', 'dddd.patch'), 'utf8')).toBe('diff --git a/x b/x\n');
  });

  it('[IME-004] resumable: a second run on the same --out plays no game at all and gives the same decision', async () => {
    const w = make();
    const first = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const pool2 = stubPool(script(SAME));
    const second = await runImitationValidation(optionsOf(w), depsOf(pool2, { manifest: { ...manifest, id: 'run-ime-2' } }));
    expect(pool2.log.played).toHaveLength(0);
    expect(second.decision).toEqual(first.decision);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { previousRuns?: { id: string }[] };
    expect(run.previousRuns?.map((r) => r.id)).toEqual(['run-ime-1']);
  });

  it('[IME-004] a failed game is a placeholder (a non-win without cost, the keys stay paired) and the result is "insufficient data (rerun the same --out)"; the rerun plays only that game', async () => {
    const w = make();
    const flaky = (on: boolean): Script => script(SAME, (g) => (on && g.scenario === 'sk-s7' && g.seed === 'r5acc-0' && !g.mirror && g.attacker === TEACHER.spec ? { fail: 'timeout' } : undefined));
    const first = await runImitationValidation(optionsOf(w), depsOf(stubPool(flaky(true))));
    expect(first.outcome).toBe('insufficient data');
    expect(first.summary).toBe('insufficient data (rerun the same --out)');
    expect(first.arms.find((a) => a.arm === 'teacher')).toMatchObject({ games: 280, failed: 1 });
    expect(first.failures).toEqual([expect.objectContaining({ arm: 'teacher', group: 'att', scenario: 'sk-s7', seed: 'r5acc-0', mirror: false, reason: 'timeout' })]);
    expect(readFileSync(reportPath(), 'utf8')).toMatch(/insufficient data \(rerun the same --out\)/);
    const pool2 = stubPool(flaky(false));
    const again = await runImitationValidation(optionsOf(w), depsOf(pool2, { manifest: { ...manifest, id: 'run-ime-2' } }));
    expect(pool2.log.played).toHaveLength(1);
    expect(again.outcome).toBe('accepted');
    expect(again.failures).toEqual([]);
  });

  it('[IME-004] a failed game of the student is insufficient data and PC6 fails; a capped game of the student is rejected', async () => {
    const w = make();
    const failed = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME, (g) => (isStudentSpec(g.attacker) && g.seed === 'r5acc-0' && g.scenario === 'sk-s7' && !g.mirror && g.defender === 'pass' ? { fail: 'crash' } : undefined)))));
    expect(failed.outcome).toBe('insufficient data');
    expect(failed.decision.pc6.verdict).toBe('fail');
    rmSync(outDir, { recursive: true, force: true });
    const capped = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME, (g) => (isStudentSpec(g.attacker) && g.seed === 'r5acc-0' && g.scenario === 'sk-s7' && !g.mirror && g.defender === 'pass' ? { capped: true } : undefined)))));
    expect(capped.outcome).toBe('rejected');
    expect(capped.summary).toBe('no accepted improvement');
    expect(capped.arms.find((a) => a.group === 'pass' && a.arm === 'student')).toMatchObject({ capped: 1 });
    expect(readFileSync(reportPath(), 'utf8')).toMatch(/no accepted improvement/);
  });

  it('[IME-004] both a capped student game and a failed game of another arm: rejected', async () => {
    const w = make();
    const both = script(SAME, (g) => (g.seed === 'r5acc-0' && g.scenario === 'sk-s7' && !g.mirror && g.attacker === TEACHER.spec ? { fail: 'error' } : isStudentSpec(g.attacker) && g.seed === 'r5acc-0' && g.scenario === 'sk-s7' && !g.mirror && g.defender === 'pass' ? { capped: true } : undefined));
    expect((await runImitationValidation(optionsOf(w), depsOf(stubPool(both)))).outcome).toBe('rejected');
  });

  it('[IME-004] PC6 reads the student seat\'s fall-backs, its swallowed errors and the engine\'s rejections of the student\'s games, each rejecting alone', async () => {
    const w = make();
    const only = (play: Play) => script(SAME, (g) => (isStudentGame(g) && g.seed === 'r5acc-0' && g.scenario === 'sk-s7' && !g.mirror && g.defender === 'heuristic2' ? play : undefined));
    for (const [name, play, key] of [
      ['fallbacks', { stats: { fallbacks: 2 } }, 'fallbacks'],
      ['swallowed errors', { stats: { swallowedErrors: 3 } }, 'swallowedErrors'],
      ['engine rejections', { diag: { dispatchErrors: 1 } }, 'engineRejections'],
      ['outcome throws (a swallowed error)', { diag: { outcomeThrows: 1 } }, 'swallowedErrors'],
    ] as const) {
      rmSync(outDir, { recursive: true, force: true });
      const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(only(play))));
      expect(file.outcome, name).toBe('rejected');
      expect(file.decision.pc6, name).toMatchObject({ verdict: 'fail' });
      expect(file.decision.pc6[key], name).toBeGreaterThan(0);
      expect(file.integrity.student[key], name).toBeGreaterThan(0);
    }
  });

  it('[IME-004] a fall-back or swallowed error of the TEACHER (a search bot that reports statistics) does not touch the student\'s integrity', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME, (g) => (g.attacker === TEACHER.spec ? { stats: { fallbacks: 5, swallowedErrors: 5 } } : undefined)))));
    expect(file.outcome).toBe('accepted');
    expect(file.integrity.student).toEqual({ engineRejections: 0, fallbacks: 0, swallowedErrors: 0 });
  });

  it('[IME-004] a student that is far weaker than the default H2 fails PC1: rejected, "no accepted improvement", with all the numbers in the report', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script({ ...SAME, student: 0.05 }))));
    expect(file.decision.pc1.verdict).toBe('fail');
    expect(file.outcome).toBe('rejected');
    const text = readFileSync(reportPath(), 'utf8');
    expect(text).toMatch(/no accepted improvement/);
    expect(text).toMatch(/PC1/);
  });

  it('[IME-004] a Heuristic 2 teacher is judged on cost against the default Heuristic 2 (2 times) and a teacher gain under 0.05 makes PC2 not applicable', async () => {
    const w = make({ config: { teacher: { id: 'heuristic2-t0', spec: 'heuristic2-t0', reason: 'the best H2 variant', source: 'leaderboard' } } });
    const rates: Rates = { ...SAME, teacher: 0.31, ms: (s) => (isStudentSpec(s) ? 1500 : 1000) };
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(rates))));
    expect(file.teacher.kind).toBe('heuristic2');
    expect(file.decision.pc3).toMatchObject({ reference: 'default Heuristic 2', verdict: 'pass' });
    expect(file.decision.pc2.verdict).toBe('not applicable');
    const slow = await (async () => {
      rmSync(outDir, { recursive: true, force: true });
      return runImitationValidation(optionsOf(w), depsOf(stubPool(script({ ...rates, ms: (s) => (isStudentSpec(s) ? 2500 : 1000) }))));
    })();
    expect(slow.decision.pc3.verdict).toBe('fail');
    expect(slow.outcome).toBe('rejected');
  });

  it('[IME-005] the delivery decision is in the file and the report: eligible with a gain over 0.05, "cheaper but not stronger" below it, not accepted otherwise', async () => {
    const w = make();
    const strong = await runImitationValidation(optionsOf(w), depsOf(stubPool(script({ ...SAME, student: 0.45 }))));
    expect(strong.decision.deliveryEligible).toBe(true);
    expect(readFileSync(reportPath(), 'utf8')).toMatch(/Delivery \(IME-005\): eligible/);
    rmSync(outDir, { recursive: true, force: true });
    const level = await runImitationValidation(optionsOf(w), depsOf(stubPool(script({ ...SAME, student: 0.3, teacher: 0.3 }))));
    expect(level.outcome).toBe('accepted');
    expect(level.decision.deliveryEligible).toBe(false);
    expect(readFileSync(reportPath(), 'utf8')).toMatch(/cheaper but not stronger/);
  });

  it('[IME-006] the report holds the verdict first, the seven checks, the model, dataset and parameter hashes, the pin, the command, the load average, the leaderboards with Wilson intervals and the limits paragraph', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const text = readFileSync(reportPath(), 'utf8');
    expect(text).toBe(renderImitationReport(file));
    expect(text.indexOf('**accepted')).toBeGreaterThan(-1);
    expect(text.indexOf('**accepted')).toBeLessThan(text.indexOf('PC1'));
    for (const id of ['PC1', 'PC2', 'PC3', 'PC4', 'PC5', 'PC6', 'PC7']) expect(text, id).toContain(id);
    expect(text).toContain(studentSpec(w.modelFile));
    expect(text).toContain(w.modelHash);
    expect(text).toContain(DATASET_HASH);
    expect(text).toContain(file.student.paramsHash);
    expect(text).toContain(PIN);
    expect(text).toContain(manifest.command);
    expect(text).toMatch(/load average/i);
    expect(text).toContain('r5acc-0');
    expect(text).toMatch(/Wilson/);
    expect(text).toContain('Leaderboard');
    for (const s of ['sk-s7', 'demo-armor']) expect(text, s).toContain(s);
    expect(text).toMatch(/attacker/);
    expect(text).toMatch(/defender/);
    expect(text).toMatch(/teacher states only/);
    expect(text).toMatch(/13 scenarios/);
    expect(text).toMatch(/plain Heuristic 2/);
    expect(text).toMatch(/default Heuristic 2 opponent/);
  });

  it('[IME-006] the leaderboard in the file: a row per arm and group overall and per scenario, with the Wilson interval of the win rate', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    expect(file.leaderboard.overall).toHaveLength(7);
    expect(file.leaderboard.perScenario).toHaveLength(7 * 14);
    const att = file.leaderboard.overall.find((r) => r.group === 'att' && r.arm === 'student')!;
    expect(att).toMatchObject({ side: 'attacker', opponent: 'heuristic2', games: 280, scenario: null });
    expect(att.wilsonLo).toBeLessThan(att.winRate);
    expect(att.wilsonHi).toBeGreaterThan(att.winRate);
    expect(file.leaderboard.overall.find((r) => r.group === 'def' && r.arm === 'h2')).toMatchObject({ side: 'defender' });
    expect(file.leaderboard.overall.find((r) => r.group === 'pass' && r.arm === 'student')).toMatchObject({ opponent: 'pass' });
    expect(file.leaderboard.perScenario.find((r) => r.scenario === 'sk-s7' && r.group === 'att' && r.arm === 'student')).toMatchObject({ games: 20 });
  });
});

describe('IME-004 the guards and the cost through the run: PASS, DEF and ATT are told apart', () => {
  const GUARD_SEEDS = { att: 2, pass: 10, def: 10 };
  const costly = (g: Game): Play | undefined => (isStudentGame(g) && !(isStudentSpec(g.attacker) && g.defender === 'heuristic2') ? { ms: 50_000 } : undefined);

  it('[IME-004] a student worse on PASS only: the PASS and DEF rows carry the right win rates (the defender wins are the defender seat\'s), PC4 fails and PC5 passes', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w, { seeds: GUARD_SEEDS }), depsOf(stubPool(script({ ...SAME, studentPass: 0.5 }))));
    const row = (id: string) => file.arms.find((a) => `${a.group}.${a.arm}` === id)!;
    expect(row('pass.student').winRate).toBeCloseTo(0.5, 0);
    expect(row('pass.student').winRate).toBeLessThan(row('pass.h2').winRate - 0.15);
    expect(row('def.student').winRate).toBeCloseTo(row('def.h2').winRate, 12);
    expect(file.decision.pc4.verdict).toBe('fail');
    expect(file.decision.pc4.diff).toBeCloseTo(row('pass.student').winRate - row('pass.h2').winRate, 12);
    expect(file.decision.pc5.verdict).toBe('pass');
    expect(file.outcome).toBe('rejected');
  });

  it('[IME-004] a student worse as a defender only: def.student wins are counted for the DEFENDER (0.6 of the games, not the attacker\'s 0.4), PC5 fails and PC4 passes', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w, { seeds: GUARD_SEEDS }), depsOf(stubPool(script({ ...SAME, studentDef: 0.45 }))));
    const row = (id: string) => file.arms.find((a) => `${a.group}.${a.arm}` === id)!;
    expect(row('def.student').winRate).toBeCloseTo(0.45, 0);
    expect(row('def.student').winRate).toBeGreaterThan(0.3);
    expect(row('def.h2').winRate).toBeCloseTo(0.7, 0);
    expect(file.decision.pc5.verdict).toBe('fail');
    expect(file.decision.pc5.diff).toBeCloseTo(row('def.student').winRate - row('def.h2').winRate, 12);
    expect(file.decision.pc4.verdict).toBe('pass');
    expect(file.outcome).toBe('rejected');
  });

  it('[IME-004] PC3 uses the ATT games only: student PASS and DEF games that are 100 times dearer (and more numerous) do not change the median', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w, { seeds: GUARD_SEEDS }), depsOf(stubPool(script(SAME, costly))));
    expect(file.decision.pc3.studentMedian).toBe(0.5);
    expect(file.decision.pc3.verdict).toBe('pass');
    expect(file.studentOverH2).toBeCloseTo(0.5, 12);
    expect(file.studentOverTeacher).toBeCloseTo(0.0125, 12);
    expect(file.outcome).toBe('accepted');
  });
});

describe('IME-003 the acceptance ratios for the cost cross-check', () => {
  it('[IME-003] validation.json carries studentOverTeacher and studentOverH2 (the ATT medians, the keys the cost command reads)', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    expect(file.studentOverTeacher).toBeCloseTo(0.5 / 40, 12);
    expect(file.studentOverH2).toBeCloseTo(0.5, 12);
    const onDisk = JSON.parse(readFileSync(validationPath(), 'utf8')) as Record<string, unknown>;
    expect(onDisk['studentOverTeacher']).toBeCloseTo(0.0125, 12);
    expect(onDisk['studentOverH2']).toBeCloseTo(0.5, 12);
  });

  it('[IME-003] the ratios are null when a median is unknown or zero', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME, (g) => (g.attacker === TEACHER.spec ? { fail: 'error' } : undefined)))));
    expect(file.studentOverTeacher).toBeNull();
    expect(file.studentOverH2).toBeCloseTo(0.5, 12);
  });
});

describe('IME-006 the report cells', () => {
  it('[IME-006] the arms table, the checks table, the leaderboards and the delivery line carry the numbers of validation.json in their cells', async () => {
    const w = make();
    const file = await runImitationValidation(optionsOf(w, { seeds: { att: 10, pass: 3, def: 3 } }), depsOf(stubPool(script({ ...SAME, studentPass: 0.5 }))));
    const text = readFileSync(reportPath(), 'utf8');
    const lines = text.split('\n');
    const rowOf = (...needles: string[]): string[] => {
      const l = lines.find((x) => x.startsWith('|') && needles.every((n) => x.includes(n)));
      expect(l, needles.join(' / ')).toBeDefined();
      return l!.split('|').slice(1, -1).map((c) => c.trim());
    };
    const f4 = (x: number): string => x.toFixed(4);
    // arms table: Group | Arm | Games | Wins | Win rate | Median | p90 | Total | Failed | Capped | Fall-backs | Swallowed | Rejected
    for (const a of file.arms) {
      const cells = rowOf(a.group === 'att' ? 'ATT' : a.group === 'pass' ? 'PASS' : 'DEF', a.label, `| ${a.games} | ${a.wins} | ${f4(a.winRate)} |`);
      expect(cells.slice(2, 5), `${a.group}.${a.arm}`).toEqual([String(a.games), String(a.wins), f4(a.winRate)]);
      expect(cells[5]).toBe(a.median.toFixed(1));
    }
    // the checks table: the verdict column of each check
    const d = file.decision;
    const verdicts: [string, string][] = [['PC1', 'PASS'], ['PC2', 'PASS'], ['PC3', 'PASS'], ['PC4', 'FAIL'], ['PC5', 'PASS'], ['PC6', 'PASS'], ['PC7', 'PASS']];
    for (const [id, v] of verdicts) expect(rowOf(`| ${id} `)[4], id).toBe(v);
    expect(rowOf('| PC4 ')[1]).toBe(`${d.pc4.diff >= 0 ? '+' : ''}${f4(d.pc4.diff)}`);
    expect(rowOf('| PC4 ')[2]).toBe(`[${f4(d.pc4.ciLo)}, ${f4(d.pc4.ciHi)}]`);
    expect(rowOf('| PC3 ')[1]).toBe(f4(d.pc3.ratio));
    // overall leaderboard: Group | Side | Opponent | Arm | Games | Wins | Win rate | Wilson
    const o = file.leaderboard.overall.find((r) => r.group === 'pass' && r.arm === 'student')!;
    expect(rowOf('| PASS | attacker | pass | student ')).toEqual(['PASS', 'attacker', 'pass', 'student', String(o.games), String(o.wins), f4(o.winRate), `[${f4(o.wilsonLo)}, ${f4(o.wilsonHi)}]`]);
    expect(rowOf('| DEF | defender | heuristic2 | default H2 ')[3]).toBe('default H2');
    // per-scenario cell of one scenario in DEF: wins/games rate [lo, hi] for student then default H2
    const s = file.leaderboard.perScenario.find((r) => r.group === 'def' && r.scenario === 'sk-s7' && r.arm === 'student')!;
    const cell = `${s.wins}/${s.games} ${s.winRate.toFixed(3)} [${s.wilsonLo.toFixed(3)}, ${s.wilsonHi.toFixed(3)}]`;
    expect(rowOf('| sk-s7 ', cell)[1]).toBe(cell);
    expect(text).toContain('Delivery (IME-005): not eligible');
    expect(text).toMatch(/per game, not per seat/);
    expect(text).toMatch(/distribution shift/);
    expect(text).toMatch(/only for the 14 `SEARCH_SCENARIOS`/);
  });
});

describe('IME-004 refusals of the run, before any game and before anything is written', () => {
  const refused = async (w: AcceptWorld, over: Partial<ImitationValidateOptions>, deps: Partial<ImitationValidateDeps>, pattern: RegExp, config?: ImitationAcceptConfig): Promise<void> => {
    const pool = stubPool(script(SAME));
    const promise = runImitationValidation(optionsOf(w, over, config), depsOf(pool, deps));
    await expect(promise).rejects.toThrow(pattern);
    await expect(promise).rejects.toBeInstanceOf(ImitationValidationRefusal);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(outDir)).toBe(false);
    expect(existsSync(reportPath())).toBe(false);
  };

  it('[IME-004] a seed prefix of another family (the data play\'s r5trn, r5cost, sval, r4acc, tuning ones) is refused', async () => {
    const w = make();
    for (const prefix of ['r5trn', 'r5cost', 'sval', 'r4acc', 'r4sel', 'val', 'tune-g1', 'arena', 'x']) await refused(w, { prefix }, {}, /r5acc/);
  });

  it('[IME-004] a watchdog of 300000 ms or less is refused', async () => {
    const w = make();
    await refused(w, { taskTimeoutMs: 300_000 }, {}, /300000/);
    await refused(w, { taskTimeoutMs: 120_000 }, {}, /300000/);
  });

  it('[IME-004] an engine that is not the pin, dirty or unknown is refused', async () => {
    const w = make();
    await refused(w, {}, { engine: { commit: 'b'.repeat(40), dirty: false } }, /pin/);
    await refused(w, {}, { engine: { commit: PIN, dirty: true } }, /dirty/);
    await refused(w, {}, { engine: { commit: null, dirty: false } }, /commit/);
  });

  it('[IME-004] a config whose pin is not the pin of R3\'s config is refused', async () => {
    const w = make();
    await refused(w, { r3: { ...R3, enginePin: 'a'.repeat(40) } }, {}, /pin/);
  });

  it('[IME-004] an --out that holds another kind of run, another engine, --max-steps, --record or another student or teacher is refused', async () => {
    const w = make();
    await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const pool = stubPool(script(SAME));
    for (const [over, deps, pattern] of [
      [{ maxSteps: 2000 }, {}, /max-steps/],
      [{ record: 'trajectory' as const }, {}, /record/],
      [{}, { engine: { commit: PIN.replace(/^3/, '4'), dirty: false } }, /pin|engine/],
    ] as const) {
      await expect(runImitationValidation(optionsOf(w, over), depsOf(pool, deps)), pattern.source).rejects.toThrow(pattern);
    }
    expect(pool.log.calls).toHaveLength(0);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { params: Record<string, unknown> };
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...run, params: { ...run.params, mode: 'value' } }));
    await expect(runImitationValidation(optionsOf(w), depsOf(pool))).rejects.toThrow(/another kind|mode/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...run, params: { ...run.params, studentSpec: 'imit+other' } }));
    await expect(runImitationValidation(optionsOf(w), depsOf(pool))).rejects.toThrow(/student/);
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...run, params: { ...run.params, teacher: 'mcts2+other' } }));
    await expect(runImitationValidation(optionsOf(w), depsOf(pool))).rejects.toThrow(/teacher/);
    expect(pool.log.calls).toHaveLength(0);
  });

  it('[IME-004] a validation.json of another mode in the --out is refused', async () => {
    const w = make();
    await runImitationValidation(optionsOf(w), depsOf(stubPool(script(SAME))));
    const v = JSON.parse(readFileSync(validationPath(), 'utf8')) as object;
    writeFileSync(validationPath(), JSON.stringify({ ...v, mode: 'value' }));
    const pool = stubPool(script(SAME));
    await expect(runImitationValidation(optionsOf(w), depsOf(pool))).rejects.toThrow(/value|another validation/);
    expect(pool.log.calls).toHaveLength(0);
  });

  it('[IME-004] a student spec that resolves like the default Heuristic 2, or like the teacher, is refused (the engine does not use the model)', async () => {
    const w = make();
    const spec = studentSpec(w.modelFile);
    await refused(w, {}, { fingerprint: (s) => (s === spec ? 'heuristic2@2.1#default' : fingerprint(s)) }, /default parameters of heuristic2/);
    await refused(w, {}, { fingerprint: (s) => (s === spec ? fingerprint(TEACHER.spec) : fingerprint(s)) }, /teacher/);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { assertImitationPrefix, assertPrefixOwnedBy } from '../src/seedPrefixes';
import { encodeVariant } from '../src/variant';
import { writeModelFile } from './imitationModelFile';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import { IMITATION_ACCEPT_PREFIX, IMITATION_SEEDS, buildImitationAcceptPlan, estimateImitationAcceptCoreSeconds, formatImitationAcceptPlan, teacherKindOf } from '../src/validate/imitation-plan';

const dir = mkdtempSync(join(tmpdir(), 'ime-accept-plan-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const MODEL = writeModelFile(dir, 'model.json');
const STUDENT = encodeVariant('imit', { model: MODEL });
const MCTS16 = encodeVariant('mcts2', { sims: 16 });
const MCTS_TEACHER = { id: 'mcts2', spec: MCTS16 };
const H2_TEACHER = { id: 'heuristic2-t0', spec: 'heuristic2-t0' };
const plan = (over: object = {}) => buildImitationAcceptPlan({ prefix: 'r5acc', studentSpec: STUDENT, teacher: MCTS_TEACHER, ...over });
const idOf = (t: { scenarioId: string; seed: string; mirror: boolean }): string => `${t.scenarioId}|${t.seed}|${t.mirror}`;

describe('IME-004 the seed prefix of the acceptance run', () => {
  it('[IME-004] r5acc* is the only family it takes: every other family, the data-play one included, is refused with the owner named', () => {
    expect(IMITATION_ACCEPT_PREFIX).toBe('r5acc');
    for (const p of ['r5acc', 'r5acc2', 'r5acc-x']) expect(() => buildImitationAcceptPlan({ prefix: p, studentSpec: STUDENT, teacher: MCTS_TEACHER, seeds: { att: 1, pass: 1, def: 1 } }), p).not.toThrow();
    for (const p of ['r5trn', 'r5cost', 'r4acc', 'r4sel', 'r4trn', 'sval', 'val', 'fixv', 'scal', 'gate', 'cal', 'arena', 'tune-g1', 'd1', 'other', 'r5']) {
      expect(() => buildImitationAcceptPlan({ prefix: p, studentSpec: STUDENT, teacher: MCTS_TEACHER, seeds: { att: 1, pass: 1, def: 1 } }), p).toThrow(/r5acc/);
    }
  });

  it('[IME-004] every other command refuses r5acc (the owner table is unchanged) and the imitation guard names the command', () => {
    expect(() => assertPrefixOwnedBy('r5acc', 'imitation-play')).toThrow(/reserved/);
    expect(() => assertPrefixOwnedBy('r5acc', 'validate-value')).toThrow(/reserved/);
    expect(() => assertPrefixOwnedBy('r5acc', 'validate-imitation')).not.toThrow();
    expect(() => assertImitationPrefix('r5trn', 'validate-imitation')).toThrow(/r5acc/);
  });
});

describe('IME-004 the plan: arms, counts and seeds', () => {
  it('[IME-004] three groups with 616 (ATT), 392 (PASS) and 392 (DEF) games per arm; the seeds are 22, 14 and 14 per scenario', () => {
    expect(IMITATION_SEEDS).toEqual({ att: 22, pass: 14, def: 14 });
    const p = plan();
    expect(p.groups.map((g) => g.id)).toEqual(['att', 'pass', 'def']);
    expect(p.groups.map((g) => g.name)).toEqual(['ATT', 'PASS', 'DEF']);
    expect(p.perGroup).toEqual({ att: 616, pass: 392, def: 392 });
    expect(p.groups.map((g) => g.seeds)).toEqual([22, 14, 14]);
    for (const g of p.groups) {
      expect(g.scenarios).toEqual([...SEARCH_SCENARIOS]);
      expect(g.scenarios).toHaveLength(14);
      for (const arm of g.armIds) expect(p.armTasks(arm, g.id), `${g.id} ${arm}`).toHaveLength(g.scenarios.length * g.seeds * 2);
    }
  });

  it('[IME-004] the teacher arm plays group ATT only: ATT has student, default H2 and teacher; PASS and DEF have student and default H2', () => {
    const p = plan();
    expect(p.groups.find((g) => g.id === 'att')!.armIds).toEqual(['student', 'h2', 'teacher']);
    expect(p.groups.find((g) => g.id === 'pass')!.armIds).toEqual(['student', 'h2']);
    expect(p.groups.find((g) => g.id === 'def')!.armIds).toEqual(['student', 'h2']);
    expect(p.arms.map((a) => a.id)).toEqual(['student', 'h2', 'teacher']);
    expect(() => p.armTasks('teacher', 'pass')).toThrow(/no games planned/);
    expect(() => p.armTasks('teacher', 'def')).toThrow(/no games planned/);
    expect(p.gamesOfArm('teacher')).toHaveLength(616);
    expect(p.gamesOfArm('student')).toHaveLength(616 + 392 + 392);
    // the default H2's DEF games (H2 against H2, the 14 seeds) are the H2 games of ATT on the same seeds: played once
    expect(p.gamesOfArm('h2')).toHaveLength(616 + 392);
    expect(p.games).toHaveLength(3 * 616 + 4 * 392 - 392);
  });

  it('[IME-004] the spec strings: the student is the imit variant of the model path, the teacher is the config\'s spec, the comparator is the plain default heuristic2', () => {
    const p = plan();
    const spec = (id: 'student' | 'h2' | 'teacher'): string => p.arms.find((a) => a.id === id)!.spec;
    expect(spec('student')).toBe(STUDENT);
    expect(spec('student')).toMatch(/^imit\+/);
    expect(JSON.parse(Buffer.from(spec('student').slice(5), 'base64url').toString('utf8'))).toEqual({ model: MODEL });
    expect(spec('teacher')).toBe(MCTS16);
    expect(spec('h2')).toBe('heuristic2');
    expect(new Set(p.arms.map((a) => a.spec)).size).toBe(3);
  });

  it('[IME-004] seeds r5acc-0..21 in ATT and r5acc-0..13 in PASS and DEF, each plain and mirrored, LOS grid', () => {
    const p = plan();
    const seedsOf = (arm: 'student' | 'h2' | 'teacher', group: 'att' | 'pass' | 'def'): Set<string> => new Set(p.armTasks(arm, group).map((t) => t.seed));
    expect(seedsOf('student', 'att')).toEqual(new Set(Array.from({ length: 22 }, (_, k) => `r5acc-${k}`)));
    expect(seedsOf('student', 'pass')).toEqual(new Set(Array.from({ length: 14 }, (_, k) => `r5acc-${k}`)));
    expect(seedsOf('student', 'def')).toEqual(new Set(Array.from({ length: 14 }, (_, k) => `r5acc-${k}`)));
    for (const g of ['att', 'pass', 'def'] as const) {
      const tasks = p.armTasks('student', g);
      expect(tasks.filter((t) => t.mirror)).toHaveLength(tasks.length / 2);
      expect(new Set(tasks.map((t) => t.scenarioId))).toEqual(new Set(SEARCH_SCENARIOS));
      for (const t of tasks) expect(t.los).toBe('grid');
    }
  });

  it('[IME-004] the same seeds in every arm: the games of the arms of a group have the same scenario, seed and mirror, in the same order (paired)', () => {
    const p = plan();
    for (const g of p.groups) {
      const first = p.armTasks(g.armIds[0]!, g.id).map(idOf);
      for (const arm of g.armIds) expect(p.armTasks(arm, g.id).map(idOf), `${g.id} ${arm}`).toEqual(first);
    }
  });

  it('[IME-004] seats: ATT and PASS put the arm on the attacker seat (against default H2, against pass), DEF puts it on the defender seat against the default H2 attacker', () => {
    const p = plan();
    for (const arm of ['student', 'h2', 'teacher'] as const) {
      for (const t of p.armTasks(arm, 'att')) {
        const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
        const spec = p.arms.find((a) => a.id === arm)!.spec;
        expect(t.candidateSide, arm).toBe(attacker);
        expect(t.bots[attacker]).toBe(spec);
        expect(Object.entries(t.bots).filter(([s]) => s !== attacker).map(([, b]) => b)).toEqual(['heuristic2']);
      }
    }
    for (const arm of ['student', 'h2'] as const) {
      for (const t of p.armTasks(arm, 'pass')) {
        const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
        expect(t.candidateSide).toBe(attacker);
        expect(Object.entries(t.bots).filter(([s]) => s !== attacker).map(([, b]) => b)).toEqual(['pass']);
      }
      for (const t of p.armTasks(arm, 'def')) {
        const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
        expect(t.candidateSide).not.toBe(attacker);
        expect(t.bots[attacker]).toBe('heuristic2');
        expect(t.bots[t.candidateSide]).toBe(p.arms.find((a) => a.id === arm)!.spec);
      }
    }
  });

  it('[IME-004] the unique games: every game is planned once (3024: the default H2 DEF games are its ATT games of the same seeds)', () => {
    const p = plan();
    expect(p.games).toHaveLength(3024);
    expect(new Set(p.games.map((t) => JSON.stringify([Object.entries(t.bots).sort(), t.scenarioId, t.seed, t.mirror]))).size).toBe(3024);
  });

  it('[IME-004] the plan refuses a teacher whose spec is the student\'s or the default H2 (the comparison would be vacuous)', () => {
    expect(() => plan({ teacher: { id: 'imit', spec: STUDENT } })).toThrow(/teacher/);
    expect(() => plan({ teacher: { id: 'heuristic2', spec: 'heuristic2' } })).toThrow(/teacher/);
  });

  it('[IME-004] the teacher kind: mcts2 and greedy2 are search bots, a registered Heuristic 2 variant is not', () => {
    expect(teacherKindOf(MCTS16)).toBe('search');
    expect(teacherKindOf(encodeVariant('greedy2', {}))).toBe('search');
    expect(teacherKindOf('heuristic2-t0')).toBe('heuristic2');
    expect(plan().teacherKind).toBe('search');
    expect(plan({ teacher: H2_TEACHER }).teacherKind).toBe('heuristic2');
  });

  it('[IME-004] the canary scenarios of the plan are the SEA-004 ones among the 14', () => {
    expect(searchCanaries().length).toBeGreaterThan(0);
    for (const c of searchCanaries()) expect(SEARCH_SCENARIOS).toContain(c);
  });
});

describe('IME-004 the estimate and the plan text', () => {
  const p90 = { 4: 40, 8: 80, 16: 160, 32: 210 };

  it('[IME-004] an mcts2 teacher is priced at the R3 p90 of its budget over its 616 games, the default H2 at the survey rate, the student not at all (not calibrated)', () => {
    const e = estimateImitationAcceptCoreSeconds(plan(), p90);
    expect(e.arms.map((a) => a.id)).toEqual(['student', 'h2', 'teacher']);
    expect(e.arms.find((a) => a.id === 'teacher')).toMatchObject({ games: 616, coreSeconds: 616 * 160 });
    expect(e.arms.find((a) => a.id === 'student')).toMatchObject({ games: 1400, coreSeconds: null });
    expect(e.arms.find((a) => a.id === 'h2')!.coreSeconds).toBeGreaterThan(0);
    expect(e.coreSeconds).toBe(e.arms.filter((a) => a.coreSeconds !== null).reduce((s, a) => s + a.coreSeconds!, 0));
    expect(e.uncalibrated).toBe(1);
  });

  it('[IME-004] a teacher budget missing from the R3 table is not priced; a Heuristic 2 variant teacher is priced at the survey rate', () => {
    expect(estimateImitationAcceptCoreSeconds(plan({ teacher: { id: 'mcts2', spec: encodeVariant('mcts2', { sims: 64 }) } }), p90).arms.find((a) => a.id === 'teacher')!.coreSeconds).toBeNull();
    expect(estimateImitationAcceptCoreSeconds(plan({ teacher: H2_TEACHER }), undefined).arms.find((a) => a.id === 'teacher')!.coreSeconds).toBeGreaterThan(0);
  });

  it('[IME-004] --plan-only text: the arms with their specs, the games per arm in each group (616, 392, 392), the total, the seeds, the canaries and the estimate', () => {
    const text = formatImitationAcceptPlan(plan(), 5, p90);
    expect(text).toMatch(/ATT\s+616/);
    expect(text).toMatch(/PASS\s+392/);
    expect(text).toMatch(/DEF\s+392/);
    expect(text).toMatch(/total: 3024 games/);
    expect(text).toContain('r5acc-0');
    expect(text).toContain(STUDENT);
    expect(text).toContain(MCTS16);
    expect(text).toContain('heuristic2');
    expect(text).toContain(searchCanaries().join(', '));
    expect(text).toMatch(/not calibrated/);
    expect(text).toMatch(/estimated core-seconds[^\n]*\d+/);
    expect(text).toMatch(/teacher/);
    expect(formatImitationAcceptPlan(plan(), 2, p90)).not.toBe(text);
  });
});

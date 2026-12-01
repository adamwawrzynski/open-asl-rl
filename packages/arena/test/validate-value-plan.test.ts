import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { assertPrefixOwnedBy } from '../src/seedPrefixes';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import { assertValuePhasePrefix, buildValuePlan, estimateValueCoreSeconds, formatValuePlan, VALUE_PHASE_PREFIX } from '../src/validate/value-plan';
import { valueGrid } from '../src/validate/value-choice';
import { writeModel } from './fixtures/value-validate';

const dir = mkdtempSync(join(tmpdir(), 'value-plan-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const model = writeModel(dir);

const decode = (spec: string): Record<string, unknown> => JSON.parse(Buffer.from(spec.slice(spec.indexOf('+') + 1), 'base64url').toString('utf8')) as Record<string, unknown>;
const select = (P: number, over: object = {}) => buildValuePlan({ phase: 'select', prefix: 'r4sel', primaryBudget: P, modelPath: model.path, ...over });
const accept = (P: number, chosen = valueGrid(P)[0]!, over: object = {}) => buildValuePlan({ phase: 'accept', prefix: 'r4acc', primaryBudget: P, modelPath: model.path, chosen, ...over });
const idOf = (t: { scenarioId: string; seed: string; mirror: boolean }): string => `${t.scenarioId}|${t.seed}|${t.mirror}`;

describe('the phase prefixes (the owner table stays: validate-value owns both, the phase picks one)', () => {
  it('[VEX-001] select takes r4sel only and accept r4acc only (also with a suffix); the other R4 prefixes and the earlier ones are refused', () => {
    expect(VALUE_PHASE_PREFIX).toEqual({ select: 'r4sel', accept: 'r4acc' });
    for (const p of ['r4sel', 'r4sel2', 'r4sel-x']) expect(() => assertValuePhasePrefix(p, 'select'), p).not.toThrow();
    for (const p of ['r4acc', 'r4acc2']) expect(() => assertValuePhasePrefix(p, 'accept'), p).not.toThrow();
    for (const p of ['r4acc', 'r4trn', 'r4', 'sval', 'val', 'fixv', 'scal', 'gate', 'cal', 'arena', 'tune-g1', 'd1', 'other']) expect(() => assertValuePhasePrefix(p, 'select'), `select ${p}`).toThrow(/r4sel/);
    for (const p of ['r4sel', 'r4trn', 'r4', 'sval', 'val', 'fixv', 'scal', 'gate', 'cal', 'arena', 'tune-g1', 'd1', 'other']) expect(() => assertValuePhasePrefix(p, 'accept'), `accept ${p}`).toThrow(/r4acc/);
  });

  it('[VEX-001] the message of the wrong R4 phase names the phase that owns the prefix', () => {
    expect(() => assertValuePhasePrefix('r4acc', 'select')).toThrow(/accept phase/);
    expect(() => assertValuePhasePrefix('r4sel', 'accept')).toThrow(/select phase/);
  });

  it('[VEX-001] every other command still refuses both prefixes (the table is unchanged)', () => {
    expect(() => assertPrefixOwnedBy('r4sel', 'validate-search')).toThrow(/reserved/);
    expect(() => assertPrefixOwnedBy('r4acc', 'run')).toThrow(/reserved/);
  });
});

describe('the select plan (VEX-004)', () => {
  it('[VEX-004] A0 and every candidate of the grid play 224 games each: 14 scenarios x 8 seeds r4sel-0..7 x plain and mirrored (P = 32, 16, 8, 4 give 6, 6, 4, 2 candidates)', () => {
    for (const [P, candidates] of [[32, 6], [16, 6], [8, 4], [4, 2]] as const) {
      const plan = select(P);
      expect(plan.arms, `P ${P}`).toHaveLength(1 + candidates);
      expect(plan.arms.map((a) => a.config), `P ${P}`).toEqual([null, ...valueGrid(P)]);
      for (const arm of plan.arms) expect(plan.armTasks(arm.id, 'select'), `P ${P} ${arm.id}`).toHaveLength(224);
      expect(plan.games, `P ${P}`).toHaveLength(224 * (1 + candidates));
      expect(plan.perGroup.select).toBe(224);
    }
  });

  it('[VEX-004] every arm plays the attacker seat against the default H2 defender on the same games (same scenario, seed and mirror, paired), seeds r4sel-0..7, plain and mirrored', () => {
    const plan = select(32);
    const a0 = plan.armTasks('a0', 'select');
    expect(new Set(a0.map((t) => t.seed))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7].map((k) => `r4sel-${k}`)));
    expect(new Set(a0.map((t) => t.scenarioId))).toEqual(new Set(SEARCH_SCENARIOS));
    expect(a0.filter((t) => t.mirror)).toHaveLength(112);
    for (const arm of plan.arms) {
      const tasks = plan.armTasks(arm.id, 'select');
      expect(tasks.map(idOf), arm.id).toEqual(a0.map(idOf));
      for (const t of tasks) {
        const attacker = attackerOfScenario(scenarioById(t.scenarioId)!);
        expect(t.candidateSide, arm.id).toBe(attacker);
        expect(t.bots[attacker]).toBe(arm.spec);
        expect(Object.entries(t.bots).filter(([s]) => s !== attacker).map(([, spec]) => spec)).toEqual(['heuristic2']);
        expect(t.los).toBe('grid');
      }
    }
  });

  it('[VEX-004] the specs: A0 is mcts2 at P, a candidate carries sims, opponentTurns and the absolute model path in a stable key order', () => {
    const plan = select(16);
    const a0 = plan.arms.find((a) => a.id === 'a0')!;
    expect(a0.spec).toBe(`mcts2+${Buffer.from('{"sims":16}').toString('base64url')}`);
    const c = plan.arms.find((a) => a.config?.sims === 8 && a.config.opponentTurns === 0)!;
    expect(c.spec).toBe(`mcts2+${Buffer.from(`{"opponentTurns":0,"sims":8,"value":${JSON.stringify(model.path)}}`).toString('base64url')}`);
    expect(decode(c.spec)).toEqual({ opponentTurns: 0, sims: 8, value: model.path });
    expect(plan.arms.map((a) => a.spec)).toHaveLength(new Set(plan.arms.map((a) => a.spec)).size);
  });

  it('[VEX-004] a seed prefix of the other phase, a primary budget outside 4, 8, 16, 32 and a relative model path are refused', () => {
    expect(() => select(32, { prefix: 'r4acc' })).toThrow(/r4sel/);
    expect(() => select(32, { prefix: 'sval' })).toThrow(/r4sel/);
    expect(() => select(64)).toThrow(/4, 8, 16, 32/);
    expect(() => select(32, { modelPath: model.relative })).toThrow(/absolute/);
  });
});

describe('the accept plan (VEX-005)', () => {
  it('[VEX-005] SV1: the candidate, A0 and the default H2 attacker play 616 games each (14 x 22 x 2); PASS: the candidate and H2, 392 each; DEF: the candidate and H2 as defender, 392 each', () => {
    for (const P of [32, 16, 8, 4]) {
      const plan = accept(P);
      expect(plan.groups.map((g) => [g.id, g.armIds]), `P ${P}`).toEqual([
        ['sv1', ['candidate', 'a0', 'h2']],
        ['pass', ['candidate', 'h2']],
        ['def', ['candidate', 'h2']],
      ]);
      for (const [group, arms, n] of [['sv1', ['candidate', 'a0', 'h2'], 616], ['pass', ['candidate', 'h2'], 392], ['def', ['candidate', 'h2'], 392]] as const) {
        for (const arm of arms) expect(plan.armTasks(arm, group), `P ${P} ${group} ${arm}`).toHaveLength(n);
      }
      expect(plan.perGroup).toEqual({ sv1: 616, pass: 392, def: 392 });
      expect(() => plan.armTasks('a0', 'pass')).toThrow(/no games/);
    }
  });

  it('[VEX-005] seeds r4acc-0..21 in SV1 and r4acc-0..13 in PASS and DEF, the same seeds and games across the arms of a group (paired), plain and mirrored', () => {
    const plan = accept(32);
    const seeds = (arm: string, group: 'sv1' | 'pass' | 'def'): Set<string> => new Set(plan.armTasks(arm, group).map((t) => t.seed));
    expect(seeds('candidate', 'sv1')).toEqual(new Set(Array.from({ length: 22 }, (_, k) => `r4acc-${k}`)));
    expect(seeds('candidate', 'pass')).toEqual(new Set(Array.from({ length: 14 }, (_, k) => `r4acc-${k}`)));
    expect(seeds('h2', 'def')).toEqual(new Set(Array.from({ length: 14 }, (_, k) => `r4acc-${k}`)));
    for (const [group, arms] of [['sv1', ['a0', 'h2']], ['pass', ['h2']], ['def', ['h2']]] as const) {
      for (const arm of arms) expect(plan.armTasks(arm, group).map(idOf)).toEqual(plan.armTasks('candidate', group).map(idOf));
    }
    expect(plan.armTasks('candidate', 'sv1').filter((t) => t.mirror)).toHaveLength(308);
  });

  it('[VEX-005] the seats and opponents: attacker vs the default H2 defender (SV1), attacker vs pass (PASS), defender vs the default H2 attacker (DEF)', () => {
    const plan = accept(16, { sims: 8, opponentTurns: 1 });
    const seatOf = (t: { scenarioId: string }): { attacker: string; defender: string } => {
      const sc = scenarioById(t.scenarioId)!;
      const attacker = attackerOfScenario(sc);
      return { attacker, defender: sc.sides.map((s) => s.side).find((s) => s !== attacker)! };
    };
    const candidate = plan.arms.find((a) => a.id === 'candidate')!.spec;
    expect(decode(candidate)).toEqual({ opponentTurns: 1, sims: 8, value: model.path });
    for (const t of plan.armTasks('candidate', 'sv1')) expect(t.bots).toEqual({ [seatOf(t).attacker]: candidate, [seatOf(t).defender]: 'heuristic2' });
    for (const t of plan.armTasks('h2', 'sv1')) expect(t.bots).toEqual({ [seatOf(t).attacker]: 'heuristic2', [seatOf(t).defender]: 'heuristic2' });
    for (const t of plan.armTasks('candidate', 'pass')) expect(t.bots).toEqual({ [seatOf(t).attacker]: candidate, [seatOf(t).defender]: 'pass' });
    for (const t of plan.armTasks('h2', 'pass')) expect(t.bots).toEqual({ [seatOf(t).attacker]: 'heuristic2', [seatOf(t).defender]: 'pass' });
    for (const t of plan.armTasks('candidate', 'def')) {
      expect(t.candidateSide).toBe(seatOf(t).defender);
      expect(t.bots).toEqual({ [seatOf(t).attacker]: 'heuristic2', [seatOf(t).defender]: candidate });
    }
    expect(plan.arms.find((a) => a.id === 'a0')!.spec).toBe(`mcts2+${Buffer.from('{"sims":16}').toString('base64url')}`);
  });

  it('[VEX-005] the unique games: the default H2 plays its DEF games once (they are SV1 games of the same seeds): 1400 + 616 + 1008 = 3024', () => {
    const plan = accept(32);
    expect(plan.games).toHaveLength(3024);
    expect(new Set(plan.games.map((t) => JSON.stringify([t.bots, t.scenarioId, t.seed, t.mirror]))).size).toBe(3024);
  });

  it('[VEX-005] a configuration outside the grid of P, or none, is refused (run the select phase first); r4sel is refused', () => {
    expect(() => accept(32, { sims: 8, opponentTurns: 0 } as never)).not.toThrow();
    expect(() => accept(32, { sims: 7, opponentTurns: 1 } as never)).toThrow(/grid/);
    expect(() => accept(8, { sims: 32, opponentTurns: 1 } as never)).toThrow(/grid/);
    expect(() => buildValuePlan({ phase: 'accept', prefix: 'r4acc', primaryBudget: 32, modelPath: model.path })).toThrow(/select phase/);
    expect(() => accept(32, valueGrid(32)[0]!, { prefix: 'r4sel' })).toThrow(/r4acc/);
  });
});

describe('the plan as text and the estimate', () => {
  it('[VEX-005] --plan-only text: phase, arms with their specs and games, totals, the canaries, the seeds', () => {
    const text = formatValuePlan(accept(32), 5, { 32: 210 });
    expect(text).toContain('accept');
    expect(text).toContain('r4acc-0');
    expect(text).toMatch(/SV1\s+616/);
    expect(text).toMatch(/PASS\s+392/);
    expect(text).toMatch(/DEF\s+392/);
    expect(text).toMatch(/total: 3024 games/);
    for (const c of searchCanaries()) expect(text).toContain(c);
    expect(text).toContain(accept(32).arms.find((a) => a.id === 'candidate')!.spec);
    const sel = formatValuePlan(select(32), 5, { 32: 210 });
    expect(sel).toContain('select');
    expect(sel).toContain('r4sel-0');
    expect(sel).toMatch(/total: 1568 games/);
  });

  it('[VEX-004] the estimate prices the arms at the R3 p90 of their budget; opponentTurns 0 and a budget that is not calibrated print "not calibrated" instead of a number', () => {
    const p90 = { 4: 40, 8: 80, 16: 160, 32: 210 };
    const est = estimateValueCoreSeconds(select(32), p90);
    const row = (sims: number, ot: number) => est.arms.find((a) => a.label.includes(`sims ${sims}, opponentTurns ${ot}`))!;
    expect(row(32, 1).coreSeconds).toBe(224 * 210);
    expect(row(16, 1).coreSeconds).toBe(224 * 160);
    expect(row(32, 0).coreSeconds).toBeNull();
    expect(est.arms.find((a) => a.id === 'a0')!.coreSeconds).toBe(224 * 210);
    expect(est.uncalibrated).toBe(3);
    expect(est.coreSeconds).toBe(224 * (210 + 210 + 160 + 80));
    const text = formatValuePlan(select(32), 5, p90);
    expect(text).toMatch(/not calibrated/);
    expect(estimateValueCoreSeconds(select(32), { 4: 1 }).arms.find((a) => a.id === 'a0')!.coreSeconds).toBeNull();
    expect(estimateValueCoreSeconds(select(32), undefined).coreSeconds).toBeNull();
  });

  it('[VEX-005] the accept estimate prices the default H2 at the survey rate of Heuristic 2', () => {
    const est = estimateValueCoreSeconds(accept(32), { 32: 210 });
    const h2 = est.arms.find((a) => a.id === 'h2')!;
    expect(h2.games).toBe(1008);
    expect(h2.coreSeconds).toBeGreaterThan(0);
    expect(est.arms.find((a) => a.id === 'candidate')!.coreSeconds).toBe(1400 * 210);
  });
});

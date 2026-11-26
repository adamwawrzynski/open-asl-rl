import { describe, expect, it } from 'vitest';
import { searchesIn } from '@asl/bots';
import { scenarioById } from '@asl/content';
import { decodeVariant, resolveVariant } from '../src/variant';
import { assertFixesSeedPrefix } from '../src/validate/fixes-plan';
import { assertSeedPrefix } from '../src/validate/plan';
import { SURVEY_CANARIES } from '../src/validate/scenarios';
import {
  CURVE_SEEDS,
  SEARCH_ARM_SEEDS,
  SEARCH_SCENARIOS,
  SEARCH_SEED_PREFIX,
  assertSearchSeedPrefix,
  buildSearchPlan,
  formatSearchPlan,
  searchArmDefs,
  searchCanaries,
} from '../src/validate/search-plan';

const GRID = [8, 32, 128];
const plan = (over: Partial<Parameters<typeof buildSearchPlan>[0]> = {}) => buildSearchPlan({ prefix: 'sval', primaryBudget: 32, grid: GRID, hasT1: false, ...over });

describe('[SEA-004] the 14 scenarios and the seed prefix', () => {
  it('[SEA-004] SEARCH_SCENARIOS are the 14 scenarios a search bot searches in', () => {
    expect(SEARCH_SCENARIOS).toHaveLength(14);
    for (const id of SEARCH_SCENARIOS) expect(searchesIn(scenarioById(id)!), id).toBe(true);
  });

  it('[SEA-004] sval is accepted only by this mode: the others refuse it, and this mode refuses every other phase\'s prefix', () => {
    expect(SEARCH_SEED_PREFIX).toBe('sval');
    expect(() => assertSearchSeedPrefix('sval')).not.toThrow();
    expect(() => assertSearchSeedPrefix('sval2')).not.toThrow();
    expect(() => assertSeedPrefix('sval')).toThrow(/reserved/);
    expect(() => assertFixesSeedPrefix('sval')).toThrow(/prefix/);
    for (const other of ['val', 'valb', 'fixv', 'scal', 'gate', 'cal', 'arena', 'tune-g1', 'd1', 'other', '']) {
      expect(() => assertSearchSeedPrefix(other), other).toThrow(/prefix/);
    }
  });
});

describe('[SEA-004] the arms', () => {
  it('[SEA-004] SV1 has 44 games per scenario over the 14 scenarios (616), SV2 and SV4 28 (392)', () => {
    const arms = searchArmDefs();
    expect(arms.map((a) => a.id)).toEqual(['sv1', 'sv2', 'sv4']);
    expect(SEARCH_ARM_SEEDS).toEqual({ sv1: 22, sv2: 14, sv4: 14 });
    for (const a of arms) expect(a.scenarios).toEqual([...SEARCH_SCENARIOS]);
    const p = plan();
    expect(p.perArm).toEqual({ sv1: 616, sv2: 392, sv4: 392 });
    expect(p.perArm.sv1).toBeGreaterThanOrEqual(600);
  });

  it('[SEA-004] SV1 and SV2 have the bot as the attacker against the defender opponent, SV4 as the defender against the default H2 attacker', () => {
    const [sv1, sv2, sv4] = searchArmDefs();
    expect(sv1).toMatchObject({ opponent: 'heuristic2', role: 'defender' });
    expect(sv2).toMatchObject({ opponent: 'pass', role: 'defender' });
    expect(sv4).toMatchObject({ opponent: 'heuristic2', role: 'attacker' });
    const p = plan();
    for (const t of p.armTasks('mcts2', 'sv1')) {
      expect(t.bots[t.candidateSide]).toBe(p.bots.find((b) => b.label === 'mcts2')!.spec);
      expect(Object.values(t.bots).filter((s) => s === 'heuristic2')).toHaveLength(1);
    }
    const defender = p.armTasks('mcts2', 'sv4')[0]!;
    const att = Object.keys(defender.bots).find((s) => s !== defender.candidateSide)!;
    expect(defender.bots[att as keyof typeof defender.bots]).toBe('heuristic2');
  });

  it('[SEA-004] every game is in the grid line-of-sight mode, plain and mirrored, on sval-<k> seeds', () => {
    const p = plan();
    for (const t of p.primaryGames) {
      expect(t.los).toBe('grid');
      expect(t.seed).toMatch(/^sval-\d+$/);
    }
    const sv1 = p.armTasks('default', 'sv1');
    expect(sv1.filter((t) => t.mirror)).toHaveLength(308);
    expect(new Set(sv1.map((t) => t.seed)).size).toBe(22);
    expect(new Set(p.armTasks('default', 'sv2').map((t) => t.seed)).size).toBe(14);
  });

  it('[SEA-004] every arm is played on the same games: the bots\' tasks of an arm differ only in the bot on the candidate\'s seat', () => {
    const p = plan({ hasT1: true });
    for (const arm of ['sv1', 'sv2', 'sv4'] as const) {
      const ref = p.armTasks('default', arm).map((t) => `${t.scenarioId}|${t.seed}|${t.mirror}|${t.candidateSide}`);
      for (const bot of p.bots.filter((b) => b.arms.includes(arm))) {
        expect(p.armTasks(bot.label, arm).map((t) => `${t.scenarioId}|${t.seed}|${t.mirror}|${t.candidateSide}`), `${bot.label} ${arm}`).toEqual(ref);
      }
    }
  });

  it('[SEA-004] mcts2 at the primary budget is the default configuration with "sims" = the budget (the spec the calibration played)', () => {
    for (const budget of [4, 8, 16, 32] as const) {
      const p = plan({ primaryBudget: budget, grid: [8, budget, 128] });
      const bot = p.bots.find((b) => b.label === 'mcts2')!;
      expect(bot.spec.startsWith('mcts2+')).toBe(true);
      expect(decodeVariant(bot.spec)).toEqual({ base: 'mcts2', overrides: { sims: budget } });
    }
  });
});

describe('[SEA-004] the bots play every seat they are given', () => {
  it('[SEA-004] mcts2 and greedy2 support both seats of the 14 scenarios, so no planned game is dropped or played by another bot', () => {
    const p = plan();
    for (const bot of p.bots.filter((b) => b.spec.startsWith('mcts2+') || b.spec.startsWith('greedy2+'))) {
      const runtime = resolveVariant(bot.spec);
      for (const id of SEARCH_SCENARIOS) {
        const scenario = scenarioById(id)!;
        for (const side of scenario.sides.map((s) => s.side)) expect(runtime.supports(scenario, side), `${bot.label} ${id} ${side}`).toBe(true);
      }
    }
  });
});

describe('[SEA-004] the bots and the comparison with tuned Heuristic 2', () => {
  it('[SEA-004] without heuristic2-t1 the bots are the default and mcts2, and the plan says the tuned comparison is not possible', () => {
    const p = plan();
    expect(p.bots.filter((b) => b.kind !== 'exploratory').map((b) => b.label)).toEqual(['default', 'mcts2']);
    expect(p.t1).toBeNull();
    expect(formatSearchPlan(p, 5)).toMatch(/heuristic2-t1[^\n]*not possible/);
  });

  it('[SEA-004] with heuristic2-t1 it is an arm of SV1 only, as the registry id, played afresh', () => {
    const p = plan({ hasT1: true });
    const t1 = p.bots.find((b) => b.label === 't1')!;
    expect(t1).toMatchObject({ spec: 'heuristic2-t1', arms: ['sv1'] });
    expect(p.perArm.sv1).toBe(616);
    expect(p.uniquePerBot['t1']).toBe(616);
    expect(p.armTasks('t1', 'sv1')).toHaveLength(616);
    expect(() => p.armTasks('t1', 'sv2')).toThrow(/no games/);
    expect(p.t1).toEqual({ spec: 'heuristic2-t1' });
  });

  it('[SEA-004] the unique games: mcts2 1400 (616 + 392 + 392), the default 1008 (its SV4 games, the default defender against the default attacker, are the first 14 seeds of its SV1 games: played once), t1 616', () => {
    const p = plan({ hasT1: true });
    expect(p.uniquePerBot['default']).toBe(1008);
    expect(p.uniquePerBot['mcts2']).toBe(1400);
    expect(p.primaryGames).toHaveLength(1008 + 1400 + 616);
    expect(plan().primaryGames).toHaveLength(1008 + 1400);
  });
});

describe('[SEA-004] the canary scenarios', () => {
  it('[SEA-004] are the pre-registered survey canaries (the default wins 10 of 10 against pass) that are among the 14 scenarios, sorted', () => {
    const canaries = searchCanaries();
    expect(canaries).toEqual(SURVEY_CANARIES.filter((s) => SEARCH_SCENARIOS.includes(s)).sort());
    expect(canaries).toEqual(['demo-armor', 'lma-6', 'lma-7', 'lma-8', 'lma-9', 'sk-s19', 'sk-s29', 'sk-s8']);
    for (const c of canaries) expect(SEARCH_SCENARIOS).toContain(c);
  });
});

describe('[SEA-004] the exploratory curve', () => {
  it('[SEA-004] plays greedy2 (K 3) and mcts2 at the grid budgets other than the primary on the first seeds of SV1, 196 games each', () => {
    const p = plan();
    expect(CURVE_SEEDS).toBe(7);
    expect(p.curveBots.map((b) => b.label)).toEqual(['default', 'greedy2', 'mcts2@8', 'mcts2', 'mcts2@128']);
    const explore = p.bots.filter((b) => b.kind === 'exploratory');
    expect(explore.map((b) => b.label)).toEqual(['greedy2', 'mcts2@8', 'mcts2@128']);
    expect(decodeVariant(explore[0]!.spec)).toEqual({ base: 'greedy2', overrides: { k: 3 } });
    expect(decodeVariant(explore[1]!.spec)).toEqual({ base: 'mcts2', overrides: { sims: 8 } });
    expect(decodeVariant(explore[2]!.spec)).toEqual({ base: 'mcts2', overrides: { sims: 128 } });
    for (const b of p.curveBots) {
      const tasks = p.curveTasks(b.label);
      expect(tasks, b.label).toHaveLength(196);
      expect(new Set(tasks.map((t) => t.seed))).toEqual(new Set(Array.from({ length: 7 }, (_, i) => `sval-${i}`)));
    }
  });

  it('[SEA-004] the default and the primary bot\'s curve games are SV1\'s own first games: only the exploratory bots add games (3 x 196)', () => {
    const p = plan();
    expect(p.exploratoryGames).toHaveLength(3 * 196);
    const sv1 = new Set(p.armTasks('mcts2', 'sv1').map((t) => `${t.scenarioId}|${t.seed}|${t.mirror}`));
    for (const t of p.curveTasks('mcts2')) expect(sv1.has(`${t.scenarioId}|${t.seed}|${t.mirror}`)).toBe(true);
    for (const t of p.exploratoryGames) expect(p.primaryGames.some((x) => x === t)).toBe(false);
  });

  it('[SEA-004] a reduced grid: with primary 8 the curve has mcts2@128 only; with primary 16 it has 8 and 128', () => {
    expect(plan({ primaryBudget: 8, grid: [8, 128] }).curveBots.map((b) => b.label)).toEqual(['default', 'greedy2', 'mcts2', 'mcts2@128']);
    expect(plan({ primaryBudget: 16, grid: [8, 16, 128] }).curveBots.map((b) => b.label)).toEqual(['default', 'greedy2', 'mcts2@8', 'mcts2', 'mcts2@128']);
  });
});

describe('[SEA-004] the plan text', () => {
  it('[SEA-004] lists the games per arm, per bot, the totals and the seed prefix', () => {
    const text = formatSearchPlan(plan({ hasT1: true }), 5);
    expect(text).toMatch(/SV1\s+616\s/);
    expect(text).toMatch(/SV2\s+392\s/);
    expect(text).toMatch(/SV4\s+392\s/);
    expect(text).toContain('sval-0');
    expect(text).toMatch(/primary: 3024 games/);
    expect(text).toMatch(/exploratory: 588 games/);
    expect(text).toContain('mcts2+');
  });

  it('[SEA-004] estimates core-seconds from the calibration p90 when the config has it, and says so when it has not', () => {
    const withP90 = formatSearchPlan(plan(), 5, { 32: 200, 8: 80, 128: 900 });
    expect(withP90).toMatch(/estimated core-seconds/);
    expect(withP90).toMatch(/p90/);
    const without = formatSearchPlan(plan(), 5);
    expect(without).toMatch(/no calibration p90|not estimated/);
  });

  it('[SEA-004] the same task is listed once whichever arm or bot needs it (the curve shares games with SV1)', () => {
    const p = plan();
    const ids = p.games.map((t) => `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(p.games).toHaveLength(p.primaryGames.length + p.exploratoryGames.length);
  });
});

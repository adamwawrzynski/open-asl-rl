import { describe, expect, it } from 'vitest';
import type { BtFit, RatedGame } from '../src/rating';
import { DEFAULT_RIDGE, bootstrapBt, fitBradleyTerry, toElo } from '../src/rating';
import type { RecordSummary } from '../src/record';
import { buildLeaderboard, type LeaderboardData, type LeaderboardOptions } from '../src/report';
import { relativeToPass, roleRatings, roleStatistic } from '../src/roleRating';
import { fakeSeries } from './fixtures';

/** Logit of an Elo difference. */
const logit = (elo: number): number => (elo * Math.LN10) / 400;

type Ratings = Record<string, Record<string, Record<string, number>>>;

/** A fit with only `perScenarioSide` filled in (scenario -> bot -> side -> logit). */
function handFit(perScenarioSide: Ratings): BtFit {
  return {
    global: {},
    perScenario: {},
    perScenarioSide,
    sideAdvantage: {},
    diagnostics: { converged: true, iterations: 0, gradNorm: 0 },
  };
}

/** Side `x` attacks in every scenario. */
const xAttacks = (): string => 'x';

/** One scenario with the given logits of `pass` and `bot` on sides x (attack) and y (defence). */
function scenarioOf(pass: [number, number], bot: [number, number]): Record<string, Record<string, number>> {
  return { pass: { x: pass[0], y: pass[1] }, bot: { x: bot[0], y: bot[1] } };
}

describe('relativeToPass', () => {
  it('RBL-002 puts pass at exactly 1000 in every group where it is rated', () => {
    const fit = handFit({
      s1: scenarioOf([0.3, -0.2], [0.9, 0.1]),
      s2: scenarioOf([-0.5, 0.4], [-0.1, 0.8]),
    });
    const rows = relativeToPass(fit, 'pass');
    const passRows = rows.filter((r) => r.bot === 'pass');
    expect(passRows).toHaveLength(4);
    for (const r of passRows) {
      expect(r.elo).toBe(1000);
      expect(r.logit).toBe(0);
      expect(r.note).toBeNull();
    }
  });

  it('RBL-002 keeps every difference between two bots of a group equal to the unshifted fit', () => {
    const per: Ratings = {
      s1: { pass: { x: 0.3, y: -0.2 }, a: { x: 0.9, y: 0.1 }, b: { x: -0.4, y: 0.6 } },
    };
    const rows = relativeToPass(handFit(per), 'pass');
    const at = (bot: string, side: string) => rows.find((r) => r.bot === bot && r.side === side)!;
    for (const side of ['x', 'y']) {
      const raw = (per['s1']!['a']![side]! - per['s1']!['b']![side]!);
      expect(at('a', side).logit - at('b', side).logit).toBeCloseTo(raw, 12);
      expect(at('a', side).elo - at('b', side).elo).toBeCloseTo((raw * 400) / Math.LN10, 9);
    }
  });

  it('RBL-002 keeps the raw rating with a note in a group without a pass rating', () => {
    const fit = handFit({
      s1: scenarioOf([0, 0], [0.5, 0.25]),
      // pass has no rating on side y of s2 and none at all in s3
      s2: { pass: { x: 0.1 }, bot: { x: 0.4, y: 0.7 } },
      s3: { bot: { x: 0.2, y: -0.3 } },
    });
    const rows = relativeToPass(fit, 'pass');
    const row = (c: string, side: string) => rows.find((r) => r.scenarioId === c && r.bot === 'bot' && r.side === side)!;
    expect(row('s1', 'x').note).toBeNull();
    expect(row('s2', 'x').note).toBeNull();
    expect(row('s2', 'y').note).toBe('no pass baseline');
    expect(row('s2', 'y').logit).toBe(0.7);
    expect(row('s2', 'y').elo).toBeCloseTo(toElo(0.7), 12);
    expect(row('s3', 'x').note).toBe('no pass baseline');
    expect(row('s3', 'y').logit).toBe(-0.3);
  });

  it('RBL-002 treats a pass that did not play in a group as having no baseline when told which groups were played', () => {
    const fit = handFit({ s1: scenarioOf([0, 0], [0.5, 0.25]) });
    const played = (c: string, bot: string, side: string): boolean => !(bot === 'pass' && side === 'y') && c === 's1';
    const rows = relativeToPass(fit, 'pass', played);
    const y = rows.find((r) => r.bot === 'bot' && r.side === 'y')!;
    expect(y.note).toBe('no pass baseline');
    expect(y.logit).toBe(0.25);
    expect(rows.find((r) => r.bot === 'bot' && r.side === 'x')!.note).toBeNull();
  });

  it('RBL-002 sorts the rows by scenario, bot and side', () => {
    const fit = handFit({ s2: scenarioOf([0, 0], [1, 1]), s1: scenarioOf([0, 0], [1, 1]) });
    const rows = relativeToPass(fit, 'pass');
    const keys = rows.map((r) => `${r.scenarioId}|${r.bot}|${r.side}`);
    expect(keys).toEqual([...keys].sort());
  });
});

describe('roleRatings', () => {
  it('RBL-003 weights every scenario equally (+100 and +200 Elo give 1150)', () => {
    const fit = handFit({
      s1: scenarioOf([0, 0], [logit(100), 0]),
      s2: scenarioOf([0.3, 0], [0.3 + logit(200), 0]),
    });
    const r = roleRatings(fit, 'pass', xAttacks, { minScenarios: 2 });
    const bot = r.attack.find((e) => e.bot === 'bot')!;
    expect(bot.scenarios).toBe(2);
    expect(bot.elo!).toBeCloseTo(1150, 9);
    expect(bot.logit!).toBeCloseTo(logit(150), 12);
    expect(bot.reason).toBeNull();
    // the defence side is the same as pass in both scenarios
    expect(r.defence.find((e) => e.bot === 'bot')!.elo!).toBeCloseTo(1000, 9);
  });

  it('RBL-003 separates attack and defence for a strong attacker that defends badly', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3']) per[c] = scenarioOf([0, 0], [1.2, -0.8]);
    const r = roleRatings(handFit(per), 'pass', xAttacks, { minScenarios: 3 });
    const bot = (role: 'attack' | 'defence') => r[role].find((e) => e.bot === 'bot')!;
    expect(bot('attack').elo!).toBeGreaterThan(1000);
    expect(bot('defence').elo!).toBeLessThan(1000);
    expect(bot('attack').elo!).toBeGreaterThan(bot('defence').elo!);
  });

  it('RBL-003 makes pass exactly 1000 in both roles with its scenario count and no interval', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3', 's4']) per[c] = scenarioOf([0.7, -0.4], [0.2, 0.9]);
    const r = roleRatings(handFit(per), 'pass', xAttacks, { minScenarios: 3 });
    for (const role of ['attack', 'defence'] as const) {
      const p = r[role].find((e) => e.bot === 'pass')!;
      expect(p.elo).toBe(1000);
      expect(p.logit).toBe(0);
      expect(p.scenarios).toBe(4);
      expect(p.reason).toBeNull();
    }
  });

  it('RBL-003 gives a dash and the reason to a bot with fewer than 3 scenarios in a role', () => {
    const per: Ratings = {
      s1: scenarioOf([0, 0], [0.5, 0.5]),
      s2: scenarioOf([0, 0], [0.5, 0.5]),
      s3: { pass: { x: 0, y: 0 } },
    };
    const r = roleRatings(handFit(per), 'pass', xAttacks, { minScenarios: 3 });
    for (const role of ['attack', 'defence'] as const) {
      const bot = r[role].find((e) => e.bot === 'bot')!;
      expect(bot.elo).toBeNull();
      expect(bot.logit).toBeNull();
      expect(bot.scenarios).toBe(2);
      expect(bot.reason).toBe('fewer than 3 scenarios in this role');
    }
  });

  it('RBL-003 does not count a scenario in which the bot or pass lacks the role', () => {
    const per: Ratings = {
      s1: scenarioOf([0, 0], [0.5, 0.5]),
      s2: scenarioOf([0, 0], [0.5, 0.5]),
      s3: scenarioOf([0, 0], [0.5, 0.5]),
      // the bot has no attacker rating here, pass has no defender rating in s5
      s4: { pass: { x: 0, y: 0 }, bot: { y: 0.5 } },
      s5: { pass: { x: 0 }, bot: { x: 0.5, y: 0.5 } },
    };
    const r = roleRatings(handFit(per), 'pass', xAttacks, { minScenarios: 3 });
    expect(r.attack.find((e) => e.bot === 'bot')!.scenarios).toBe(4);
    expect(r.defence.find((e) => e.bot === 'bot')!.scenarios).toBe(4);
    expect(r.attack.find((e) => e.bot === 'pass')!.scenarios).toBe(5);
    expect(r.defence.find((e) => e.bot === 'pass')!.scenarios).toBe(4);
  });

  it('RBL-003 takes the attacker of each scenario from attackerOf and the other side defends', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3']) per[c] = scenarioOf([0, 0], [1, -1]);
    const yAttacks = (): string => 'y';
    const r = roleRatings(handFit(per), 'pass', yAttacks, { minScenarios: 3 });
    expect(r.attack.find((e) => e.bot === 'bot')!.elo!).toBeCloseTo(toElo(-1), 9);
    expect(r.defence.find((e) => e.bot === 'bot')!.elo!).toBeCloseTo(toElo(1), 9);
  });

  it('RBL-003 leaves out a scenario without a known attacker and reports it', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3']) per[c] = scenarioOf([0, 0], [0.5, 0.5]);
    const r = roleRatings(handFit(per), 'pass', (c) => (c === 's3' ? undefined : 'x'), { minScenarios: 2 });
    expect(r.leftOut).toEqual(['s3']);
    expect(r.attack.find((e) => e.bot === 'bot')!.scenarios).toBe(2);
  });

  it('RBL-003 sorts Elo descending with the dashes last, then by bot key', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3']) {
      per[c] = { pass: { x: 0, y: 0 }, b: { x: 0.5, y: 0 }, a: { x: 0.5, y: 0 }, c: { x: 1, y: 0 } };
    }
    per['s4'] = { pass: { x: 0, y: 0 }, z: { x: 9, y: 9 } };
    const r = roleRatings(handFit(per), 'pass', xAttacks, { minScenarios: 3 });
    expect(r.attack.map((e) => e.bot)).toEqual(['c', 'a', 'b', 'pass', 'z']);
  });
});

describe('roleStatistic', () => {
  it('RBL-003 keys every relative group and every pooled role value', () => {
    const per: Ratings = {};
    for (const c of ['s1', 's2', 's3']) per[c] = scenarioOf([0, 0], [logit(100), logit(-50)]);
    per['s4'] = { bot: { x: 1, y: 1 } };
    const stat = roleStatistic('pass', xAttacks, 3)(handFit(per));
    expect(stat['group|s1|bot|x']).toBeCloseTo(logit(100), 12);
    expect(stat['group|s1|bot|y']).toBeCloseTo(logit(-50), 12);
    expect(stat['attack|bot']).toBeCloseTo(logit(100), 12);
    expect(stat['defence|bot']).toBeCloseTo(logit(-50), 12);
    // a group without a pass rating, and pass itself, have no relative key
    expect(stat['group|s4|bot|x']).toBeUndefined();
    expect(stat['attack|pass']).toBeUndefined();
  });

  it('RBL-003 leaves a pooled role value out below the minimum of scenarios', () => {
    const per: Ratings = { s1: scenarioOf([0, 0], [1, 1]), s2: scenarioOf([0, 0], [1, 1]) };
    const stat = roleStatistic('pass', xAttacks, 3)(handFit(per));
    expect(stat['attack|bot']).toBeUndefined();
    expect(stat['group|s1|bot|x']).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// buildLeaderboard

const STRENGTH: Record<string, number> = { pass: 0, random: 1, mid: 2, top: 3 };
const skilled = (x: string, y: string): 'a' | 'b' => ((STRENGTH[x] ?? 0) >= (STRENGTH[y] ?? 0) ? 'a' : 'b');

function roundRobin(scenarioId: string, bots: string[], perCell = 20) {
  return bots.flatMap((x) =>
    bots
      .filter((y) => y !== x)
      .flatMap((y) => fakeSeries(scenarioId, x, y, perCell, (i) => (i % 10 === 9 ? (skilled(x, y) === 'a' ? 'b' : 'a') : skilled(x, y)))),
  );
}

const BOTS = ['pass', 'random', 'mid', 'top'];
const SCENARIOS = ['sk-a', 'sk-b', 'sk-c'];
const records = () => SCENARIOS.flatMap((c) => roundRobin(c, BOTS));
const attackerOf = (): string => 'a';
const RESAMPLES = 4;
const build = (opts: LeaderboardOptions = {}, recs = records()): LeaderboardData => buildLeaderboard(recs, { resamples: RESAMPLES, ...opts });

const eloPair = (p: [number, number] | null) => p!;
const eloOf = (p: [number, number]): [number, number] => [toElo(p[0]), toElo(p[1])];

/** The rated games of decided records in the order and orientation `buildLeaderboard` feeds the fit (bot keys here are the ids). */
function ratedGames(recs: RecordSummary[]): RatedGame[] {
  return recs.map((rec) => {
    const [a, b] = Object.entries(rec.bots)
      .map(([side, spec]) => ({ bot: spec.id, side }))
      .sort((x, y) => (x.bot < y.bot ? -1 : x.bot > y.bot ? 1 : x.side < y.side ? -1 : 1));
    return { scenarioId: rec.scenarioId, botA: a!.bot, sideA: a!.side, botB: b!.bot, sideB: b!.side, scoreA: rec.result?.winner === a!.side ? 1 : 0 };
  });
}

describe('leaderboard roles', () => {
  it('RBL-003 builds the attack and defence leaderboards from attackerOf, pass at 1000 without an interval', () => {
    const d = build({ attackerOf });
    expect(d.anchor).toBe('pass');
    expect(d.roles.built).toBe(true);
    expect(d.roles.reason).toBeNull();
    expect(d.roles.minScenarios).toBe(3);
    expect(d.roles.attackerDefinition).toContain('victory');
    for (const rows of [d.roles.attack, d.roles.defence]) {
      expect(rows.map((r) => r.bot).sort()).toEqual([...BOTS].sort());
      const pass = rows.find((r) => r.bot === 'pass')!;
      expect(pass).toEqual({ bot: 'pass', elo: 1000, logit: 0, scenarios: 3, ci: null, ridgeRange: null, reason: null });
      const elos = rows.map((r) => r.elo!);
      expect(elos).toEqual([...elos].sort((x, y) => y - x));
      for (const r of rows.filter((x) => x.bot !== 'pass')) expect(r.scenarios).toBe(3);
    }
  });

  it('RBL-003 gives the pooled role intervals of the bootstrap of the same statistic (same games, seed and resamples)', () => {
    const recs = records();
    const d = build({ attackerOf }, recs);
    // independent bootstrap, run here with the default seed of the report's own call
    const played = (c: string, bot: string, side: string): boolean => ratedGames(recs).some((g) => g.scenarioId === c && ((g.botA === bot && g.sideA === side) || (g.botB === bot && g.sideB === side)));
    const independent = bootstrapBt(ratedGames(recs), { anchor: 'pass' }, RESAMPLES, 1, roleStatistic('pass', attackerOf, 3, played)).statistic!;
    let widest = 0;
    for (const role of ['attack', 'defence'] as const) {
      for (const r of d.roles[role].filter((x) => x.bot !== 'pass')) {
        const [lo, hi] = eloPair(r.ci);
        expect([lo, hi]).toEqual(eloOf(independent[`${role}|${r.bot}`]!));
        expect(lo).toBeLessThanOrEqual(r.elo! + 1e-9);
        expect(hi).toBeGreaterThanOrEqual(r.elo! - 1e-9);
        widest = Math.max(widest, hi - lo);
      }
    }
    expect(widest).toBeGreaterThan(0);
  });

  it('RBL-004 computes the ridge range from the refits at the global ridge factors (min and max with the point value)', () => {
    const recs = records();
    const d = build({ attackerOf }, recs);
    const stat = roleStatistic('pass', attackerOf, 3);
    const fits = [1, 0.25, 4].map((f) => fitBradleyTerry(ratedGames(recs), { anchor: 'pass', ridge: DEFAULT_RIDGE * f }));
    let widest = 0;
    for (const role of ['attack', 'defence'] as const) {
      for (const row of d.roles[role].filter((r) => r.bot !== 'pass')) {
        const values = fits.map((f) => stat(f)[`${role}|${row.bot}`]!);
        expect(row.logit!).toBeCloseTo(values[0]!, 9);
        const [rlo, rhi] = eloPair(row.ridgeRange);
        expect(rlo).toBeCloseTo(toElo(Math.min(...values)), 6);
        expect(rhi).toBeCloseTo(toElo(Math.max(...values)), 6);
        widest = Math.max(widest, rhi - rlo);
      }
    }
    expect(widest).toBeGreaterThan(0);
  });

  it('RBL-002 lists the relative groups with pass at 1000 and the bootstrap interval of each difference', () => {
    const recs = records();
    const d = build({ attackerOf }, recs);
    const independent = bootstrapBt(ratedGames(recs), { anchor: 'pass' }, RESAMPLES, 1, roleStatistic('pass', attackerOf, 3)).statistic!;
    expect(d.relativeGroups.length).toBe(SCENARIOS.length * BOTS.length * 2);
    const keys = d.relativeGroups.map((g) => `${g.scenarioId}|${g.bot}|${g.side}`);
    expect(keys).toEqual([...keys].sort());
    let widest = 0;
    for (const g of d.relativeGroups) {
      expect(g.note).toBeNull();
      if (g.bot === 'pass') {
        expect(g.elo).toBe(1000);
        expect(g.ci).toBeNull();
      } else {
        const [lo, hi] = eloPair(g.ci);
        expect([lo, hi]).toEqual(eloOf(independent[`group|${g.scenarioId}|${g.bot}|${g.side}`]!));
        expect(lo).toBeLessThanOrEqual(g.elo + 1e-9);
        expect(hi).toBeGreaterThanOrEqual(g.elo - 1e-9);
        widest = Math.max(widest, hi - lo);
      }
    }
    expect(widest).toBeGreaterThan(0);
  });

  it('RBL-004 is deterministic: two builds with the same options give a deep-equal roles block and relative groups', () => {
    const one = build({ attackerOf });
    const two = build({ attackerOf });
    expect(two.roles).toEqual(one.roles);
    expect(two.relativeGroups).toEqual(one.relativeGroups);
  });

  it('RBL-004 leaves the global and side intervals as a bootstrap without any statistic hook gives them', () => {
    const recs = records();
    const withRoles = build({ attackerOf }, recs);
    const without = build({}, recs);
    const plain = bootstrapBt(ratedGames(recs), { anchor: 'pass' }, RESAMPLES, 1);
    expect(plain.statistic).toBeUndefined();
    for (const d of [withRoles, without]) {
      expect(d.ci.global).toEqual(plain.global);
      expect(d.ci.perScenarioSide).toEqual(plain.perScenarioSide);
    }
    expect(withRoles.fit).toEqual(without.fit);
    expect(withRoles.ridgeRange).toEqual(without.ridgeRange);
  });

  it('RBL-003 builds no role leaderboards without attackerOf, but keeps the relative groups', () => {
    const d = build();
    expect(d.roles.built).toBe(false);
    expect(d.roles.reason).toBe('the attacker side of the scenarios is unknown (no attackerOf given)');
    expect(d.roles.attack).toEqual([]);
    expect(d.roles.defence).toEqual([]);
    expect(d.relativeGroups.length).toBeGreaterThan(0);
    expect(d.relativeGroups.every((g) => g.note === null)).toBe(true);
  });

  it('RBL-003 builds no role leaderboards when pass is not rated, names the anchor reason and keeps raw groups', () => {
    const recs = SCENARIOS.flatMap((c) => roundRobin(c, ['random', 'mid', 'top']));
    const d = build({ attackerOf }, recs);
    expect(d.anchorNote).not.toBeNull();
    expect(d.roles.built).toBe(false);
    expect(d.roles.reason).toBe(d.anchorNote);
    expect(d.roles.attack).toEqual([]);
    expect(d.roles.defence).toEqual([]);
    expect(d.relativeGroups.length).toBe(SCENARIOS.length * 3 * 2);
    for (const g of d.relativeGroups) {
      expect(g.note).toBe('no pass baseline');
      expect(g.elo).toBeCloseTo(toElo(d.fit.perScenarioSide[g.scenarioId]![g.bot]![g.side]!), 9);
    }
  });

  it('RBL-003 gives a bot that played in fewer than 3 scenarios a dash with the reason, and ignores scenarios it did not play', () => {
    const recs = [
      ...records(),
      ...['sk-a', 'sk-b'].flatMap((c) => [...fakeSeries(c, 'late', 'pass', 10, () => 'a'), ...fakeSeries(c, 'pass', 'late', 10, () => 'b')]),
    ];
    const d = build({ attackerOf }, recs);
    for (const rows of [d.roles.attack, d.roles.defence]) {
      const late = rows.find((r) => r.bot === 'late')!;
      expect(late.scenarios).toBe(2);
      expect(late.elo).toBeNull();
      expect(late.ci).toBeNull();
      expect(late.ridgeRange).toBeNull();
      expect(late.reason).toBe('fewer than 3 scenarios in this role');
    }
    // rows of 'late' in sk-c are not listed as groups: it did not play there
    expect(d.relativeGroups.some((g) => g.bot === 'late' && g.scenarioId === 'sk-c')).toBe(false);
  });

  it('RBL-003 leaves a scenario with an unknown attacker out of the role leaderboards and counts it in the reason', () => {
    const d = build({ attackerOf: (c) => (c === 'sk-c' ? undefined : 'a') });
    expect(d.roles.built).toBe(true);
    expect(d.roles.reason).toContain('sk-c');
    expect(d.roles.attack.find((r) => r.bot === 'top')!.scenarios).toBe(2);
    expect(d.roles.attack.find((r) => r.bot === 'top')!.elo).toBeNull();
  });

  it('RBL-003 builds nothing when no rated scenario has a known attacker', () => {
    const d = build({ attackerOf: () => undefined });
    expect(d.roles.built).toBe(false);
    expect(d.roles.reason).toContain('sk-a');
    expect(d.roles.attack).toEqual([]);
  });

  it('RBL-003 leaves nothing built when nothing was rated', () => {
    const d = build({ attackerOf }, []);
    expect(d.roles.built).toBe(false);
    expect(d.roles.reason).not.toBeNull();
    expect(d.relativeGroups).toEqual([]);
  });
});

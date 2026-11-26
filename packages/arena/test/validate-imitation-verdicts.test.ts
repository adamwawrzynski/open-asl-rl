import { describe, expect, it } from 'vitest';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import type { SearchGame } from '../src/validate/search-verdicts';
import type { ClusterStats } from '../src/validate/stats';
import {
  IMITATION_THRESHOLDS,
  checkPC1,
  checkPC2,
  checkPC3,
  checkPC4,
  checkPC5,
  checkPC6,
  checkPC7,
  decideImitation,
  type ClusterStatsFn,
  type ImitationEvidence,
} from '../src/validate/imitation-verdicts';

// ---- fixtures

/** Games of an arm: `scenarios` x `seeds` x plain/mirrored; `win(scenario, seedIndex, mirror)` decides each one. */
function games(
  seeds: number,
  win: (scenario: string, k: number, mirror: boolean) => boolean,
  cost: (scenario: string, k: number, mirror: boolean) => number | null = () => 1,
  scenarios: readonly string[] = SEARCH_SCENARIOS,
): SearchGame[] {
  const out: SearchGame[] = [];
  for (const scenario of scenarios) {
    for (let k = 0; k < seeds; k++) {
      for (const mirror of [false, true]) out.push({ scenario, seed: `r5acc-${k}`, mirror, win: win(scenario, k, mirror), capped: false, failed: false, coreSeconds: cost(scenario, k, mirror) });
    }
  }
  return out;
}

const CANARIES = searchCanaries();
const half = (_: string, k: number): boolean => k % 2 === 0;

interface Costs {
  student: number;
  h2: number;
  teacher: number;
}
const ZERO = { engineRejections: 0, fallbacks: 0, swallowedErrors: 0 };

/** An evidence in which every arm wins half of its games in the same ones, nothing failed or capped; core-seconds per arm as given. */
function evidence(over: Partial<ImitationEvidence> = {}, costs: Costs = { student: 2, h2: 1, teacher: 10 }): ImitationEvidence {
  return {
    att: { student: games(3, half, () => costs.student), h2: games(3, half, () => costs.h2), teacher: games(3, half, () => costs.teacher) },
    pass: { student: games(3, half, () => costs.student), h2: games(3, half, () => costs.h2) },
    def: { student: games(3, half, () => costs.student), h2: games(3, half, () => costs.h2) },
    canaries: CANARIES,
    teacherKind: 'search',
    integrity: { ...ZERO },
    ...over,
  };
}

const stat = (diff: number, lo: number, hi = lo + 0.1, n = 10, clusters = 5): ClusterStats => ({ n, clusters, aRate: 0.5 + diff, bRate: 0.5, diff, lo, hi, resamples: 1, level: 0.95 });
type Row = { diff: number; lo: number; hi?: number };
/** A stand-in for the bootstrap: the numbers of each check by name (the games and clusters are those of the data). */
function stub(table: Record<string, Row>): ClusterStatsFn {
  return (clusters, name) => {
    const row = table[name] ?? { diff: 0.5, lo: 0.4 };
    return stat(row.diff, row.lo, row.hi, clusters.flat().length, clusters.length);
  };
}
/** The student a little below the default H2 and the teacher well above it: PC2 applies and the student closes 0.5 of the teacher's gain exactly. */
const GOOD: Record<string, Row> = { PC1: { diff: 0.06, lo: 0.01, hi: 0.11 }, teacher: { diff: 0.12, lo: 0.05, hi: 0.19 }, PC4: { diff: 0, lo: -0.01 }, PC5: { diff: 0, lo: -0.02 } };
const judge = (e: ImitationEvidence, table: Record<string, Row> = GOOD) => decideImitation(e, { seed: 'r5acc|imitation', stats: stub(table) });

describe('IME-004 thresholds', () => {
  it('[IME-004] are the ones of the requirement, and the delivery gain of IME-005', () => {
    expect(IMITATION_THRESHOLDS.pc1.minLower).toBe(-0.05);
    expect(IMITATION_THRESHOLDS.pc2).toEqual({ minTeacherGain: 0.05, minShare: 0.5 });
    expect(IMITATION_THRESHOLDS.pc3).toEqual({ search: { maxRatio: 0.25 }, heuristic2: { maxRatio: 2 } });
    expect(IMITATION_THRESHOLDS.pc4.minLower).toBe(-0.02);
    expect(IMITATION_THRESHOLDS.pc5.minLower).toBe(-0.05);
    expect(IMITATION_THRESHOLDS.pc7).toEqual({ games: 20, maxLoss: 2 });
    expect(IMITATION_THRESHOLDS.gain.minGain).toBe(0.05);
  });
});

describe('IME-004 PC1 strength, PC4 pass guard, PC5 defender guard: the lower bound of a paired cluster interval', () => {
  it('[IME-004] PC1 passes above -0.05 and fails at exactly -0.05 or below (strict)', () => {
    expect(checkPC1(stat(-0.02, -0.049)).verdict).toBe('pass');
    expect(checkPC1(stat(-0.02, -0.05)).verdict).toBe('fail');
    const bad = checkPC1(stat(-0.2, -0.3, -0.1));
    expect(bad.verdict).toBe('fail');
    expect(bad.reason).toMatch(/-0\.3000/);
    expect(bad).toMatchObject({ id: 'PC1', diff: -0.2, ciLo: -0.3, ciHi: -0.1 });
  });

  it('[IME-004] PC4 (the student against pass minus default H2): the lower bound must be above -0.02, so a loss of 0.03 fails', () => {
    expect(checkPC4(stat(0, -0.019)).verdict).toBe('pass');
    expect(checkPC4(stat(-0.01, -0.02)).verdict).toBe('fail');
    expect(checkPC4(stat(-0.03, -0.05)).verdict).toBe('fail');
    expect(checkPC4(stat(-0.03, -0.05)).id).toBe('PC4');
  });

  it('[IME-004] PC5 (the student as defender minus default H2): the lower bound must be above -0.05, so a loss of 0.08 fails', () => {
    expect(checkPC5(stat(0, -0.049)).verdict).toBe('pass');
    expect(checkPC5(stat(-0.08, -0.11, -0.05)).verdict).toBe('fail');
    expect(checkPC5(stat(-0.08, -0.11, -0.05)).id).toBe('PC5');
  });
});

describe('IME-004 PC2 teacher gap', () => {
  const s = (gain: number): { gain: number; lo: number; hi: number } => ({ gain, lo: gain - 0.1, hi: gain + 0.1 });
  const t = (gain: number, lo = 0.01): { gain: number; lo: number; hi: number } => ({ gain, lo, hi: gain + 0.1 });

  it('[IME-004] teacher gain 0.12 and the student closes 0.04 of it: the share is 0.33 and PC2 fails', () => {
    const r = checkPC2(s(0.04), t(0.12));
    expect(r.verdict).toBe('fail');
    expect(r.share).toBeCloseTo(1 / 3, 12);
    expect(r.reason).toMatch(/0\.33/);
  });

  it('[IME-004] a share of exactly 0.5 passes; just below fails', () => {
    expect(checkPC2(s(0.06), t(0.12)).verdict).toBe('pass');
    expect(checkPC2(s(0.0599), t(0.12)).verdict).toBe('fail');
    expect(checkPC2(s(0.09), t(0.12)).share).toBeCloseTo(0.75, 12);
  });

  it('[IME-004] a student that is worse than the default H2 has a negative share and fails', () => {
    const r = checkPC2(s(-0.03), t(0.12));
    expect(r.verdict).toBe('fail');
    expect(r.share).toBeLessThan(0);
  });

  it('[IME-004] teacher gain 0.02 is "not applicable" and the reason says why (gain under 0.05)', () => {
    const r = checkPC2(s(0), t(0.02));
    expect(r.verdict).toBe('not applicable');
    expect(r.reason).toMatch(/not applicable/);
    expect(r.reason).toMatch(/0\.02/);
    expect(r.reason).toMatch(/0\.05/);
    expect(r.share).toBeNull();
  });

  it('[IME-004] a teacher gain of 0.05 or more whose interval does not exceed 0 is "not applicable" too, and says so', () => {
    const r = checkPC2(s(0.02), t(0.08, 0));
    expect(r.verdict).toBe('not applicable');
    expect(r.reason).toMatch(/interval/);
    expect(checkPC2(s(0.02), t(0.08, -0.01)).verdict).toBe('not applicable');
  });

  it('[IME-004] a teacher gain of exactly 0.05 with the interval above 0 applies', () => {
    expect(checkPC2(s(0.03), t(0.05)).verdict).toBe('pass');
    expect(checkPC2(s(0.02), t(0.05)).verdict).toBe('fail');
  });
});

describe('IME-004 PC3 cost by the kind of the teacher', () => {
  it('[IME-004] a search teacher: the student median may be at most 0.25 of the teacher\'s (0.30 fails, exactly 0.25 passes)', () => {
    expect(checkPC3(3, 10, 'search').verdict).toBe('fail');
    expect(checkPC3(2.5, 10, 'search').verdict).toBe('pass');
    expect(checkPC3(2, 10, 'search').verdict).toBe('pass');
    const r = checkPC3(3, 10, 'search');
    expect(r).toMatchObject({ id: 'PC3', studentMedian: 3, referenceMedian: 10, maxRatio: 0.25, reference: 'teacher' });
    expect(r.ratio).toBeCloseTo(0.3, 12);
    expect(r.reason).toMatch(/0\.30/);
  });

  it('[IME-004] a Heuristic 2 variant teacher: at most 2 times the default Heuristic 2\'s median (2.5 fails, exactly 2 passes)', () => {
    expect(checkPC3(2.5, 1, 'heuristic2').verdict).toBe('fail');
    expect(checkPC3(2, 1, 'heuristic2').verdict).toBe('pass');
    expect(checkPC3(1, 1, 'heuristic2').verdict).toBe('pass');
    expect(checkPC3(2.5, 1, 'heuristic2')).toMatchObject({ maxRatio: 2, reference: 'default Heuristic 2' });
  });

  it('[IME-004] the rule differs by kind: the same ratio 0.30 passes for a Heuristic 2 teacher and fails for a search teacher', () => {
    expect(checkPC3(0.3, 1, 'heuristic2').verdict).toBe('pass');
    expect(checkPC3(3, 10, 'search').verdict).toBe('fail');
  });

  it('[IME-004] an unknown median (no game with a record) fails; a zero reference with a positive student cost fails', () => {
    expect(checkPC3(Number.NaN, 10, 'search').verdict).toBe('fail');
    expect(checkPC3(1, Number.NaN, 'search').verdict).toBe('fail');
    expect(checkPC3(1, 0, 'heuristic2').verdict).toBe('fail');
    expect(checkPC3(0, 0, 'heuristic2').verdict).toBe('pass');
  });
});

describe('IME-004 PC6 integrity of the student arm', () => {
  it('[IME-004] passes with zero failed, zero capped, zero engine rejections, zero fall-backs and zero swallowed errors', () => {
    const e = evidence();
    expect(checkPC6(e)).toMatchObject({ id: 'PC6', verdict: 'pass', failedGames: 0, cappedGames: 0, engineRejections: 0, fallbacks: 0, swallowedErrors: 0 });
  });

  it('[IME-004] each of the five fails it alone and is named', () => {
    const mark = (list: SearchGame[], patch: Partial<SearchGame>): SearchGame[] => list.map((g, i) => (i === 0 ? { ...g, ...patch } : g));
    const cases: [string, ImitationEvidence, RegExp][] = [
      ['failed', evidence({ att: { ...evidence().att, student: mark(evidence().att.student, { failed: true, win: false, coreSeconds: null }) } }), /failed/],
      ['capped', evidence({ def: { ...evidence().def, student: mark(evidence().def.student, { capped: true, win: false }) } }), /capped/],
      ['rejections', evidence({ integrity: { ...ZERO, engineRejections: 1 } }), /rejection/],
      ['fallbacks', evidence({ integrity: { ...ZERO, fallbacks: 2 } }), /fall-?back/],
      ['swallowed', evidence({ integrity: { ...ZERO, swallowedErrors: 3 } }), /swallowed/],
    ];
    for (const [name, e, pattern] of cases) {
      const r = checkPC6(e);
      expect(r.verdict, name).toBe('fail');
      expect(r.reason, name).toMatch(pattern);
    }
  });

  it('[IME-004] PC6 reads both swallowedErrors and fallbacks: a scorer failure counted in one of them only still fails (the fork counts it in swallowedErrors, not in fallbacks)', () => {
    expect(checkPC6(evidence({ integrity: { ...ZERO, swallowedErrors: 1 } })).verdict).toBe('fail');
    expect(checkPC6(evidence({ integrity: { ...ZERO, fallbacks: 1 } })).verdict).toBe('fail');
    expect(judge(evidence({ integrity: { ...ZERO, swallowedErrors: 1 } })).verdict).toBe('rejected');
    expect(judge(evidence({ integrity: { ...ZERO, fallbacks: 1 } })).verdict).toBe('rejected');
  });

  it('[IME-004] only the student arm counts: failed or capped games of the comparators do not fail PC6 (they make the result open instead)', () => {
    const e = evidence();
    e.att.teacher[0] = { ...e.att.teacher[0]!, failed: true, win: false, coreSeconds: null };
    e.att.h2[1] = { ...e.att.h2[1]!, capped: true, win: false };
    expect(checkPC6(e).verdict).toBe('pass');
  });
});

describe('IME-004 PC7 canaries, pooled over 20 games', () => {
  /** The canary games of ATT with the student winning `fewer` of the first 20 games less than the default H2 (the default H2 wins every one of them). */
  function canaryGames(studentWinsFirst20: number): { student: SearchGame[]; h2: SearchGame[] } {
    const h2 = games(3, () => true, () => 1);
    const order = (g: SearchGame): [number, number, number] => [Number(g.seed.split('-')[1]), g.mirror ? 1 : 0, CANARIES.indexOf(g.scenario)];
    const first20 = h2
      .filter((g) => CANARIES.includes(g.scenario))
      .sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1] || order(a)[2] - order(b)[2])
      .slice(0, 20)
      .map((g) => `${g.scenario}|${g.seed}|${g.mirror}`);
    let wins = 0;
    const student = h2.map((g) => {
      const key = `${g.scenario}|${g.seed}|${g.mirror}`;
      const inFirst = first20.indexOf(key);
      if (inFirst === -1) return { ...g };
      const win = wins < studentWinsFirst20;
      wins += win ? 1 : 0;
      return { ...g, win };
    });
    return { student, h2 };
  }

  it('[IME-004] the student wins 3 fewer of the 20 canary games than the default H2: PC7 fails; 2 fewer passes', () => {
    const a = canaryGames(17);
    const r = checkPC7(a.student, a.h2, CANARIES);
    expect(r).toMatchObject({ id: 'PC7', verdict: 'fail', games: 20, studentWins: 17, defaultWins: 20, loss: 3 });
    const b = canaryGames(18);
    expect(checkPC7(b.student, b.h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 2 });
    const c = canaryGames(20);
    expect(checkPC7(c.student, c.h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 0 });
  });

  it('[IME-004] it is pooled over the 20 games, not per scenario: three scenarios each 1 fewer win is 3 fewer and fails, while 2 fewer in one scenario alone passes', () => {
    const h2 = games(3, () => true, () => 1);
    const lose = (scenarios: Record<string, number>): SearchGame[] => {
      const left = { ...scenarios };
      return h2.map((g) => {
        if ((left[g.scenario] ?? 0) > 0 && g.seed === 'r5acc-0' && !g.mirror) {
          left[g.scenario]!--;
          return { ...g, win: false };
        }
        return { ...g };
      });
    };
    const three = lose({ [CANARIES[0]!]: 1, [CANARIES[1]!]: 1, [CANARIES[2]!]: 1 });
    expect(checkPC7(three, h2, CANARIES)).toMatchObject({ verdict: 'fail', loss: 3 });
    const two = lose({ [CANARIES[0]!]: 1, [CANARIES[1]!]: 1 });
    expect(checkPC7(two, h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 2 });
  });

  it('[IME-004] the 20 games are the first 20 canary games of ATT by seed number, plain before mirrored (the rule of VC4); a loss in a later game does not count', () => {
    const h2 = games(3, () => true, () => 1);
    const student = h2.map((g) => (g.seed === 'r5acc-2' ? { ...g, win: false } : { ...g }));
    expect(checkPC7(student, h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 0 });
    const early = h2.map((g) => (g.seed === 'r5acc-0' && CANARIES.includes(g.scenario) ? { ...g, win: false } : { ...g }));
    expect(checkPC7(early, h2, CANARIES).verdict).toBe('fail');
  });

  it('[IME-004] within one seed the plain games come before the mirrored ones: with 16 canary games on seed 0, the 4 left of the 20 are the PLAIN games of the first 4 canary scenarios on seed 1', () => {
    const h2 = games(3, () => true, () => 1);
    const lose = (scenarios: string[]): SearchGame[] => h2.map((g) => (g.seed === 'r5acc-1' && !g.mirror && scenarios.includes(g.scenario) ? { ...g, win: false } : { ...g }));
    expect(checkPC7(lose(CANARIES.slice(1, 4)), h2, CANARIES)).toMatchObject({ verdict: 'fail', loss: 3 });
    const mirroredLoss = h2.map((g) => (g.seed === 'r5acc-1' && g.mirror && CANARIES.slice(0, 4).includes(g.scenario) ? { ...g, win: false } : { ...g }));
    expect(checkPC7(mirroredLoss, h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 0 });
  });

  it('[IME-004] only the canary scenarios are looked at: losses in other scenarios do not count', () => {
    const h2 = games(3, () => true, () => 1);
    const student = h2.map((g) => (CANARIES.includes(g.scenario) ? { ...g } : { ...g, win: false }));
    expect(checkPC7(student, h2, CANARIES)).toMatchObject({ verdict: 'pass', loss: 0 });
  });

  it('[IME-004] fewer than 20 canary games fails (a verdict never passes on less than it names); an empty canary list passes vacuously and says so', () => {
    const few = games(1, () => true, () => 1, CANARIES.slice(0, 2));
    expect(checkPC7(few, few, CANARIES)).toMatchObject({ verdict: 'fail', games: 4 });
    expect(checkPC7(few, few, CANARIES).reason).toMatch(/fewer than 20|4 games/);
    const all = games(3, () => true, () => 1);
    const none = checkPC7(all, all, []);
    expect(none.verdict).toBe('pass');
    expect(none.reason).toMatch(/no canary/);
  });

  it('[IME-004] the arms must hold the same games: an unmatched or duplicated game is an error, not a silent skip', () => {
    const all = games(3, () => true, () => 1);
    expect(() => checkPC7(all.slice(1), all, CANARIES)).toThrow(/differ|unmatched/);
    expect(() => checkPC7([...all.slice(1), all[1]!], all, CANARIES)).toThrow(/twice|unmatched/);
  });

  it('[IME-004] the per-scenario counts of the selected games are listed (they sum to the 20)', () => {
    const h2 = games(3, () => true, () => 1);
    const r = checkPC7(h2, h2, CANARIES);
    expect(r.rows.reduce((s, x) => s + x.games, 0)).toBe(20);
    expect(r.rows.every((x) => CANARIES.includes(x.scenario))).toBe(true);
  });
});

describe('IME-004 the verdict and its precedence', () => {
  const failedGame = (g: SearchGame): SearchGame => ({ ...g, failed: true, win: false, coreSeconds: null });
  const cappedGame = (g: SearchGame): SearchGame => ({ ...g, capped: true, win: false });

  it('[IME-004] accepted: every check passes, PC2 applies and holds; the report line names the verdict and the gain over default H2 and the delivery eligibility', () => {
    const d = judge(evidence());
    expect(d).toMatchObject({ verdict: 'accepted', accepted: true, message: 'accepted', summary: 'accepted' });
    expect(d.pc2.verdict).toBe('pass');
    expect(d.pc3.verdict).toBe('pass');
    expect(d.gainOverH2).toMatchObject({ gain: 0.06, ciLo: 0.01 });
    expect(d.teacherGain).toMatchObject({ gain: 0.12, ciLo: 0.05 });
    expect(d.completeness.complete).toBe(true);
  });

  it('[IME-004] accepted with PC2 "not applicable" (a teacher gain of 0.02)', () => {
    const d = judge(evidence(), { ...GOOD, PC1: { diff: 0, lo: -0.02 }, teacher: { diff: 0.02, lo: -0.02, hi: 0.06 } });
    expect(d.pc2.verdict).toBe('not applicable');
    expect(d.verdict).toBe('accepted');
  });

  it('[IME-004] strength failure: the student far below the default H2 fails PC1, the verdict is rejected and the summary is "no accepted improvement"', () => {
    const d = judge(evidence(), { ...GOOD, PC1: { diff: -0.3, lo: -0.4, hi: -0.2 } });
    expect(d.pc1.verdict).toBe('fail');
    expect(d.verdict).toBe('rejected');
    expect(d.summary).toBe('no accepted improvement');
    expect(d.accepted).toBe(false);
  });

  it('[IME-004] each of PC2, PC3, PC4, PC5, PC7 failing alone rejects', () => {
    expect(judge(evidence(), { ...GOOD, PC1: { diff: 0.04, lo: 0.01 } }).verdict).toBe('rejected'); // PC2: 0.04 of 0.12
    expect(judge(evidence({}, { student: 5, h2: 1, teacher: 10 })).verdict).toBe('rejected'); // PC3: 0.5 of the teacher's median
    expect(judge(evidence(), { ...GOOD, PC4: { diff: -0.03, lo: -0.05 } }).verdict).toBe('rejected');
    expect(judge(evidence(), { ...GOOD, PC5: { diff: -0.08, lo: -0.11 } }).verdict).toBe('rejected');
    const h2 = games(3, () => true, () => 1);
    const lose = h2.map((g) => (g.seed === 'r5acc-0' && CANARIES.includes(g.scenario) ? { ...g, win: false } : { ...g }));
    expect(judge(evidence({ att: { student: lose, h2, teacher: games(3, () => true, () => 10) } })).pc7.verdict).toBe('fail');
    expect(judge(evidence({ att: { student: lose, h2, teacher: games(3, () => true, () => 10) } })).verdict).toBe('rejected');
  });

  it('[IME-004] a capped student game gives rejected', () => {
    const e = evidence();
    e.pass.student[0] = cappedGame(e.pass.student[0]!);
    const d = judge(e);
    expect(d.verdict).toBe('rejected');
    expect(d.completeness.studentCapped).toBe(1);
    expect(d.pc6.verdict).toBe('fail');
  });

  it('[IME-004] a failed or timed-out game gives "insufficient data (rerun the same --out)", in the student arm and in any other arm, whatever the checks say', () => {
    for (const where of ['student', 'h2', 'teacher'] as const) {
      const e = evidence();
      e.att[where][0] = failedGame(e.att[where][0]!);
      const d = judge(e);
      expect(d.verdict, where).toBe('insufficient data');
      expect(d.message, where).toBe('insufficient data (rerun the same --out)');
      expect(d.summary, where).toBe('insufficient data (rerun the same --out)');
      expect(d.completeness.complete, where).toBe(false);
      expect(d.accepted, where).toBe(false);
    }
    const e = evidence();
    e.def.h2[0] = failedGame(e.def.h2[0]!);
    expect(judge(e).verdict).toBe('insufficient data');
    const f = evidence();
    f.pass.student[3] = failedGame(f.pass.student[3]!);
    // even when a check also fails
    expect(judge(f, { ...GOOD, PC1: { diff: -0.3, lo: -0.4 } }).verdict).toBe('insufficient data');
  });

  it('[IME-004] a capped game of a comparator arm (default H2 or the teacher) is treated as a failed one: insufficient data', () => {
    for (const arm of ['h2', 'teacher'] as const) {
      const e = evidence();
      e.att[arm][0] = cappedGame(e.att[arm][0]!);
      const d = judge(e);
      expect(d.verdict, arm).toBe('insufficient data');
      expect(d.completeness.comparatorCapped, arm).toBe(1);
    }
    const e = evidence();
    e.def.h2[2] = cappedGame(e.def.h2[2]!);
    expect(judge(e).verdict).toBe('insufficient data');
  });

  it('[IME-004] both at once, a capped student game and a failed game, gives rejected', () => {
    const e = evidence();
    e.pass.student[0] = cappedGame(e.pass.student[0]!);
    e.att.teacher[0] = failedGame(e.att.teacher[0]!);
    expect(judge(e).verdict).toBe('rejected');
    const g = evidence();
    g.att.student[0] = cappedGame(g.att.student[0]!);
    g.def.student[1] = failedGame(g.def.student[1]!);
    expect(judge(g).verdict).toBe('rejected');
  });

  it('[IME-004] a student failed game is never accepted: PC6 fails with the placeholder', () => {
    const e = evidence();
    e.att.student[0] = failedGame(e.att.student[0]!);
    const d = judge(e);
    expect(d.pc6.verdict).toBe('fail');
    expect(d.verdict).toBe('insufficient data');
  });

  it('[IME-004] swallowed errors and fall-backs without any failed or capped game give rejected (not insufficient data)', () => {
    expect(judge(evidence({ integrity: { ...ZERO, swallowedErrors: 1 } })).verdict).toBe('rejected');
    expect(judge(evidence({ integrity: { ...ZERO, fallbacks: 1 } })).verdict).toBe('rejected');
    expect(judge(evidence({ integrity: { ...ZERO, engineRejections: 1 } })).verdict).toBe('rejected');
  });

  it('[IME-004] the cost rule follows the teacher kind in the verdict: ratio 0.30 of a search teacher rejects, ratio 2.5 of a Heuristic 2 variant rejects', () => {
    const search = judge(evidence({ teacherKind: 'search' }, { student: 3, h2: 1, teacher: 10 }));
    expect(search.pc3).toMatchObject({ verdict: 'fail', reference: 'teacher' });
    expect(search.verdict).toBe('rejected');
    const heur = judge(evidence({ teacherKind: 'heuristic2' }, { student: 2.5, h2: 1, teacher: 1.2 }));
    expect(heur.pc3).toMatchObject({ verdict: 'fail', reference: 'default Heuristic 2' });
    expect(heur.verdict).toBe('rejected');
    expect(judge(evidence({ teacherKind: 'heuristic2' }, { student: 2, h2: 1, teacher: 1.2 })).pc3.verdict).toBe('pass');
  });

  it('[IME-004] the numbers of every arm are kept: win rate, median and p90 core-seconds', () => {
    const d = judge(evidence());
    expect(Object.keys(d.arms).sort()).toEqual(['att.h2', 'att.student', 'att.teacher', 'def.h2', 'def.student', 'pass.h2', 'pass.student']);
    expect(d.arms['att.student']).toMatchObject({ games: 28 * 3, median: 2 });
    expect(d.arms['att.teacher']!.median).toBe(10);
  });
});

describe('IME-005 delivery eligibility', () => {
  it('[IME-005] accepted with a gain of 0.08 and a lower bound above 0 is eligible', () => {
    const d = judgeWith({ PC1: { diff: 0.08, lo: 0.01, hi: 0.15 }, teacher: { diff: 0.12, lo: 0.05 } });
    expect(d.deliveryEligible).toBe(true);
    expect(d.deliveryNote).toMatch(/better than plain Heuristic 2/);
    expect(d.deliveryNote).toMatch(/0\.08/);
  });

  it('[IME-005] accepted with a gain of 0.03 is not eligible and the note says the student is cheaper but not stronger', () => {
    const d = judgeWith({ PC1: { diff: 0.03, lo: -0.01, hi: 0.07 }, teacher: { diff: 0.02, lo: -0.02 } });
    expect(d.verdict).toBe('accepted');
    expect(d.deliveryEligible).toBe(false);
    expect(d.deliveryNote).toMatch(/cheaper but not stronger/);
  });

  it('[IME-005] a gain of exactly 0.05 with a lower bound above 0 is eligible; the same gain with a lower bound of 0 is not', () => {
    expect(judgeWith({ PC1: { diff: 0.05, lo: 0.001 }, teacher: { diff: 0.02, lo: -0.02 } }).deliveryEligible).toBe(true);
    expect(judgeWith({ PC1: { diff: 0.05, lo: 0 }, teacher: { diff: 0.02, lo: -0.02 } }).deliveryEligible).toBe(false);
  });

  it('[IME-005] rejected and insufficient data are never eligible, whatever the gain', () => {
    const rejected = decideImitation(evidence({ integrity: { ...ZERO, fallbacks: 1 } }), { stats: stub({ ...GOOD, PC1: { diff: 0.2, lo: 0.1 } }) });
    expect(rejected.deliveryEligible).toBe(false);
    expect(rejected.deliveryNote).toBe('not accepted');
    const e = evidence();
    e.att.teacher[0] = { ...e.att.teacher[0]!, failed: true, win: false, coreSeconds: null };
    expect(decideImitation(e, { stats: stub({ ...GOOD, PC1: { diff: 0.2, lo: 0.1 } }) }).deliveryEligible).toBe(false);
  });

  function judgeWith(table: Record<string, Row>) {
    return decideImitation(evidence(), { stats: stub({ ...GOOD, ...table }) });
  }
});

describe('IME-004 the guards through the real bootstrap: PC4 reads the pass games and PC5 the defender games, student against default H2', () => {
  /** All arms win half of the games in ATT; PASS and DEF as given. The bootstrap is the real one with a fixed seed (no stand-in keyed by the name of the check). */
  const world = (pass: [(k: number) => boolean, (k: number) => boolean], def: [(k: number) => boolean, (k: number) => boolean]): ImitationEvidence =>
    evidence({
      pass: { student: games(3, (_, k) => pass[0](k)), h2: games(3, (_, k) => pass[1](k)) },
      def: { student: games(3, (_, k) => def[0](k)), h2: games(3, (_, k) => def[1](k)) },
    });
  const real = (e: ImitationEvidence) => decideImitation(e, { seed: 'r5acc|imitation', resamples: 200 });
  const never = (): boolean => false;
  const always = (): boolean => true;
  const evenK = (k: number): boolean => k % 2 === 0;

  it('[IME-004] the student loses on PASS only: PC4 fails with a negative difference, PC5 passes with 0; the verdict is rejected', () => {
    const d = real(world([never, always], [evenK, evenK]));
    expect(d.pc4).toMatchObject({ verdict: 'fail', diff: -1, games: 84, clusters: 42 });
    expect(d.pc4.ciLo).toBeLessThan(-0.02);
    expect(d.pc5).toMatchObject({ verdict: 'pass', diff: 0 });
    expect(d.verdict).toBe('rejected');
  });

  it('[IME-004] the student loses as a defender only: PC5 fails, PC4 passes', () => {
    const d = real(world([evenK, evenK], [never, always]));
    expect(d.pc5).toMatchObject({ verdict: 'fail', diff: -1 });
    expect(d.pc5.ciLo).toBeLessThan(-0.05);
    expect(d.pc4).toMatchObject({ verdict: 'pass', diff: 0 });
    expect(d.verdict).toBe('rejected');
  });

  it('[IME-004] the student is better on PASS and worse as a defender: the signs and the groups cannot be swapped (PC4 positive and passes, PC5 negative and fails)', () => {
    const d = real(world([always, never], [never, always]));
    expect(d.pc4).toMatchObject({ verdict: 'pass', diff: 1 });
    expect(d.pc5).toMatchObject({ verdict: 'fail', diff: -1 });
    // and the other way round
    const e = real(world([never, always], [always, never]));
    expect(e.pc4).toMatchObject({ verdict: 'fail', diff: -1 });
    expect(e.pc5).toMatchObject({ verdict: 'pass', diff: 1 });
  });

  it('[IME-004] the difference of a guard is student minus default H2 over the pooled wins: 2 of 3 seeds against 1 of 3', () => {
    const d = real(world([(k) => k < 2, (k) => k < 1], [(k) => k < 1, (k) => k < 2]));
    expect(d.pc4.diff).toBeCloseTo(1 / 3, 12);
    expect(d.pc5.diff).toBeCloseTo(-1 / 3, 12);
  });

  it('[IME-004] PC3 is the median over the ATT games only: expensive PASS and DEF games of the student do not enter it', () => {
    const e = evidence();
    e.pass.student = games(3, half, () => 500);
    e.def.student = games(3, half, () => 500);
    expect(real(e).pc3).toMatchObject({ studentMedian: 2, verdict: 'pass' });
  });
});

describe('IME-004 the arithmetic is the paired cluster bootstrap of stats.ts', () => {
  it('[IME-004] the default statistic pairs the games by (scenario, seed, mirror) and clusters by (scenario, seed): 14 x 3 clusters of two games in ATT', () => {
    const seen: Record<string, { clusters: number; games: number }> = {};
    const spy: ClusterStatsFn = (clusters, name) => {
      seen[name] = { clusters: clusters.length, games: clusters.flat().length };
      return stat(0.5, 0.4, 0.6, clusters.flat().length, clusters.length);
    };
    decideImitation(evidence(), { stats: spy });
    expect(seen['PC1']).toEqual({ clusters: 42, games: 84 });
    expect(seen['teacher']).toEqual({ clusters: 42, games: 84 });
    expect(seen['PC4']).toEqual({ clusters: 42, games: 84 });
    expect(seen['PC5']).toEqual({ clusters: 42, games: 84 });
  });

  it('[IME-004] real intervals: a student that wins exactly the games the default H2 wins has a difference of 0 and a lower bound of 0; the verdict arithmetic uses them', () => {
    const d = decideImitation(evidence(), { seed: 'x', resamples: 100 });
    expect(d.pc1).toMatchObject({ diff: 0, ciLo: 0, ciHi: 0, clusters: 42, games: 84 });
    expect(d.pc1.verdict).toBe('pass');
    expect(d.pc4.verdict).toBe('pass');
    expect(d.pc2.verdict).toBe('not applicable');
  });

  it('[IME-004] the same data and seed give the same decision; each check has its own generator', () => {
    const a = decideImitation(evidence({ att: { student: games(3, (_, k, m) => (k + Number(m)) % 3 !== 0), h2: games(3, half), teacher: games(3, () => true) } }), { seed: 's', resamples: 50 });
    const b = decideImitation(evidence({ att: { student: games(3, (_, k, m) => (k + Number(m)) % 3 !== 0), h2: games(3, half), teacher: games(3, () => true) } }), { seed: 's', resamples: 50 });
    expect(b).toEqual(a);
  });

  it('[IME-004] the teacher gain is measured on the teacher arm against the default H2 (real intervals): a teacher that wins every game makes PC2 apply and a student level with the default H2 fails it', () => {
    const e = evidence({ att: { student: games(3, half), h2: games(3, half), teacher: games(3, () => true) } });
    const d = decideImitation(e, { seed: 'x', resamples: 100 });
    expect(d.teacherGain.gain).toBeCloseTo(1 / 3, 12);
    expect(d.pc2.verdict).toBe('fail');
    expect(d.verdict).toBe('rejected');
  });

  it('[IME-004] games that do not pair (a missing game in an arm) are refused', () => {
    const e = evidence();
    e.pass.student.pop();
    expect(() => decideImitation(e, { stats: stub(GOOD) })).toThrow(/differ|unmatched|every game needs its pair/);
  });
});

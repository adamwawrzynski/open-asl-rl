import { describe, expect, it } from 'vitest';
import { chooseConfiguration, valueGrid, type ArmSummary, type ValueCandidate } from '../src/validate/value-choice';

const cfg = (sims: number, opponentTurns: 0 | 1): ValueCandidate => ({ sims, opponentTurns });

/** An arm of `games` games with `wins` wins and a median cost; no failed or capped game unless said. */
function arm(config: ValueCandidate | undefined, wins: number, medianCoreSeconds: number | null, over: Partial<ArmSummary> = {}, games = 100): ArmSummary {
  return { ...(config ? { config } : {}), games, wins, failedGames: 0, cappedGames: 0, medianCoreSeconds, ...over };
}
const A0 = (wins = 50, cost = 100, games = 100): ArmSummary => arm(undefined, wins, cost, {}, games);

describe('[VEX-004] the grid', () => {
  it('[VEX-004] P 16 gives sims 16, 8, 4 crossed with opponentTurns 1 then 0 (6 candidates, sims descending)', () => {
    expect(valueGrid(16)).toEqual([cfg(16, 1), cfg(16, 0), cfg(8, 1), cfg(8, 0), cfg(4, 1), cfg(4, 0)]);
  });

  it('[VEX-004] P 32 gives sims 32, 16, 8', () => {
    expect(valueGrid(32).map((c) => c.sims)).toEqual([32, 32, 16, 16, 8, 8]);
  });

  it('[VEX-004] P 8 drops the value below 4: sims 8, 4 (4 candidates)', () => {
    expect(valueGrid(8)).toEqual([cfg(8, 1), cfg(8, 0), cfg(4, 1), cfg(4, 0)]);
  });

  it('[VEX-004] P 4 gives sims 4 only (2 candidates)', () => {
    expect(valueGrid(4)).toEqual([cfg(4, 1), cfg(4, 0)]);
  });

  it('[VEX-004] a P outside {4, 8, 16, 32} is an error naming it', () => {
    expect(() => valueGrid(12)).toThrow(/12/);
    expect(() => valueGrid(0)).toThrow(/0/);
    expect(() => valueGrid(64)).toThrow(/64/);
  });
});

describe('[VEX-004] the choice rule', () => {
  it('[VEX-004] cheapest qualifying: three arms within 0.03 with median core-seconds 40, 25 and 60 choose the 25', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(16, 1), 50, 40), arm(cfg(8, 1), 49, 25), arm(cfg(4, 1), 48, 60)]);
    expect(r.kind).toBe('chosen');
    if (r.kind === 'chosen') expect(r.chosen).toEqual(cfg(8, 1));
  });

  it('[VEX-004] none qualifies: every candidate more than 0.03 below A0 gives "no configuration chosen"', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(16, 1), 40, 10), arm(cfg(8, 1), 45, 5)]);
    expect(r).toMatchObject({ kind: 'none', message: 'no configuration chosen' });
  });

  it('[VEX-004] an empty candidate list gives "no configuration chosen"', () => {
    expect(chooseConfiguration(A0(), []).kind).toBe('none');
  });

  it('[VEX-004] a candidate exactly 0.03 below A0 qualifies', () => {
    const r = chooseConfiguration(A0(5000, 100, 10000), [arm(cfg(8, 1), 4700, 10, {}, 10000)]);
    expect(r.kind).toBe('chosen');
  });

  it('[VEX-004] a candidate 0.0301 below A0 does not qualify', () => {
    const r = chooseConfiguration(A0(5000, 100, 10000), [arm(cfg(8, 1), 4699, 10, {}, 10000)]);
    expect(r.kind).toBe('none');
  });

  it('[VEX-004] a candidate above A0 qualifies', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(8, 0), 70, 30)]);
    expect(r.kind).toBe('chosen');
  });

  it('[VEX-004] a tie on core-seconds goes to the smaller sims, then to opponentTurns 0', () => {
    const bySims = chooseConfiguration(A0(), [arm(cfg(16, 0), 50, 30), arm(cfg(8, 1), 50, 30)]);
    if (bySims.kind !== 'chosen') throw new Error('expected a choice');
    expect(bySims.chosen).toEqual(cfg(8, 1));
    const byTurns = chooseConfiguration(A0(), [arm(cfg(8, 1), 50, 30), arm(cfg(8, 0), 50, 30)]);
    if (byTurns.kind !== 'chosen') throw new Error('expected a choice');
    expect(byTurns.chosen).toEqual(cfg(8, 0));
  });

  it('[VEX-004] a candidate with a failed game is excluded even when it is cheapest and strongest, and the table says why', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(4, 1), 90, 1, { failedGames: 1 }), arm(cfg(8, 1), 50, 30)]);
    if (r.kind !== 'chosen') throw new Error('expected a choice');
    expect(r.chosen).toEqual(cfg(8, 1));
    const row = r.table.find((x) => x.config?.sims === 4)!;
    expect(row.qualifies).toBe(false);
    expect(row.reason).toMatch(/failed/);
  });

  it('[VEX-004] a candidate with a capped game is excluded, and when it was the only one the result is "no configuration chosen"', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(4, 1), 90, 1, { cappedGames: 2 })]);
    expect(r.kind).toBe('none');
    expect(r.table[1]!.reason).toMatch(/capped/);
  });

  it('[VEX-004] A0 with a failed game is "insufficient data (rerun the same --out)": no comparison, no choice', () => {
    const r = chooseConfiguration(arm(undefined, 50, 100, { failedGames: 1 }), [arm(cfg(8, 1), 50, 30)]);
    expect(r).toMatchObject({ kind: 'insufficient data', message: 'insufficient data (rerun the same --out)' });
    expect(r.table.find((x) => x.arm === 'A0')!.reason).toMatch(/failed/);
  });

  it('[VEX-004] A0 with a capped game is insufficient data too', () => {
    const r = chooseConfiguration(arm(undefined, 50, 100, { cappedGames: 1 }), [arm(cfg(8, 1), 50, 30)]);
    expect(r.kind).toBe('insufficient data');
  });

  it('[VEX-004] a failed game counts as a non-win in the denominator of the win rate', () => {
    // 100 games, 47 wins, one of the non-wins failed: win rate 0.47 -> would qualify, but the failed game excludes it
    const r = chooseConfiguration(A0(50), [arm(cfg(8, 1), 47, 10, { failedGames: 1 })]);
    expect(r.table[1]!.winRate).toBeCloseTo(0.47, 12);
    expect(r.kind).toBe('none');
  });

  it('[VEX-004] the table lists A0 first and then every candidate with win rate, median core-seconds, qualifies and the reason', () => {
    const r = chooseConfiguration(A0(50, 100), [arm(cfg(16, 1), 50, 40), arm(cfg(8, 1), 40, 25), arm(cfg(4, 0), 50, 60, { cappedGames: 1 })]);
    expect(r.table.map((x) => x.arm)).toEqual(['A0', 'sims 16, opponentTurns 1', 'sims 8, opponentTurns 1', 'sims 4, opponentTurns 0']);
    expect(r.table.map((x) => x.qualifies)).toEqual([null, true, false, false]);
    expect(r.table[0]).toMatchObject({ config: null, winRate: 0.5, medianCoreSeconds: 100 });
    expect(r.table[2]!.reason).toMatch(/0\.10/);
    expect(r.table[3]!.reason).toMatch(/capped/);
    expect(r.table[1]!.reason).toMatch(/qualifies/);
  });

  it('[VEX-004] the chosen result carries its arm summary and the table', () => {
    const r = chooseConfiguration(A0(50), [arm(cfg(8, 1), 50, 30)]);
    if (r.kind !== 'chosen') throw new Error('expected a choice');
    expect(r.medianCoreSeconds).toBe(30);
    expect(r.winRate).toBe(0.5);
    expect(r.table).toHaveLength(2);
  });

  it('[VEX-004] a candidate without a config is an error (only A0 has none)', () => {
    expect(() => chooseConfiguration(A0(), [arm(undefined, 50, 1)])).toThrow(/config/);
  });
});

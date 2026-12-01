import { describe, expect, it } from 'vitest';
import {
  BUDGETS,
  CALIBRATION_SCENARIOS,
  MAX_P90_CORE_SECONDS,
  NOT_AFFORDABLE,
  gridFor,
  mean,
  median,
  percentileNearestRank,
  sampleSd,
  selectBudget,
  summarizeCosts,
  type GameCost,
} from '../src/search/calibration';

describe('[SEA-003] the budget rule', () => {
  it('chooses 32 when the pooled p90 core-seconds per game at 32 simulations is 210 (budget fits)', () => {
    expect(selectBudget({ 4: 40, 8: 70, 16: 120, 32: 210 })).toEqual({ primary: 32 });
  });

  it('chooses 16 when p90@32 is 420 and p90@16 is 250 (budget reduced)', () => {
    expect(selectBudget({ 4: 60, 8: 120, 16: 250, 32: 420 })).toEqual({ primary: 16 });
  });

  it('chooses the largest of 16, 8 and 4 that fits: 8 when 32 and 16 exceed 300, 4 when only 4 fits', () => {
    expect(selectBudget({ 4: 100, 8: 290, 16: 400, 32: 800 })).toEqual({ primary: 8 });
    expect(selectBudget({ 4: 299.9, 8: 310, 16: 400, 32: 800 })).toEqual({ primary: 4 });
  });

  it('stops with "search not affordable" when even 4 simulations exceed 300 at p90', () => {
    const verdict = selectBudget({ 4: 301, 8: 500, 16: 900, 32: 1800 });
    expect(verdict).toEqual({ stop: 'search not affordable' });
    expect(NOT_AFFORDABLE).toBe('search not affordable');
  });

  it('counts exactly 300 as fitting and anything above it as not fitting (the boundary)', () => {
    expect(MAX_P90_CORE_SECONDS).toBe(300);
    expect(selectBudget({ 4: 10, 8: 20, 16: 30, 32: 300 })).toEqual({ primary: 32 });
    expect(selectBudget({ 4: 10, 8: 20, 16: 300, 32: 300.001 })).toEqual({ primary: 16 });
    expect(selectBudget({ 4: 300, 8: 300.001, 16: 400, 32: 500 })).toEqual({ primary: 4 });
    expect(selectBudget({ 4: 300.001, 8: 400, 16: 500, 32: 600 })).toEqual({ stop: 'search not affordable' });
  });

  it('refuses a map with a missing budget, naming it', () => {
    expect(() => selectBudget({ 4: 1, 8: 2, 32: 3 } as never)).toThrow(/16/);
    expect(() => selectBudget({ 8: 2, 16: 2, 32: 3 } as never)).toThrow(/\b4\b/);
    expect(() => selectBudget({} as never)).toThrow(/4.*8.*16.*32|missing/);
  });

  it('refuses a p90 that is not a finite number, naming the budget', () => {
    expect(() => selectBudget({ 4: 1, 8: Number.NaN, 16: 3, 32: 4 })).toThrow(/8/);
    expect(() => selectBudget({ 4: 1, 8: 2, 16: 3, 32: Number.POSITIVE_INFINITY })).toThrow(/32/);
  });
});

describe('[SEA-003] the exploratory grid', () => {
  it('is 8, 32, 128 when the primary budget is 32', () => {
    expect(gridFor(32)).toEqual([8, 32, 128]);
  });

  it('is reduced to 8, <primary>, 128 (de-duplicated, sorted) and always contains the primary', () => {
    expect(gridFor(16)).toEqual([8, 16, 128]);
    expect(gridFor(8)).toEqual([8, 128]);
    expect(gridFor(4)).toEqual([4, 8, 128]);
    for (const primary of [4, 8, 16, 32] as const) expect(gridFor(primary)).toContain(primary);
  });

  it('refuses a primary that is not one of 4, 8, 16, 32', () => {
    expect(() => gridFor(64 as never)).toThrow(/64/);
  });
});

describe('[SEA-003] the statistics of a sample', () => {
  it('takes a nearest-rank percentile: the value at rank ceil(q n) of the sorted sample', () => {
    const ten = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    expect(percentileNearestRank(ten, 0.9)).toBe(9);
    expect(percentileNearestRank(ten, 0.5)).toBe(5);
    expect(percentileNearestRank([1, 2, 3, 4, 5], 0.9)).toBe(5);
    expect(percentileNearestRank([7], 0.9)).toBe(7);
    expect(percentileNearestRank([3, 1, 2], 1)).toBe(3);
    expect(percentileNearestRank([3, 1, 2], 0)).toBe(1);
  });

  it('gives NaN for an empty sample, and does not reorder its input', () => {
    expect(percentileNearestRank([], 0.9)).toBeNaN();
    const input = [3, 1, 2];
    percentileNearestRank(input, 0.5);
    expect(input).toEqual([3, 1, 2]);
  });

  it('has the median as the 50th nearest-rank percentile (the lower middle value of an even sample)', () => {
    expect(median([4, 1, 3, 2])).toBe(2);
    expect(median([5, 1, 3])).toBe(3);
  });

  it('computes the sample standard deviation with n - 1 and NaN below two values', () => {
    expect(sampleSd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(sampleSd([1, 3])).toBeCloseTo(Math.SQRT2, 12);
    expect(sampleSd([5])).toBeNaN();
    expect(sampleSd([])).toBeNaN();
  });

  it('computes the mean, NaN for an empty sample', () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(mean([])).toBeNaN();
  });
});

function cost(scenario: string, budget: number, coreSeconds: number | null, status: GameCost['status'] = 'ok'): GameCost {
  return { scenario, budget, coreSeconds, status };
}

describe('[SEA-003] the cost summary', () => {
  it('has the five calibration scenarios and the budgets 4, 8, 16, 32, 128', () => {
    expect([...CALIBRATION_SCENARIOS]).toEqual(['sk-s7', 'sk-s28', 'lma-6', 'lma-8', 'demo-crossroads']);
    expect([...BUDGETS]).toEqual([4, 8, 16, 32, 128]);
  });

  it('builds a scenario x budget table of games, median, p90 and mean core-seconds', () => {
    const games: GameCost[] = [];
    for (let i = 1; i <= 10; i++) games.push(cost('sk-s7', 4, i), cost('sk-s7', 8, 2 * i), cost('lma-6', 4, 10 * i));
    const s = summarizeCosts(games);
    const cell = s.cells.find((c) => c.scenario === 'sk-s7' && c.budget === 4)!;
    expect(cell).toMatchObject({ games: 10, failed: 0, median: 5, p90: 9, mean: 5.5 });
    expect(s.cells.find((c) => c.scenario === 'sk-s7' && c.budget === 8)).toMatchObject({ median: 10, p90: 18 });
    expect(s.cells.find((c) => c.scenario === 'lma-6' && c.budget === 4)).toMatchObject({ median: 50, p90: 90 });
    expect(s.cells.find((c) => c.scenario === 'lma-6' && c.budget === 8)).toBeUndefined();
  });

  it('pools ALL games of a budget over the scenarios for the p90 the budget rule uses (not a mean of per-scenario p90s)', () => {
    const games: GameCost[] = [];
    // 10 games in each of two scenarios: pooled sorted 1..10 and 11..20 -> nearest-rank p90 of 20 values is the 18th = 18
    for (let i = 1; i <= 10; i++) games.push(cost('sk-s7', 32, i), cost('lma-8', 32, 10 + i));
    const s = summarizeCosts(games);
    const pooled = s.pooled.find((p) => p.budget === 32)!;
    expect(pooled).toMatchObject({ games: 20, p90: 18, median: 10, max: 20 });
    expect(s.p90ByBudget[32]).toBe(18);
  });

  it('counts failed, crashed and timed-out games and never drops them: a timeout counts at its limit (a lower bound), and a timeout, an error or a crash makes the budget incomplete', () => {
    const games: GameCost[] = [
      cost('sk-s7', 32, 100),
      cost('sk-s7', 32, 200),
      cost('sk-s7', 32, 600, 'timeout'),
      cost('sk-s7', 32, null, 'error'),
      cost('sk-s7', 32, null, 'crash'),
      cost('sk-s7', 32, 50, 'capped'),
    ];
    const s = summarizeCosts(games);
    expect(s.cells[0]).toMatchObject({ games: 6, failed: 3, timedOut: 1, capped: 1, withCost: 4 });
    expect(s.pooled.find((p) => p.budget === 32)).toMatchObject({ games: 6, failed: 3, timedOut: 1, capped: 1 });
    expect(s.p90ByBudget[32]).toBe(600);
    // a timed-out game is censored (its cost is only a lower bound), so it makes the budget undecidable like an error or crash
    expect(s.incomplete).toEqual([{ budget: 32, games: 3, reason: 'timeout 1, error 1, crash 1' }]);
  });

  it('is complete when every game has a cost, and keeps the budgets in ascending order', () => {
    const s = summarizeCosts([cost('sk-s7', 128, 5), cost('sk-s7', 4, 1)]);
    expect(s.incomplete).toEqual([]);
    expect(s.pooled.map((p) => p.budget)).toEqual([4, 128]);
  });
});

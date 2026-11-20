import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RotatingWriter } from '../src/pool';
import { canaryGamesFromRecords, compareCanaries, deriveCanaries, readCanaryGames, type CanaryGame } from '../src/validate/canary';
import { fakeRecord } from './fixtures';

const games = (scenario: string, wins: number, total: number, mirror = false, firstSeed = 0): CanaryGame[] =>
  Array.from({ length: total }, (_, i) => ({ scenario, seed: `arena-${firstSeed + i}`, mirror, win: i < wins }));

describe('canary rule', () => {
  it('[TUN-007] a scenario the default wins 10 of 10 plain-seed games against pass is a canary', () => {
    expect(deriveCanaries(games('demo-armor', 10, 10))).toEqual(['demo-armor']);
  });

  it('[TUN-007] 9 of 10 is not a canary', () => {
    expect(deriveCanaries(games('sk-s31', 9, 10))).toEqual([]);
  });

  it('[TUN-007] fewer than 10 plain games cannot make a canary, even when all are won', () => {
    expect(deriveCanaries(games('demo-armor', 9, 9))).toEqual([]);
  });

  it('[TUN-007] mirrored games are ignored by default: 10 plain wins with lost mirrors is still a canary, 5 plain wins is not', () => {
    expect(deriveCanaries([...games('a', 10, 10), ...games('a', 0, 10, true)])).toEqual(['a']);
    expect(deriveCanaries([...games('b', 5, 5), ...games('b', 5, 5, true)])).toEqual([]);
  });

  it('[TUN-007] with includeMirrored the 5 plain + 5 mirrored games of an arena run (--games 10) count as 10 of 10', () => {
    const data = [...games('b', 5, 5), ...games('b', 5, 5, true)];
    expect(deriveCanaries(data, { includeMirrored: true })).toEqual(['b']);
    expect(deriveCanaries([...games('c', 5, 5), ...games('c', 4, 5, true)], { includeMirrored: true })).toEqual([]);
  });

  it('[TUN-007] a game listed twice counts once, and the list is sorted', () => {
    const dup = games('z', 10, 10);
    expect(deriveCanaries([...dup, ...dup, ...games('a', 10, 10)])).toEqual(['a', 'z']);
    expect(deriveCanaries([...games('z', 6, 6), ...games('z', 6, 6)])).toEqual([]);
  });

  it('[TUN-007] the minimum number of games is a parameter', () => {
    expect(deriveCanaries(games('a', 5, 5), { minGames: 5 })).toEqual(['a']);
  });

  it('[TUN-007] one lost game among many plain wins disqualifies the scenario', () => {
    expect(deriveCanaries(games('a', 19, 20))).toEqual([]);
  });
});

const DEFAULT_HASH = 'hash-default';

describe('canary games from records', () => {
  it('[TUN-007] takes the default H2 as attacker against pass, nothing else', () => {
    // sk-s7: the attacker is side "am"
    const attackerWin = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'am', specs: { am: { paramsHash: DEFAULT_HASH } }, seed: 'arena-0' });
    const attackerLoss = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'ge', specs: { am: { paramsHash: DEFAULT_HASH } }, seed: 'arena-1', mirror: true });
    const capped = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, capped: true, specs: { am: { paramsHash: DEFAULT_HASH } }, seed: 'arena-2' });
    const asDefender = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'pass', ge: 'heuristic2' }, winner: 'ge', specs: { ge: { paramsHash: DEFAULT_HASH } }, seed: 'arena-3' });
    const otherVector = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'am', seed: 'arena-4' }); // paramsHash hash-heuristic2
    const vsRandom = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'random' }, winner: 'am', specs: { am: { paramsHash: DEFAULT_HASH } }, seed: 'arena-5' });
    const got = [...canaryGamesFromRecords([attackerWin, attackerLoss, capped, asDefender, otherVector, vsRandom], DEFAULT_HASH)];
    expect(got).toEqual([
      { scenario: 'sk-s7', seed: 'arena-0', mirror: false, win: true },
      { scenario: 'sk-s7', seed: 'arena-1', mirror: true, win: false },
      { scenario: 'sk-s7', seed: 'arena-2', mirror: false, win: false },
    ]);
  });
});

describe('canary games from a records directory', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'val-canary-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('[TUN-007] reads the game files of a run directory', () => {
    const w = new RotatingWriter(dir, 100);
    for (let i = 0; i < 10; i++) w.append(fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'pass' }, winner: 'am', specs: { am: { paramsHash: DEFAULT_HASH } }, seed: `arena-${i}` }));
    w.close();
    expect(deriveCanaries(readCanaryGames(dir, DEFAULT_HASH))).toEqual(['sk-s7']);
  });

  it('[TUN-007] a directory without game files is an error, not an empty canary list', () => {
    expect(() => readCanaryGames(dir, DEFAULT_HASH)).toThrow(/no game records/);
  });
});

describe('canary advisory comparison', () => {
  it('[TUN-007] lists what only the derived list has and what only the pre-registered list has', () => {
    expect(compareCanaries(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual({ derived: ['b', 'c', 'd'], onlyDerived: ['d'], onlyUsed: ['a'] });
    expect(compareCanaries(['a'], ['a'])).toEqual({ derived: ['a'], onlyDerived: [], onlyUsed: [] });
  });
});

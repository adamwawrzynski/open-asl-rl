import { describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { defenderCanaryGamesFromRecords, deriveCanaries } from '../src/validate/canary';
import { fakeRecord } from './fixtures';

const HASH = 'hash-default';
/** A game of a scenario; `winner` is a role. The attacker and defender sides are those of the scenario. */
const rec = (o: { winner: 'att' | 'def' | null; seed: string; mirror?: boolean; capped?: boolean; scenarioId?: string; am?: string; ge?: string; amHash?: string; geHash?: string }) => {
  const scenarioId = o.scenarioId ?? 'sk-s7';
  const att = attackerOfScenario(scenarioById(scenarioId) ?? scenarioById('sk-s7')!);
  const def = att === 'am' ? 'ge' : 'am';
  const bot = (side: string) => (side === att ? o.am : o.ge) ?? 'heuristic2';
  const hash = (side: string) => (side === att ? o.amHash : o.geHash) ?? HASH;
  return fakeRecord({
    scenarioId,
    bots: { [att]: bot(att), [def]: bot(def) },
    winner: o.winner === null ? null : o.winner === 'att' ? att : def,
    ...(o.capped ? { capped: true } : {}),
    specs: { [att]: { paramsHash: hash(att) }, [def]: { paramsHash: hash(def) } },
    seed: o.seed,
    mirror: o.mirror ?? false,
  });
};

describe('defender canary games', () => {
  it('DEF-005: takes the default H2 defender against the default H2 attacker; a win is the defender side winning', () => {
    const got = [...defenderCanaryGamesFromRecords([
      rec({ winner: 'def', seed: 'arena-0' }), // defender won
      rec({ winner: 'att', seed: 'arena-1', mirror: true }), // attacker won
      rec({ winner: null, seed: 'arena-2', capped: true }), // capped: a non-win
    ], HASH)];
    expect(got).toEqual([
      { scenario: 'sk-s7', seed: 'arena-0', mirror: false, win: true },
      { scenario: 'sk-s7', seed: 'arena-1', mirror: true, win: false },
      { scenario: 'sk-s7', seed: 'arena-2', mirror: false, win: false },
    ]);
  });

  it('DEF-005: other bot pairs and other vectors are skipped (both seats must be the default H2, matched by paramsHash)', () => {
    const got = [...defenderCanaryGamesFromRecords([
      rec({ winner: 'def', seed: 'arena-0', am: 'pass' }),
      rec({ winner: 'def', seed: 'arena-1', geHash: 'other' }),
      rec({ winner: 'def', seed: 'arena-2', amHash: 'other' }),
      rec({ winner: 'def', seed: 'arena-3', ge: 'heuristic' }),
      rec({ winner: 'def', seed: 'arena-4', scenarioId: 'no-such-scenario' }),
    ], HASH)];
    expect(got).toEqual([]);
  });

  it('DEF-005: a scenario is a canary when the defender won every one of its 10 games (plain and mirrored); one loss or a cap removes it', () => {
    const wins = (scenarioId: string, n: number) => Array.from({ length: n }, (_, i) => rec({ scenarioId, winner: 'def', seed: `arena-${i % 5}`, mirror: i >= 5 }));
    const lost = rec({ scenarioId: 'sk-s8', winner: 'att', seed: 'arena-9', mirror: true });
    const games = [...defenderCanaryGamesFromRecords([...wins('sk-s7', 10), ...wins('sk-s8', 9), lost, ...wins('sk-s17', 9)], HASH)];
    expect(deriveCanaries(games, { includeMirrored: true })).toEqual(['sk-s7']); // sk-s8 has a loss, sk-s17 only 9 games
  });
});

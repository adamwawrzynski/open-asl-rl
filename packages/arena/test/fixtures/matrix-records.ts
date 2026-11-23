import type { MatrixRecord } from '../../src/matrixReport';
import { summarize, type GameRecord } from '../../src/record';
import { fakeRecord, type FakeRecordOptions } from '../fixtures';

/** Two synthetic scenarios: the attacker side of `sA` is `am`, that of `sB` is `ge`. */
export const SCENARIOS = ['sA', 'sB'] as const;
/** `sk-s7` and `sk-s8` are real scenarios (their attacker is `am`), for the tests of the command line. */
export const ATTACKER_SIDE: Record<string, string> = { sA: 'am', sB: 'ge', 'sk-s7': 'am', 'sk-s8': 'am', 'lma-5': 'am' };
export const attackerOf = (scenarioId: string): string | undefined => ATTACKER_SIDE[scenarioId];
const DEFENDER_SIDE: Record<string, string> = { sA: 'ge', sB: 'am', 'sk-s7': 'ge', 'sk-s8': 'ge', 'lma-5': 'ge' };

/** A bot of a test: its id and the hash of its parameters (two bots may share an id and differ in the hash). */
export interface TBot {
  id: string;
  hash: string;
}
export const bot = (id: string, hash = `hash-${id}`): TBot => ({ id, hash });

export type Outcome = 'win' | 'loss' | 'draw' | 'capped' | 'noresult';

export interface GameOptions {
  mirror?: boolean;
  seed?: string;
  los?: 'grid' | 'pixel';
  rulesVersion?: string;
  engineCommit?: string | null;
}

/** One game of `attacker` against `defender` in the scenario, the attacker on the attacker side of the scenario. */
export function gameRecord(attacker: TBot, defender: TBot, scenarioId: string, outcome: Outcome, o: GameOptions = {}): GameRecord {
  const aSide = ATTACKER_SIDE[scenarioId] as string;
  const dSide = DEFENDER_SIDE[scenarioId] as string;
  const opts: FakeRecordOptions = {
    scenarioId,
    bots: { [aSide]: attacker.id, [dSide]: defender.id },
    specs: { [aSide]: { paramsHash: attacker.hash }, [dSide]: { paramsHash: defender.hash } },
  };
  if (outcome === 'win') opts.winner = aSide;
  else if (outcome === 'loss') opts.winner = dSide;
  else if (outcome === 'draw') opts.winner = null;
  else if (outcome === 'capped') opts.capped = true;
  else opts.noResult = true;
  if (o.mirror !== undefined) opts.mirror = o.mirror;
  if (o.seed !== undefined) opts.seed = o.seed;
  if (o.los !== undefined) opts.los = o.los;
  if (o.rulesVersion !== undefined) opts.rulesVersion = o.rulesVersion;
  const rec: GameRecord = fakeRecord(opts);
  if (o.engineCommit !== undefined) rec.run = { ...rec.run, engineCommit: o.engineCommit };
  return rec;
}

export function game(attacker: TBot, defender: TBot, scenarioId: string, outcome: Outcome, o: GameOptions = {}): MatrixRecord {
  const rec = gameRecord(attacker, defender, scenarioId, outcome, o);
  return { ...summarize(rec), seed: rec.seed, mirror: rec.mirror };
}

/**
 * `wins` wins and `losses` losses of the attacker, spread over the scenarios in turn, with the seeds g0, g1, ... that do
 * not depend on the bots: the same call with another hash of the same bot is the same game (a replay).
 */
export function games(attacker: TBot, defender: TBot, wins: number, losses: number, o: GameOptions = {}): MatrixRecord[] {
  const out: MatrixRecord[] = [];
  for (let i = 0; i < wins + losses; i++) {
    out.push(game(attacker, defender, SCENARIOS[i % SCENARIOS.length] as string, i < wins ? 'win' : 'loss', { ...o, seed: o.seed ?? `g${i}` }));
  }
  return out;
}

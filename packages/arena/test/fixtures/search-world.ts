import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../../src/attacker';
import { taskKey, type GameTask } from '../../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../../src/pool';
import { summarize, type GameRecord } from '../../src/record';
import { mulberry32, seedFrom } from '../../src/validate/stats';
import { fakeRecord } from '../fixtures';

/** A scripted world for the search validation: who wins which game, what it costs, with a stand-in for the pool. */

export interface Game {
  attacker: string;
  defender: string;
  scenario: string;
  seed: string;
  mirror: boolean;
  /** Uniform in [0, 1), the same for every bot on the same (scenario, seed, mirror): common random numbers. */
  u: number;
}

export interface Play {
  winner?: 'attacker' | 'defender';
  capped?: boolean;
  /** The game has no record; the reason the pool reports. */
  fail?: 'error' | 'crash' | 'timeout';
  /** Wall milliseconds of the game; default 1000. */
  ms?: number;
  /** Search statistics of the search seat(s). */
  stats?: { swallowedErrors?: number; fallbacks?: number };
  /** Heuristic 2 diagnostics of the game. */
  diag?: { dispatchErrors?: number; outcomeThrows?: number };
}

export type Script = (g: Game) => Play;

export const isSearch = (spec: string): boolean => spec.startsWith('mcts2+') || spec.startsWith('greedy2+') || spec.startsWith('imit+');
export const simsOf = (spec: string): number | null => (spec.startsWith('mcts2+') ? (JSON.parse(Buffer.from(spec.slice(6), 'base64url').toString('utf8')) as { sims: number }).sims : null);
export const seedIndex = (seed: string): number => Number(seed.split('-')[1]);

/**
 * The attacker's win probability: the default attacker wins `defAtt` of the games against the default H2 defender and `defPass`
 * against pass. Any other attacker (the search bot, `heuristic2-t1`) wins `gain` more against the H2 defender and `passGain`
 * more against pass; against a defender other than the default the default attacker wins `defGain` less (a better defender).
 * The random numbers are common, so the differences are exactly those shares of the games. `o.play` overrides single games;
 * `o.ms` is the cost of a game by the spec of the bot under test.
 */
export function world(o: { defAtt?: number; defPass?: number; gain?: number; passGain?: number; defGain?: number; ms?: (spec: string, g: Game) => number; play?: Script } = {}): Script {
  const { defAtt = 0.3, defPass = 0.8, gain = 0.15, passGain = 0, defGain = 0 } = o;
  const isDefault = (spec: string): boolean => spec === 'heuristic2';
  return (g) => {
    let p: number;
    if (g.defender === 'pass') p = defPass + (isDefault(g.attacker) ? 0 : passGain);
    else if (isDefault(g.attacker) && isDefault(g.defender)) p = defAtt;
    else if (isDefault(g.attacker)) p = defAtt - defGain;
    else p = defAtt + gain;
    const bot = isDefault(g.attacker) && g.defender !== 'pass' && !isDefault(g.defender) ? g.defender : g.attacker;
    const play: Play = { winner: g.u < p ? 'attacker' : 'defender', ms: o.ms?.(bot, g) ?? 1000 };
    return { ...play, ...o.play?.(g) };
  };
}

export interface PoolLog {
  calls: GameTask[][];
  opts: PoolOptions[];
  played: string[];
}

/** A stand-in for the pool: like the real one it skips `done` keys, writes records (with `ms` and `searchStats`) and calls the hook. */
export function stubPool(script: Script, log: PoolLog = { calls: [], opts: [], played: [] }) {
  const stub = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    log.calls.push(tasks);
    log.opts.push(opts);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    const writer = new RotatingWriter(opts.outDir, 5000);
    const seen = new Set<string>();
    try {
      for (const task of tasks) {
        const key = taskKey(task, opts.fingerprints);
        if (opts.done?.has(key)) {
          result.skipped++;
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const att = attackerOfScenario(scenarioById(task.scenarioId)!);
        const def = Object.keys(task.bots).find((s) => s !== att)!;
        const g: Game = { attacker: task.bots[att]!, defender: task.bots[def]!, scenario: task.scenarioId, seed: task.seed, mirror: task.mirror, u: mulberry32(seedFrom(task.scenarioId, task.seed, String(task.mirror)))() };
        const play = script(g);
        if (play.fail !== undefined) {
          result.failed.push({ key, error: `stub ${play.fail}`, reason: play.fail });
          continue;
        }
        const winner = play.capped ? null : play.winner === 'attacker' ? att : def;
        const base = fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, winner, ...(play.capped ? { capped: true } : {}), seed: task.seed, mirror: task.mirror });
        const searchStats: Record<string, unknown> = {};
        for (const side of [att, def]) {
          if (isSearch(task.bots[side]!)) {
            searchStats[side] = { decisions: 10, searches: 4, rollouts: 40, truncatedRollouts: 0, wallMs: 100, presetCounts: {}, fallbacks: 0, swallowedErrors: 0, unequalDecisions: 0, lastError: null, ...play.stats };
          }
        }
        const rec = { ...base, key, ms: play.ms ?? 1000, ...(Object.keys(searchStats).length > 0 ? { searchStats } : {}) } as unknown as GameRecord;
        writer.append(rec);
        result.written++;
        log.played.push(key);
        opts.onRecord?.(summarize(rec), { task, diagnostics: { dispatchErrors: play.diag?.dispatchErrors ?? 0, outcomeThrows: play.diag?.outcomeThrows ?? 0 } });
      }
    } finally {
      writer.close();
    }
    return result;
  };
  return Object.assign(stub, { log });
}

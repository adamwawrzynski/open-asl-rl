import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../../src/attacker';
import { taskKey, type GameTask } from '../../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../../src/pool';
import { summarize } from '../../src/record';
import { decodeVariant } from '../../src/variant';
import { mulberry32, seedFrom } from '../../src/validate/stats';
import { fakeRecord } from '../fixtures';

/** A scripted world for the fixes validation: who wins which game, with a stand-in for the pool. */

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
  winner?: 'attacker' | 'defender' | null;
  capped?: boolean;
  fail?: boolean;
  diag?: { dispatchErrors?: number; outcomeThrows?: number };
}

export type Script = (g: Game) => Play;

export const FLAG_KEYS = ['fixVehicleInTarget', 'fixLosFp', 'fixOwnMeleeFire', 'fixSmallArmsVsVehicles', 'fixCcAttack', 'fixClearPosture'];
export const TRIO = ['sk-s31', 'lma-4', 'sk-s33'];

/** The flags a bot spec has at 1: none for a registry bot. */
export const flagsOf = (spec: string): string[] => (spec.startsWith('heuristic2+') ? Object.keys(decodeVariant(spec)!.overrides) : []);
export const isVariant = (spec: string): boolean => spec.startsWith('heuristic2+');

/**
 * The default wins 80% as attacker against pass, 30% against the H2 defender, 90% against random; as defender it concedes
 * 30% to the H2 and R1 attackers and 10% to random. A variant with `gainFlags` wins 15 points more in the three scenarios
 * (against pass) and concedes 20 points less in lma-6 (to the H2 and R1 attackers); the rest equals the default (the same
 * games, since the random numbers are common). `lose` makes a variant lose its first games in a scenario against pass.
 */
export function world(o: { gainFlags?: readonly string[]; lose?: { scenario: string; games: number; flags?: readonly string[] } } = {}): Script {
  const gain = new Set(o.gainFlags ?? []);
  const gainsOf = (spec: string): boolean => flagsOf(spec).some((f) => gain.has(f));
  return (g) => {
    const attackerIsCand = isVariant(g.attacker);
    const defenderIsCand = isVariant(g.defender);
    if (g.defender === 'pass') {
      let p = 0.8;
      if (attackerIsCand && gainsOf(g.attacker) && TRIO.includes(g.scenario)) p = 0.95;
      const lost = o.lose !== undefined && attackerIsCand && g.scenario === o.lose.scenario && Number(g.seed.split('-')[1]) < o.lose.games / 2 && (o.lose.flags === undefined || flagsOf(g.attacker).some((f) => o.lose!.flags!.includes(f)));
      return { winner: !lost && g.u < p ? 'attacker' : 'defender' };
    }
    if (g.defender === 'random' || (g.attacker === 'random')) {
      if (g.defender === 'random') return { winner: g.u < 0.9 ? 'attacker' : 'defender' };
      return { winner: g.u < 0.1 ? 'attacker' : 'defender' }; // random attacker, the candidate or the default defends
    }
    // the H2 / R1 attacker against a defender (the default or a candidate), or the H2 defender against the candidate attacker
    if (attackerIsCand) return { winner: g.u < 0.3 ? 'attacker' : 'defender' };
    let p = 0.3;
    if (defenderIsCand && gainsOf(g.defender) && g.scenario === 'lma-6') p = 0.1;
    return { winner: g.u < p ? 'attacker' : 'defender' };
  };
}

export interface PoolLog {
  calls: GameTask[][];
  opts: PoolOptions[];
  played: string[];
}

/** A stand-in for the pool: like the real one it skips `done` keys, writes records and calls the hook. */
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
        if (play.fail) {
          result.failed.push({ key, error: 'boom', reason: 'error' });
          continue;
        }
        const winner = play.capped ? null : play.winner === 'attacker' ? att : play.winner === 'defender' ? def : null;
        const rec = { ...fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, winner, ...(play.capped ? { capped: true } : {}), seed: task.seed, mirror: task.mirror }), key };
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

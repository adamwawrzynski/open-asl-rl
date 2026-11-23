import { applyBalance, newGame, scenarioById } from '@asl/content';
import type { GameState, PieceId, QueryEnv, SideId } from '@asl/engine';
import { casualtyVp, isBroken, statics } from '@asl/rules';
import { gameSeed, type GameRecord } from '../record';

/**
 * Per-game measures for V5 (the tuned bot as defender), read from the final state of a replayed record: the casualty VP a
 * side lost (the rules ledger) and the units of a side that are broken at the end. The replay uses the engine only: no bot
 * plays. The measures are those of `defender-diag.eval.ts` (`ownCvpLost`, `enemyBrokenEnd`) of the fork.
 */
export interface GameMeasures {
  /** Casualty VP each side lost. */
  cvpLost: Record<SideId, number>;
  /** Units of each side (of its starting units) that are broken and not gone at the end. */
  brokenEnd: Record<SideId, number>;
}

/** The kinds of piece that count as units (not weapons, markers or fortifications). */
const UNIT_KINDS: ReadonlySet<string> = new Set(['squad', 'hs', 'crew', 'leader', 'vehicle']);

/** A unit that left the game: eliminated, or a wreck. */
const isGone = (s: GameState, id: PieceId): boolean => {
  const p = s.pieces[id];
  return !p || p.loc.kind === 'eliminated' || p.tags['wreck'] === true;
};

/** The units each side starts with, from the initial state (sorted ids). */
export function startingUnits(state: GameState, env: QueryEnv): Record<SideId, PieceId[]> {
  const out: Record<SideId, PieceId[]> = {};
  for (const side of state.sides) out[side] = [];
  for (const id of Object.keys(state.pieces).sort()) {
    const p = state.pieces[id]!;
    const def = statics(env).counters[p.defId];
    if (def !== undefined && UNIT_KINDS.has(def.kind) && out[p.side] !== undefined) out[p.side]!.push(id);
  }
  return out;
}

/** The measures of a final state; `units0` are the starting units (`startingUnits`). */
export function measureFinalState(final: GameState, env: QueryEnv, units0: Record<SideId, PieceId[]>): GameMeasures {
  const cvpLost: Record<SideId, number> = {};
  const brokenEnd: Record<SideId, number> = {};
  for (const side of final.sides) {
    cvpLost[side] = casualtyVp(env, side);
    brokenEnd[side] = (units0[side] ?? []).filter((id) => !isGone(final, id) && isBroken(final.pieces[id]!)).length;
  }
  return { cvpLost, brokenEnd };
}

/** Replays a record's actions on the current rules and measures the final state (also of a capped game). Throws when the record cannot be replayed or the replay does not reproduce its winner and step count. */
export function measureRecord(rec: GameRecord): GameMeasures {
  const base = scenarioById(rec.scenarioId);
  if (!base) throw new Error(`unknown scenario ${rec.scenarioId}`);
  const scenario = rec.balance.length > 0 ? applyBalance(base, rec.balance) : base;
  const game = newGame(scenario, gameSeed(rec), { los: rec.los });
  const units0 = startingUnits(game.state, game.engine.env(game.state));
  let state = game.state;
  for (let i = 0; i < rec.actions.length; i++) {
    try {
      state = game.engine.submit(state, rec.actions[i]!).state;
    } catch (e) {
      throw new Error(`record ${rec.key}: action ${i} rejected at seq ${state.seq}: ${(e as Error).message}`);
    }
  }
  // The replay must be the game that was played: same number of actions, same outcome. Anything else means the record
  // and the current rules disagree, and the measures would describe another game.
  if (rec.steps !== rec.actions.length) throw new Error(`record ${rec.key}: steps is ${rec.steps} but it holds ${rec.actions.length} actions`);
  const recorded = rec.result?.winner ?? null;
  const replayed = state.result?.winner ?? null;
  if ((rec.result === null) !== (state.result === null) || recorded !== replayed) {
    throw new Error(`record ${rec.key}: the replay ends with result ${JSON.stringify(state.result)} (winner ${String(replayed)}), the record says ${JSON.stringify(rec.result)} (winner ${String(recorded)}): the rules changed or the record is damaged`);
  }
  return measureFinalState(state, game.engine.env(state), units0);
}

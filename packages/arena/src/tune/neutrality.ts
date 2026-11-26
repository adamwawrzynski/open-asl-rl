import type { SideId } from '@asl/engine';
import type { GameRecord } from '../record';

/**
 * Attacker-seat neutrality (DEF-004): the three Stage B genes act only for a side with a defender posture, so a vector
 * of that space must play its attacker seat exactly like the base vector. The check compares the two on the same games
 * and fails on any difference in winner or action count.
 */

/** What the check compares of one game: which game it is, who won, and how many actions it took. */
export interface NeutralityGame {
  scenarioId: string;
  seed: string;
  mirror: boolean;
  /** The winning side, or null for a draw or a capped game. */
  winner: SideId | null;
  actions: number;
}

export type NeutralityField = 'winner' | 'actions' | 'missing';

export interface NeutralityDifference {
  scenarioId: string;
  seed: string;
  mirror: boolean;
  /** `winner` and/or `actions` when both arms played the game and differ; `missing` when only one arm has it. */
  fields: NeutralityField[];
  /** The vector's game, or null when it has none. */
  vector: NeutralityGame | null;
  base: NeutralityGame | null;
}

export interface NeutralityResult {
  pass: boolean;
  /** Distinct games (scenario, seed, mirror) in either arm. */
  games: number;
  /** In the order the games appear in `vectorGames`, then the games only the base has. */
  differences: NeutralityDifference[];
}

/** The game a record describes, reduced to what the check compares. */
export function neutralityGame(rec: GameRecord): NeutralityGame {
  return { scenarioId: rec.scenarioId, seed: rec.seed, mirror: rec.mirror, winner: rec.result?.winner ?? null, actions: rec.steps };
}

const idOf = (g: NeutralityGame): string => `${g.scenarioId}\n${g.seed}\n${g.mirror}`;

/** Indexes an arm's games by (scenario, seed, mirror); a game listed twice is an error, not a silent overwrite. */
function indexGames(games: readonly NeutralityGame[], arm: string): Map<string, NeutralityGame> {
  const out = new Map<string, NeutralityGame>();
  for (const g of games) {
    const id = idOf(g);
    if (out.has(id)) throw new Error(`neutrality: the ${arm} arm lists the game ${g.scenarioId} seed ${g.seed} (${g.mirror ? 'mirrored' : 'plain'}) twice`);
    out.set(id, g);
  }
  return out;
}

/**
 * Compares the games of a vector and of the base, played in the attacker seat on the same seeds. Passes when both arms
 * hold the same games and every game has the same winner and action count; an empty sample does not pass, because
 * nothing was checked. Every differing game is listed with its scenario and seed. A game listed twice in one arm throws.
 */
export function checkNeutrality(vectorGames: readonly NeutralityGame[], baseGames: readonly NeutralityGame[]): NeutralityResult {
  const base = indexGames(baseGames, 'base');
  const vector = indexGames(vectorGames, 'vector');
  const differences: NeutralityDifference[] = [];
  for (const [id, v] of vector) {
    const b = base.get(id);
    if (b === undefined) {
      differences.push({ scenarioId: v.scenarioId, seed: v.seed, mirror: v.mirror, fields: ['missing'], vector: v, base: null });
      continue;
    }
    const fields: NeutralityField[] = [];
    if (v.winner !== b.winner) fields.push('winner');
    if (v.actions !== b.actions) fields.push('actions');
    if (fields.length > 0) differences.push({ scenarioId: v.scenarioId, seed: v.seed, mirror: v.mirror, fields, vector: v, base: b });
  }
  for (const [id, b] of base) {
    if (!vector.has(id)) differences.push({ scenarioId: b.scenarioId, seed: b.seed, mirror: b.mirror, fields: ['missing'], vector: null, base: b });
  }
  const games = new Set([...vector.keys(), ...base.keys()]).size;
  return { pass: games > 0 && differences.length === 0, games, differences };
}

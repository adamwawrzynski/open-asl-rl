import type { GameResult, SideId } from '@asl/engine';

/** How an episode ended for the learner: `capped` is a game stopped by the step limit. */
export type EpisodeOutcome = 'win' | 'loss' | 'draw' | 'capped';

/** The outcome for `side`: a game without a result is `capped` (the caller stopped it at the step limit); a result without a winner is a draw. */
export function outcomeOf(result: GameResult | null, side: SideId, capped: boolean): EpisodeOutcome {
  if (capped || !result) return 'capped';
  if (result.winner === null) return 'draw';
  return result.winner === side ? 'win' : 'loss';
}

/** PPO-002: +1 for a win, -1 for a loss, -1 for a capped game (stalling never pays), 0 for a draw. */
export function terminalReward(outcome: EpisodeOutcome): number {
  return outcome === 'win' ? 1 : outcome === 'draw' ? 0 : -1;
}

/** `gamma * Phi(s') - Phi(s)`: `phiNext` is the potential at the learner's next decision, 0 after the last one. */
export function shapedReward(gamma: number, phiNext: number, phiHere: number): number {
  return gamma * phiNext - phiHere;
}

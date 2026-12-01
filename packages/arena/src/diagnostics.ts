// The Heuristic 2 error counters are not part of the `@asl/bots` index (it exports a public surface only), and the
// package's `exports` map allows nothing else, so they are imported by path from the pinned submodule. This resolves to
// the same module instances the bots run with (a test pins that); if the fork ever exports them, import them from there.
import { fireDiagnostics } from '../../../vendor/open-asl/packages/bots/src/heuristic2/fire';
import { policyDiagnostics } from '../../../vendor/open-asl/packages/bots/src/heuristic2/policy';

/**
 * Errors Heuristic 2 swallowed while playing one game: `dispatchErrors` are throws in its planner (the decision then
 * falls back to the default end action), `outcomeThrows` fire outcomes whose computation threw (scored as no outcome).
 * A vector that makes either non-zero plays passively or blind without any visible failure.
 */
export interface GameDiagnostics {
  dispatchErrors: number;
  outcomeThrows: number;
}

/** The counters' current values; they are module state of one worker thread and only ever grow. */
export function readDiagnostics(): GameDiagnostics {
  return { dispatchErrors: policyDiagnostics.dispatchErrors, outcomeThrows: fireDiagnostics.outcomeThrows };
}

/** What the counters gained since `before`. Assumes one game at a time per thread (a worker plays its games one after the other), so around one game it is that game's. */
export function diagnosticsSince(before: GameDiagnostics): GameDiagnostics {
  const now = readDiagnostics();
  return { dispatchErrors: now.dispatchErrors - before.dispatchErrors, outcomeThrows: now.outcomeThrows - before.outcomeThrows };
}

import { passBot, registerBot, unregisterBot, type BotRuntime } from '@asl/bots';
import { fireDiagnostics } from '../../../../vendor/open-asl/packages/bots/src/heuristic2/fire';
import { policyDiagnostics } from '../../../../vendor/open-asl/packages/bots/src/heuristic2/policy';

/** Stub bots for the pool tests: they must be registered in the main thread and, by `stub-worker.ts`, in the worker threads. */
function stub(id: string, start: BotRuntime['start']): BotRuntime {
  return { id, name: id, version: '1', describe: () => ({ params: {}, paramsHash: `stub-${id}` }), supports: () => true, start };
}

/** Never answers: a synchronous busy loop, which only terminating the thread can stop. */
export const HANG_SYNC = stub('hang-sync', async () => ({
  choose: () => {
    for (;;) {
      /* busy */
    }
  },
  dispose: () => {},
}));

/** Never answers: a promise that never settles. */
export const HANG_ASYNC = stub('hang-async', async () => ({ choose: () => new Promise<never>(() => {}), dispose: () => {} }));

/** Plays like `pass`, and bumps the Heuristic 2 error counters (1 planner error, 2 fire-outcome errors) once per game and side. */
export const NOISY = stub('noisy', async (init) => {
  const inner = await passBot.start(init);
  let first = true;
  return {
    choose: (req) => {
      if (first) {
        first = false;
        policyDiagnostics.dispatchErrors += 1;
        fireDiagnostics.outcomeThrows += 2;
      }
      return inner.choose(req);
    },
    dispose: () => inner.dispose(),
  };
});

const ALL = [HANG_SYNC, HANG_ASYNC, NOISY];

export function registerStubBots(): void {
  for (const b of ALL) registerBot(b);
}

export function unregisterStubBots(): void {
  for (const b of ALL) unregisterBot(b.id);
}

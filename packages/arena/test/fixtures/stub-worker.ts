import { registerStubBots } from './stub-bots';

/** A test stand-in for `src/worker.ts` that knows the stub bots: registers them, then runs the real worker. */
registerStubBots();
await import('../../src/worker');

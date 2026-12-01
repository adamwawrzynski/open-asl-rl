import { BOTS, makeHeuristicBot, randomBot, type BotRuntime } from '@asl/bots';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { botFingerprint, playGame, resolveSpec, taskKey, type GameTask, type PlayOptions } from '../src/play';
import type { RunRef } from '../src/provenance';
import { verifyRecord, type GameRecord } from '../src/record';

const RUN: RunRef = {
  id: 'run-1',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

const OPTS: PlayOptions = { run: RUN, record: 'actions' };

function task(over: Partial<GameTask> = {}): GameTask {
  return {
    scenarioId: 'sk-s7',
    balance: [],
    los: 'grid',
    bots: { am: 'random', ge: 'pass' } as GameTask['bots'],
    seed: 'play-1',
    mirror: false,
    ...over,
  };
}

const RANDOM_BOTH = { am: 'random', ge: 'random' } as GameTask['bots'];

function withoutMs(rec: GameRecord): Omit<GameRecord, 'ms'> {
  const { ms: _ms, ...rest } = rec;
  return rest;
}

/** A heuristic variant with other parameters, so its `paramsHash` differs from the default heuristic's. */
const variantBot: BotRuntime = { ...makeHeuristicBot({ wFire: 2 }), id: 'heuristic-variant-for-test' };
const VARIANT_ID = 'heuristic-variant-for-test';

beforeAll(() => {
  BOTS[VARIANT_ID] = variantBot;
});
afterAll(() => {
  delete BOTS[VARIANT_ID];
});

describe('playGame', () => {
  it('is deterministic: the same task twice gives equal records apart from ms', async () => {
    const a = await playGame(task(), OPTS);
    const b = await playGame(task(), OPTS);
    expect(a.actions.length).toBeGreaterThan(0);
    expect(withoutMs(a)).toEqual(withoutMs(b));
  });

  it('is deterministic with the real heuristic bot against random, and the record verifies', async () => {
    const t = task({ scenarioId: 'sk-s8', bots: { am: 'heuristic', ge: 'random' } as GameTask['bots'], seed: 'heur-det' });
    const opts: PlayOptions = { ...OPTS, record: 'trajectory' };
    const a = await playGame(t, opts);
    const b = await playGame(t, opts);
    expect(a.actions.length).toBeGreaterThan(0);
    expect(a.actions).toEqual(b.actions);
    expect(a.result).toEqual(b.result);
    expect(a.steps).toEqual(b.steps);
    expect(withoutMs(a)).toEqual(withoutMs(b));
    expect(verifyRecord(a)).toEqual({ ok: true, errors: [] });
  });

  it('fills the record from the task and the options', async () => {
    const t = task({ seed: 'meta', mirror: true });
    const rec = await playGame(t, OPTS);
    expect(rec.v).toBe(1);
    expect(rec.key).toBe(taskKey(t));
    expect(rec.run).toEqual(RUN);
    expect(rec.scenarioId).toBe('sk-s7');
    expect(rec.seed).toBe('meta');
    expect(rec.mirror).toBe(true);
    expect(rec.los).toBe('grid');
    expect(rec.steps).toBe(rec.actions.length);
    expect(typeof rec.ms).toBe('number');
    expect(Object.values(rec.bots).map((b) => b.id).sort()).toEqual(['pass', 'random']);
    expect(Object.values(rec.bots).every((b) => b.paramsHash.length > 0)).toBe(true);
    expect(Object.keys(rec.progress).sort()).toEqual(['am', 'ge']);
    const items = Object.values(rec.progress).flat();
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) expect(it.metrics.every((m) => typeof m.id === 'string' && typeof m.current === 'number')).toBe(true);
  });

  it('pins the end state with a final checkpoint', async () => {
    const rec = await playGame(task(), { ...OPTS, maxSteps: 23, checkpointEvery: 10 });
    expect(rec.checkpoints.length).toBe(3);
    expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
  });

  it('caps a game at maxSteps with no result', async () => {
    const rec = await playGame(task(), { ...OPTS, maxSteps: 5 });
    expect(rec.capped).toBe(true);
    expect(rec.result).toBeNull();
    expect(rec.actions.length).toBe(5);
    expect(rec.steps).toBe(5);
  });

  it('keeps a trajectory only when asked, and a trajectory record passes verifyRecord', async () => {
    const full = await playGame(task(), { ...OPTS, record: 'trajectory', maxSteps: 40 });
    expect(full.trajectory?.steps.length).toBe(40);
    expect(verifyRecord(full)).toEqual({ ok: true, errors: [] });
    const lean = await playGame(task(), { ...OPTS, record: 'actions', maxSteps: 40 });
    expect(lean.trajectory).toBeUndefined();
    expect(lean.events).toBeUndefined();
    expect(verifyRecord(lean)).toEqual({ ok: true, errors: [] });
  });

  it('keeps the event log in events mode', async () => {
    const rec = await playGame(task(), { ...OPTS, record: 'events', maxSteps: 30 });
    expect(rec.events!.length).toBeGreaterThan(0);
    expect(rec.trajectory).toBeDefined();
    expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
  });

  it('plays a whole random-vs-pass game to a verifiable record', async () => {
    const rec = await playGame(task({ seed: 'whole' }), { ...OPTS, record: 'trajectory' });
    expect(rec.capped).toBe(rec.result === null);
    expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
  });

  it('plays a different game for a seed and for its mirror (random against random)', async () => {
    const bots = RANDOM_BOTH;
    const a = await playGame(task({ bots, seed: 'mir' }), OPTS);
    const b = await playGame(task({ bots, seed: 'mir', mirror: true }), OPTS);
    expect(a.actions.length).toBeGreaterThan(0);
    expect(a.actions).not.toEqual(b.actions);
    expect(verifyRecord(b)).toEqual({ ok: true, errors: [] });
  });

  it('rejects an unknown scenario with a clear message', async () => {
    await expect(playGame(task({ scenarioId: 'no-such-scenario' }), OPTS)).rejects.toThrow(/unknown scenario.*no-such-scenario/i);
  });
});

describe('playGame with a bot whose session cannot dispose', () => {
  const ID = 'throwing-dispose-for-test';
  const disposed: string[] = [];
  beforeAll(() => {
    BOTS[ID] = {
      ...randomBot,
      id: ID,
      start: async (ctx) => {
        const session = await randomBot.start(ctx);
        return {
          ...session,
          dispose: () => {
            disposed.push(ctx.side);
            throw new Error('dispose blew up');
          },
        };
      },
    };
  });
  afterAll(() => {
    delete BOTS[ID];
  });

  it('disposes every session, keeps the finished game and reports the failures as warnings', async () => {
    disposed.length = 0;
    const warnings: string[] = [];
    const rec = await playGame(task({ bots: { am: ID, ge: ID } as GameTask['bots'], seed: 'dispose-1' }), { ...OPTS, maxSteps: 30, onWarning: (m) => warnings.push(m) });
    expect(rec.steps).toBeGreaterThan(0);
    expect(disposed.sort()).toEqual(['am', 'ge']);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('dispose blew up');
  });
});

describe('taskKey', () => {
  it('is stable and depends on los, mirror, seed and the bot version', () => {
    const base = task();
    expect(taskKey(base)).toBe(taskKey(task()));
    expect(taskKey(task({ los: 'pixel' }))).not.toBe(taskKey(base));
    expect(taskKey(task({ mirror: true }))).not.toBe(taskKey(base));
    expect(taskKey(task({ seed: 'play-2' }))).not.toBe(taskKey(base));
    expect(taskKey(task({ bots: { ...base.bots, ge: VARIANT_ID } }))).not.toBe(taskKey(base));
  });

  it('depends on the scenario and the balance', () => {
    expect(taskKey(task({ scenarioId: 'sk-s8' }))).not.toBe(taskKey(task()));
    expect(taskKey(task({ balance: ['ge'] }))).not.toBe(taskKey(task()));
  });
});

describe('taskKey with fingerprints', () => {
  const prints = { random: botFingerprint(randomBot), pass: botFingerprint(BOTS['pass']!) };

  it('takes the fingerprints given instead of resolving the bots', () => {
    const base = task();
    expect(taskKey(base, prints)).toBe(taskKey(base));
    expect(taskKey(base, { ...prints, pass: 'pass@2#other' })).not.toBe(taskKey(base));
  });

  it('falls back to the registry for a local bot without an entry', () => {
    expect(taskKey(task(), { random: prints.random })).toBe(taskKey(task()));
  });

  it('refuses a remote bot without a fingerprint, with a clear message', () => {
    const t = task({ bots: { am: 'random', ge: 'remote:http://127.0.0.1:1/x' } as GameTask['bots'] });
    expect(() => taskKey(t)).toThrow('fingerprint for remote bot remote:http://127.0.0.1:1/x required');
    expect(() => taskKey(t, prints)).toThrow(/fingerprint for remote bot/);
  });

  it('keys a remote bot by its fingerprint, not by the address it is served from', () => {
    const at = (url: string): GameTask => task({ bots: { am: 'random', ge: `remote:${url}` } as GameTask['bots'] });
    const f = (url: string, print: string) => ({ ...prints, [`remote:${url}`]: print });
    const a = taskKey(at('http://127.0.0.1:1/x'), f('http://127.0.0.1:1/x', 'remote:x@1#h'));
    expect(taskKey(at('http://127.0.0.1:2/x'), f('http://127.0.0.1:2/x', 'remote:x@1#h'))).toBe(a);
    expect(taskKey(at('http://127.0.0.1:1/x'), f('http://127.0.0.1:1/x', 'remote:x@2#h'))).not.toBe(a);
  });
});

describe('resolveSpec and botFingerprint', () => {
  it('resolves a plain spec through the registry', async () => {
    expect(await resolveSpec('random')).toBe(randomBot);
  });

  it('fingerprints a bot as id@version#paramsHash', () => {
    const d = randomBot.describe();
    expect(botFingerprint(randomBot)).toBe(`random@${randomBot.version}#${d.paramsHash}`);
  });

  it('rejects a remote spec that cannot be reached, naming the address', async () => {
    await expect(resolveSpec('remote:http://127.0.0.1:1/nobody')).rejects.toThrow(/127\.0\.0\.1:1\/nobody/);
  });

  it('fails a game whose bot no longer matches the fingerprint it was keyed with', async () => {
    await expect(playGame(task(), { ...OPTS, fingerprints: { pass: 'pass@9#stale' } })).rejects.toThrow(/keyed with pass@9#stale/);
  });
});

describe('balance reaches the bots', () => {
  const seen: (string[] | undefined)[] = [];
  const spyId = 'balance-spy-for-test';
  beforeAll(() => {
    BOTS[spyId] = {
      ...randomBot,
      id: spyId,
      start: async (init) => {
        seen.push(init.balance);
        return randomBot.start(init);
      },
    };
  });
  afterAll(() => {
    delete BOTS[spyId];
  });

  it('passes a non-empty balance to bot.start and nothing when there is none', async () => {
    const bots = { am: spyId, ge: spyId } as GameTask['bots'];
    await playGame(task({ bots, balance: ['ge'] }), { ...OPTS, maxSteps: 3 });
    expect(seen).toEqual([['ge'], ['ge']]);
    seen.length = 0;
    await playGame(task({ bots }), { ...OPTS, maxSteps: 3 });
    expect(seen).toEqual([undefined, undefined]);
  });
});

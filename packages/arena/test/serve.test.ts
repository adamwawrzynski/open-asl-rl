import { decide, loadManifest, randomBot, remoteBot, rngFor, type BotRuntime } from '@asl/bots';
import { newGame, scenarioById } from '@asl/content';
import { deepEqual, type Action, type Engine, type GameState } from '@asl/engine';
import { redactState } from '@asl/rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildManifest } from '../src/manifest';
import { buildLeaderboard } from '../src/report';
import { botFingerprint } from '../src/play';
import { serveBots, servedDescription } from '../src/serve';
import { fakeSeries } from './fixtures';

// TODO(T12): switch to the real heuristic bot once the submodule contains it
const STRONG: BotRuntime = { ...randomBot, id: 'heuristic', name: 'Stand-in for the heuristic bot' };

// Generous limits: the machine may be loaded. No timing assertions.
const TIMEOUT = 60_000;

type Served = Awaited<ReturnType<typeof serveBots>>;
const open: Served[] = [];
async function serve(opts: Partial<Parameters<typeof serveBots>[0]> = {}): Promise<Served> {
  const s = await serveBots({ bots: [STRONG, randomBot], port: 0, ...opts });
  open.push(s);
  return s;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

async function post(url: string, body: unknown, init: { raw?: boolean } = {}): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: init.raw ? (body as string) : JSON.stringify(body) });
}

/** The first decision of sk-s7 with a choice (more than one legal action): the side that moves, its redacted view and the legal actions, as `/choose` receives them. */
function firstDecision(seed = 's') {
  const game = newGame(scenarioById('sk-s7')!, seed, { los: 'grid' });
  let state = game.state;
  for (let i = 0; i < 200; i++) {
    const side = game.engine.currentDecision(state)!.owner;
    const legal = game.engine.legalActions(state, side);
    if (legal.length > 1) return { game, side, view: redactState(game.engine, state, side), legal };
    state = game.engine.submit(state, legal[0]!).state;
  }
  throw new Error('no decision with a choice in the first 200 steps');
}

describe('serveBots', () => {
  it('serves a bot that remoteBot plays 40 legal actions of sk-s7 with', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const remote = await remoteBot(`${s.url}/heuristic`);
    expect(remote.id).toBe('remote:heuristic');
    expect(remote.name).toBe(STRONG.name);
    const scenario = scenarioById('sk-s7')!;
    const game = newGame(scenario, 'serve-40', { los: 'grid' });
    const { engine } = game;
    const sessions = new Map(
      await Promise.all(
        game.state.sides.map(async (side) => [side, await remote.start({ scenario, side, engine, seed: 'serve-40' })] as const),
      ),
    );
    let state: GameState = game.state;
    for (let i = 0; i < 40 && !state.result; i++) {
      const side = engine.currentDecision(state)!.owner;
      const legal = engine.legalActions(state, side);
      const action = await decide(engine, state, side, sessions.get(side)!, { rand: rngFor('serve-40', side, remote.id) });
      expect(action).not.toBeNull();
      expect(legal.some((a) => deepEqual(a, action))).toBe(true);
      state = engine.submit(state, action!).state;
    }
    for (const session of sessions.values()) session.dispose();
    expect(state.seq).toBeGreaterThan(0);
  });

  it('answers with the index of the action the bot picked, whatever its position in legal', { timeout: TIMEOUT }, async () => {
    const seen: { legal: Action[]; side: string; seed: string; scenario: string; budgetMs?: number }[] = [];
    const lastBot: BotRuntime = {
      ...randomBot,
      id: 'last',
      start: async (init) => ({
        choose: async ({ legal, budgetMs }) => {
          seen.push({ legal, side: init.side, seed: init.seed, scenario: init.scenario.id, ...(budgetMs !== undefined ? { budgetMs } : {}) });
          return legal[legal.length - 1]!;
        },
        dispose: () => {},
      }),
    };
    const s = await serve({ bots: [lastBot] });
    const { side, view, legal } = firstDecision();
    expect(legal.length).toBeGreaterThan(1);
    expect((await post(`${s.url}/last/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' })).status).toBe(200);
    const res = await post(`${s.url}/last/choose`, { session: 'a', view, legal, seed: 'x', budgetMs: 1500 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ index: legal.length - 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ side, seed: 'x', scenario: 'sk-s7', budgetMs: 1500 });
    expect(seen[0]!.legal).toEqual(legal);
  });

  it('answers 500 with an error when the bot picks an action that is not in legal', { timeout: TIMEOUT }, async () => {
    const rogue: BotRuntime = {
      ...randomBot,
      id: 'rogue',
      start: async () => ({ choose: async () => ({ type: 'no-such-action', side: 'x' }) as unknown as Action, dispose: () => {} }),
    };
    const s = await serve({ bots: [rogue] });
    const { side, view, legal } = firstDecision();
    await post(`${s.url}/rogue/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    const res = await post(`${s.url}/rogue/choose`, { session: 'a', view, legal, seed: 'x' });
    expect(res.status).toBe(500);
    expect(typeof ((await res.json()) as { error: string }).error).toBe('string');
    expect((await fetch(`${s.url}/rogue/describe`)).status).toBe(200);
  });

  it('describes a bot as protocol v1', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const res = await fetch(`${s.url}/heuristic/describe`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const d = (await res.json()) as Record<string, unknown>;
    expect(d).toMatchObject({ v: 1, id: 'heuristic', name: STRONG.name, version: STRONG.version, ...servedDescription(STRONG, 'grid') });
    expect(d['params']).toEqual({ los: 'grid' });
  });

  it('lists only the supported scenarios when a bot does not play them all', { timeout: TIMEOUT }, async () => {
    const picky: BotRuntime = { ...randomBot, id: 'picky', supports: (sc) => sc.id === 'sk-s7' };
    const s = await serve({ bots: [picky] });
    const d = (await (await fetch(`${s.url}/picky/describe`)).json()) as { supports?: { scenarios?: string[] } };
    expect(d.supports?.scenarios).toEqual(['sk-s7']);
    const full = (await (await fetch(`${(await serve()).url}/heuristic/describe`)).json()) as { supports?: unknown };
    expect(full.supports).toBeUndefined();
  });

  it('serves /manifest.json, which loadManifest accepts, only when one is given', { timeout: TIMEOUT }, async () => {
    const without = await serve();
    expect((await fetch(`${without.url}/manifest.json`)).status).toBe(404);

    const d = buildLeaderboard(
      [...fakeSeries('sk-s7', 'heuristic', 'random', 10, () => 'a'), ...fakeSeries('sk-s7', 'random', 'heuristic', 10, () => 'b')],
      { resamples: 3 },
    );
    const manifest = buildManifest(d, { baseUrl: 'http://127.0.0.1:8787' });
    const s2 = await serve({ manifest });
    const res = await fetch(`${s2.url}/manifest.json`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { v: number }).v).toBe(1);
    const entries = await loadManifest(`${s2.url}/manifest.json`);
    expect(entries.warnings).toEqual([]);
    expect(entries.map((e) => e.id).sort()).toEqual(['heuristic', 'random']);
  });

  it('answers 404 for an unknown session and 400 for a body that is not JSON, and keeps serving', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const { view, legal } = firstDecision();
    const unknown = await post(`${s.url}/heuristic/choose`, { session: 'nope', view, legal, seed: 'x' });
    expect(unknown.status).toBe(404);
    expect(typeof ((await unknown.json()) as { error: string }).error).toBe('string');
    const notJson = await post(`${s.url}/heuristic/choose`, '{not json', { raw: true });
    expect(notJson.status).toBe(400);
    expect(typeof ((await notJson.json()) as { error: string }).error).toBe('string');
    expect((await fetch(`${s.url}/heuristic/describe`)).status).toBe(200);
  });

  it('answers 400 for JSON of the wrong shape', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const { side, view, legal } = firstDecision();
    await post(`${s.url}/heuristic/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    const bad: [string, unknown][] = [
      ['start', null],
      ['start', []],
      ['start', { session: 'a' }],
      ['start', { session: 'b', scenarioId: 'sk-s7', side: 'nobody', seed: 'x' }],
      ['start', { session: 'b', scenarioId: 'no-such-scenario', side, seed: 'x' }],
      ['start', { session: 'b', scenarioId: 'sk-s7', side, seed: 'x', balance: 'ger' }],
      ['choose', { session: 'a', view, legal: 'all', seed: 'x' }],
      ['choose', { session: 'a', view, legal: [1, 2], seed: 'x' }],
      ['choose', { session: 'a', view: 5, legal, seed: 'x' }],
      ['choose', { session: 'a', view, legal: [], seed: 'x' }],
      ['choose', { session: 'a', view, legal, seed: 'x', budgetMs: 'soon' }],
      ['choose', { session: 7, view, legal, seed: 'x' }],
      ['end', { session: 7 }],
    ];
    for (const [path, body] of bad) {
      const res = await post(`${s.url}/heuristic/${path}`, body);
      expect([path, res.status]).toEqual([path, 400]);
    }
    expect((await fetch(`${s.url}/heuristic/describe`)).status).toBe(200);
  });

  it('answers 404 for an unknown bot or path and 405 for a wrong method', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    expect((await fetch(`${s.url}/nobody/describe`)).status).toBe(404);
    expect((await fetch(`${s.url}/heuristic/nothing`)).status).toBe(404);
    expect((await fetch(`${s.url}/`)).status).toBe(404);
    expect((await fetch(`${s.url}/heuristic/start`)).status).toBe(405);
    expect((await post(`${s.url}/heuristic/describe`, {})).status).toBe(405);
  });

  it('sends the CORS headers on every answer and answers OPTIONS preflights', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const check = (res: Response): void => {
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('content-type');
      expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    };
    check(await fetch(`${s.url}/heuristic/describe`));
    check(await fetch(`${s.url}/nobody/describe`));
    check(await post(`${s.url}/heuristic/choose`, 'oops', { raw: true }));
    const pre = await fetch(`${s.url}/heuristic/choose`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    expect(pre.status).toBe(204);
    check(pre);
  });

  it('listens on 127.0.0.1 unless told otherwise', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('refuses a body above the size limit with 413 and keeps serving', { timeout: TIMEOUT }, async () => {
    const s = await serve({ maxBodyBytes: 1000 });
    const res = await post(`${s.url}/heuristic/start`, { session: 'a', padding: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect((await fetch(`${s.url}/heuristic/describe`)).status).toBe(200);
  });

  it('drops a session after its TTL (injected clock) and disposes the bot session', { timeout: TIMEOUT }, async () => {
    let now = 1_000_000;
    let disposed = 0;
    const counting: BotRuntime = {
      ...randomBot,
      start: async (init) => {
        const inner = await randomBot.start(init);
        return { choose: (r) => inner.choose(r), dispose: () => void disposed++ };
      },
    };
    const s = await serve({ bots: [counting], now: () => now });
    const { side, view, legal } = firstDecision();
    await post(`${s.url}/random/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    expect(s.sessionCount()).toBe(1);
    // Used within the TTL: the session lives on and its TTL restarts.
    now += 9 * 60_000;
    expect((await post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' })).status).toBe(200);
    now += 9 * 60_000;
    expect((await post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' })).status).toBe(200);
    now += 11 * 60_000;
    expect((await post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' })).status).toBe(404);
    expect(s.sessionCount()).toBe(0);
    expect(disposed).toBe(1);
  });

  it('ends a session on /end (also an unknown one) and disposes it', { timeout: TIMEOUT }, async () => {
    let disposed = 0;
    const counting: BotRuntime = {
      ...randomBot,
      start: async () => ({ choose: async ({ legal }) => legal[0]!, dispose: () => void disposed++ }),
    };
    const s = await serve({ bots: [counting] });
    const { side } = firstDecision();
    await post(`${s.url}/random/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    const ended = await post(`${s.url}/random/end`, { session: 'a' });
    expect(ended.status).toBe(200);
    expect(await ended.json()).toEqual({});
    expect(disposed).toBe(1);
    expect(s.sessionCount()).toBe(0);
    expect((await post(`${s.url}/random/end`, { session: 'a' })).status).toBe(200);
  });

  it('disposes the open sessions when closed', { timeout: TIMEOUT }, async () => {
    let disposed = 0;
    const counting: BotRuntime = {
      ...randomBot,
      start: async () => ({ choose: async ({ legal }) => legal[0]!, dispose: () => void disposed++ }),
    };
    const s = await serve({ bots: [counting] });
    const { side } = firstDecision();
    await post(`${s.url}/random/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    await s.close();
    expect(disposed).toBe(1);
    await s.close(); // closing twice is harmless
  });

  it('rejects bots whose id cannot be a manifest id, and duplicate ids', async () => {
    await expect(serveBots({ bots: [{ ...randomBot, id: 'Bad Id' }], port: 0 })).rejects.toThrow(/id/);
    await expect(serveBots({ bots: [randomBot, randomBot], port: 0 })).rejects.toThrow(/duplicate/i);
  });

  /** The LOS mode an engine was built for: only a pixel map has a `losAt` tracer. */
  const losOf = (engine: Engine): string => (typeof (engine.statics as unknown as { map: { opts: { losAt?: unknown } } }).map.opts.losAt === 'function' ? 'pixel' : 'grid');

  it('evaluates in the configured LOS (default grid) and reports it in the served description', { timeout: TIMEOUT }, async () => {
    const seen: string[] = [];
    const spy: BotRuntime = { ...randomBot, id: 'spy', start: async (init) => (seen.push(losOf(init.engine)), randomBot.start(init)) };
    const { side } = firstDecision();
    const hashes: Record<string, string> = {};
    const prints: Record<string, string> = {};
    for (const los of [undefined, 'grid', 'pixel'] as const) {
      const s = await serve({ bots: [spy], ...(los ? { los } : {}) });
      await post(`${s.url}/spy/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
      const d = (await (await fetch(`${s.url}/spy/describe`)).json()) as { params: { los: string }; paramsHash: string };
      expect(d.params.los).toBe(los ?? 'grid');
      hashes[los ?? 'default'] = d.paramsHash;
      prints[los ?? 'default'] = botFingerprint(await remoteBot(`${s.url}/spy`));
    }
    expect(seen).toEqual(['grid', 'grid', 'pixel']);
    // The LOS is part of the description, so a run's fingerprint shows it.
    expect(hashes['default']).toBe(hashes['grid']);
    expect(hashes['pixel']).not.toBe(hashes['grid']);
    expect(prints['pixel']).not.toBe(prints['grid']);
    expect(prints['default']).toBe(prints['grid']);
  });

  it('keeps one session and disposes the older one when two /start calls with one id overlap', { timeout: TIMEOUT }, async () => {
    let entered = 0;
    let disposed = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const slow: BotRuntime = {
      ...randomBot,
      start: async () => {
        entered++;
        await gate;
        return { choose: async ({ legal }) => legal[0]!, dispose: () => void disposed++ };
      },
    };
    const s = await serve({ bots: [slow] });
    const { side } = firstDecision();
    const body = { session: 'same', scenarioId: 'sk-s7', side, seed: 'x' };
    const both = Promise.all([post(`${s.url}/random/start`, body), post(`${s.url}/random/start`, body)]);
    await vi.waitFor(() => expect(entered).toBe(2), { timeout: 30_000 });
    release();
    expect((await both).map((r) => r.status)).toEqual([200, 200]);
    expect(s.sessionCount()).toBe(1);
    expect(disposed).toBe(1);
  });

  it('holds the session cap when /start calls overlap', { timeout: TIMEOUT }, async () => {
    let entered = 0;
    let disposed = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const slow: BotRuntime = {
      ...randomBot,
      start: async () => {
        entered++;
        await gate;
        return { choose: async ({ legal }) => legal[0]!, dispose: () => void disposed++ };
      },
    };
    const s = await serve({ bots: [slow], maxSessions: 1 });
    const { side } = firstDecision();
    const start = (session: string) => post(`${s.url}/random/start`, { session, scenarioId: 'sk-s7', side, seed: 'x' });
    const both = Promise.all([start('a'), start('b')]);
    await vi.waitFor(() => expect(entered).toBe(2), { timeout: 30_000 });
    release();
    expect((await both).map((r) => r.status).sort()).toEqual([200, 503]);
    expect(s.sessionCount()).toBe(1);
    expect(disposed).toBe(1);
  });

  it('answers 409 to a /choose while the session is still choosing', { timeout: TIMEOUT }, async () => {
    let entered = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const slow: BotRuntime = {
      ...randomBot,
      start: async () => ({
        choose: async ({ legal }) => {
          entered++;
          await gate;
          return legal[0]!;
        },
        dispose: () => {},
      }),
    };
    const s = await serve({ bots: [slow] });
    const { side, view, legal } = firstDecision();
    await post(`${s.url}/random/start`, { session: 'a', scenarioId: 'sk-s7', side, seed: 'x' });
    const first = post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' });
    await vi.waitFor(() => expect(entered).toBe(1), { timeout: 30_000 });
    const second = await post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' });
    expect(second.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    // Free again afterwards.
    expect((await post(`${s.url}/random/choose`, { session: 'a', view, legal, seed: 'x' })).status).toBe(200);
  });

  it('echoes the requested headers in a preflight and answers a Private Network Access preflight', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const pre = await fetch(`${s.url}/heuristic/choose`, {
      method: 'OPTIONS',
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-api-key', 'access-control-request-private-network': 'true' },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toBe('content-type, x-api-key');
    expect(pre.headers.get('access-control-allow-private-network')).toBe('true');
    const plain = await fetch(`${s.url}/heuristic/choose`, { method: 'OPTIONS' });
    expect(plain.headers.get('access-control-allow-headers')).toBe('content-type');
    expect(plain.headers.get('access-control-allow-private-network')).toBeNull();
  });
});

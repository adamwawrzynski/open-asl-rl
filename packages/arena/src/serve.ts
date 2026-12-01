import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isRecord, paramsHash, rngFor, type BotManifest, type BotRuntime, type BotSession } from '@asl/bots';
import { PLAYABLE_SCENARIOS, applyBalance, engineFor, scenarioById } from '@asl/content';
import { deepEqual, type Action, type GameState, type SideId } from '@asl/engine';
import { BOT_ID_PATTERN } from './manifest';
import type { LosMode } from './record';

export interface ServeOptions {
  bots: BotRuntime[];
  /** 0 picks a free port. */
  port: number;
  /** Default `127.0.0.1`: the bots see the game views they are sent, so they are not exposed to the network unasked. */
  host?: string;
  /**
   * Line-of-sight mode of the engine each session's bot evaluates in (the protocol does not carry it). Default `grid`,
   * the arena's default, so a served bot sees the game model of a local run. It is part of the bot's served
   * description (`params.los`, and so of its `paramsHash` and fingerprint).
   */
  los?: LosMode;
  /** Served at `/manifest.json` when given. */
  manifest?: BotManifest;
  /** The clock sessions expire by (ms); a test hook. Default `Date.now`. */
  now?: () => number;
  /** Idle time after which a session is dropped. Default 10 minutes. */
  sessionTtlMs?: number;
  /** Largest request body accepted; a bigger one is answered with 413. Default 1 MB. */
  maxBodyBytes?: number;
  /** Most sessions open at once; `/start` is answered with 503 beyond it. Default 1000. */
  maxSessions?: number;
}

export interface BotServer {
  /** The address the server listens on, e.g. `http://127.0.0.1:8787`; a bot lives at `<url>/<id>`. */
  url: string;
  /** Sessions currently open (expired ones are dropped on every request and by a periodic sweep). */
  sessionCount(): number;
  /** Stops the server, drops every connection and disposes the open sessions. Safe to call twice. */
  close(): Promise<void>;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_BODY = 1024 * 1024;
const DEFAULT_MAX_SESSIONS = 1000;
const SWEEP_EVERY_MS = 30_000;
const MAX_SESSION_ID = 200;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
} as const;

/** A failure the client is told about: its status and message go into the answer. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function str(body: Record<string, unknown>, field: string, max = 1000): string {
  const v = body[field];
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new HttpError(400, `"${field}" must be a non-empty string`);
  return v;
}

/** The scenarios `bot` plays on both sides, or null when that is all of the playable ones (then `describe` omits the list). */
function supportedScenarios(bot: BotRuntime): string[] | null {
  const ids = PLAYABLE_SCENARIOS.filter((s) => s.sides.every((sd) => bot.supports(s, sd.side))).map((s) => s.id);
  return ids.length === PLAYABLE_SCENARIOS.length ? null : ids;
}

/** What `/describe` answers: the bot's parameters plus the LOS mode it is served with, and the hash of both. */
export function servedDescription(bot: BotRuntime, los: LosMode): { params: Record<string, unknown>; paramsHash: string } {
  const params = { ...bot.describe().params, los };
  return { params, paramsHash: paramsHash(params) };
}

interface Session {
  bot: string;
  /** Set while a `/choose` of this session is being answered. */
  busy: boolean;
  session: BotSession;
  rand: () => number;
  expires: number;
}

function disposeQuietly(session: BotSession): void {
  try {
    session.dispose();
  } catch {
    /* a bot that fails to clean up must not take the server down */
  }
}

/**
 * Serves bots over the remote bot HTTP protocol (version 1, see `@asl/bots` README): `GET /<id>/describe`,
 * `POST /<id>/start|choose|end`, and `GET /manifest.json` when a manifest is given. Answers carry CORS headers and
 * `OPTIONS` is answered, so a browser app on another port can call it. Sessions live in memory and expire after
 * `sessionTtlMs` without use. `/choose` answers with the index, in `legal`, of the action the bot picked; a pick that
 * is not in `legal` is a 500, never a wrong index. Bad JSON or a wrong shape is a 400, an unknown session a 404.
 */
export async function serveBots(opts: ServeOptions): Promise<BotServer> {
  const bots = new Map<string, BotRuntime>();
  for (const bot of opts.bots) {
    if (!BOT_ID_PATTERN.test(bot.id)) throw new Error(`bot id "${bot.id}" cannot be served: use ${BOT_ID_PATTERN.source}`);
    if (bots.has(bot.id)) throw new Error(`duplicate bot id "${bot.id}"`);
    bots.set(bot.id, bot);
  }
  const scenarios = new Map(opts.bots.map((b) => [b.id, supportedScenarios(b)] as const));
  const los = opts.los ?? 'grid';
  const now = opts.now ?? Date.now;
  const ttl = opts.sessionTtlMs ?? DEFAULT_TTL_MS;
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const maxSessions = opts.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const host = opts.host ?? '127.0.0.1';
  const sessions = new Map<string, Session>();

  const drop = (key: string): void => {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    disposeQuietly(s.session);
  };
  const sweep = (): void => {
    const t = now();
    for (const [key, s] of sessions) if (s.expires <= t) drop(key);
  };
  const sessionKey = (bot: string, id: string): string => `${bot}/${id}`;

  const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void => {
    const payload = JSON.stringify(body);
    res.writeHead(status, { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
    res.end(payload);
  };

  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBody) throw new HttpError(413, `body larger than ${maxBody} bytes`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > maxBody) throw new HttpError(413, `body larger than ${maxBody} bytes`);
      chunks.push(chunk as Buffer);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'the body is not valid JSON');
    }
    if (!isRecord(parsed)) throw new HttpError(400, 'the body must be a JSON object');
    return parsed;
  };

  const start = async (bot: BotRuntime, body: Record<string, unknown>): Promise<void> => {
    const id = str(body, 'session', MAX_SESSION_ID);
    const base = scenarioById(str(body, 'scenarioId'));
    if (!base) throw new HttpError(400, `unknown scenario "${String(body['scenarioId'])}"`);
    const side = str(body, 'side') as SideId;
    if (!base.sides.some((s) => s.side === side)) throw new HttpError(400, `scenario ${base.id} has no side "${side}"`);
    const seed = str(body, 'seed');
    const balanceRaw = body['balance'];
    if (balanceRaw !== undefined && (!Array.isArray(balanceRaw) || !balanceRaw.every((b) => typeof b === 'string'))) {
      throw new HttpError(400, '"balance" must be a list of side ids');
    }
    const balance = balanceRaw as string[] | undefined;
    let scenario = base;
    if (balance && balance.length > 0) {
      try {
        scenario = applyBalance(base, balance);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }
    if (!bot.supports(scenario, side)) throw new HttpError(400, `bot ${bot.id} does not support side ${side} of ${scenario.id}`);
    const key = sessionKey(bot.id, id);
    drop(key); // a repeated /start replaces the session
    if (sessions.size >= maxSessions) throw new HttpError(503, 'too many open sessions');
    const session = await bot.start({ scenario, side, engine: engineFor(scenario, { los }), seed, ...(balance ? { balance } : {}) });
    // Another /start may have finished while this one awaited: the newer session wins, the cap holds.
    drop(key);
    if (sessions.size >= maxSessions) {
      disposeQuietly(session);
      throw new HttpError(503, 'too many open sessions');
    }
    // `seed` is already the per-bot value the protocol sends (derived from the game seed, side and `remote:<bot id>`), not
    // the game seed itself, so this stream is rngFor(derivedSeed, side, botId): deterministic per game, but it is not the
    // stream the bot gets in a local run (rngFor(gameSeed, side, botId)), so a served bot does not replay a local game exactly.
    sessions.set(key, { bot: bot.id, busy: false, session, rand: rngFor(seed, side, bot.id), expires: now() + ttl });
  };

  const choose = async (bot: BotRuntime, body: Record<string, unknown>, signal: AbortSignal): Promise<number> => {
    const id = str(body, 'session', MAX_SESSION_ID);
    const view = body['view'];
    if (!isRecord(view)) throw new HttpError(400, '"view" must be an object');
    const legal = body['legal'];
    if (!Array.isArray(legal) || legal.length === 0 || !legal.every((a) => isRecord(a) && typeof a['type'] === 'string')) {
      throw new HttpError(400, '"legal" must be a non-empty list of actions');
    }
    const budget = body['budgetMs'];
    if (budget !== undefined && (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0)) {
      throw new HttpError(400, '"budgetMs" must be a non-negative number');
    }
    const key = sessionKey(bot.id, id);
    const s = sessions.get(key);
    if (!s) throw new HttpError(404, 'unknown session (it may have expired): start it again');
    if (s.busy) throw new HttpError(409, 'this session is already choosing: wait for the answer');
    s.expires = now() + ttl;
    const actions = legal as Action[];
    let picked: Action;
    s.busy = true;
    try {
      picked = await s.session.choose({ view: view as unknown as GameState, legal: actions, rand: s.rand, ...(budget !== undefined ? { budgetMs: budget } : {}), signal });
    } catch (e) {
      throw new HttpError(500, `the bot failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      s.busy = false;
    }
    s.expires = now() + ttl;
    const index = actions.findIndex((a) => deepEqual(a, picked));
    if (index < 0) throw new HttpError(500, `the bot picked an action that is not among the ${actions.length} legal ones`);
    return index;
  };

  const route = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    sweep();
    if (req.method === 'OPTIONS') {
      // Echo what the browser asks to send (a bot client may add headers), and answer a Private Network Access preflight.
      const asked = req.headers['access-control-request-headers'];
      res.writeHead(204, {
        ...CORS,
        'access-control-allow-headers': typeof asked === 'string' && asked.length > 0 ? asked : CORS['access-control-allow-headers'],
        ...(req.headers['access-control-request-private-network'] === 'true' ? { 'access-control-allow-private-network': 'true' } : {}),
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    let parts: string[];
    try {
      parts = new URL(req.url ?? '/', 'http://localhost').pathname.split('/').slice(1).map(decodeURIComponent);
    } catch {
      throw new HttpError(404, 'not found');
    }
    if (parts.length === 1 && parts[0] === 'manifest.json' && opts.manifest) {
      if (req.method !== 'GET') throw new HttpError(405, 'use GET');
      return send(res, 200, opts.manifest);
    }
    const bot = parts.length === 2 ? bots.get(parts[0]!) : undefined;
    if (!bot) throw new HttpError(404, 'not found');
    const action = parts[1];
    if (action === 'describe') {
      if (req.method !== 'GET') throw new HttpError(405, 'use GET');
      const d = servedDescription(bot, los);
      const list = scenarios.get(bot.id);
      return send(res, 200, {
        v: 1,
        id: bot.id,
        name: bot.name,
        version: bot.version,
        params: d.params,
        paramsHash: d.paramsHash,
        ...(list ? { supports: { scenarios: list } } : {}),
      });
    }
    if (action !== 'start' && action !== 'choose' && action !== 'end') throw new HttpError(404, 'not found');
    if (req.method !== 'POST') throw new HttpError(405, 'use POST');
    const body = await readJson(req);
    if (action === 'start') {
      await start(bot, body);
      return send(res, 200, {});
    }
    if (action === 'choose') {
      const abort = new AbortController();
      // The player went away: let the bot stop thinking.
      res.on('close', () => {
        if (!res.writableFinished) abort.abort();
      });
      return send(res, 200, { index: await choose(bot, body, abort.signal) });
    }
    drop(sessionKey(bot.id, str(body, 'session', MAX_SESSION_ID)));
    return send(res, 200, {});
  };

  const server = createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof HttpError ? e.message : `internal error: ${e instanceof Error ? e.message : String(e)}`;
      const extra: Record<string, string> = {};
      if (status === 405) extra['allow'] = req.method === 'GET' ? 'POST' : 'GET';
      if (status === 413) {
        // The rest of the body is not read: close the connection once the answer is out.
        extra['connection'] = 'close';
        res.once('finish', () => req.destroy());
      }
      send(res, status, { error: message }, extra);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const sweeper = setInterval(sweep, SWEEP_EVERY_MS);
  sweeper.unref();

  const { port } = server.address() as AddressInfo;
  const shown = host.includes(':') ? `[${host}]` : host;
  let closing: Promise<void> | null = null;
  return {
    url: `http://${shown}:${port}`,
    sessionCount: () => sessions.size,
    close: () => {
      closing ??= new Promise<void>((resolve) => {
        clearInterval(sweeper);
        for (const key of [...sessions.keys()]) drop(key);
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}

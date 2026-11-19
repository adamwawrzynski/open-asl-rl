import type { BotLevel, BotManifest, BotRuntime, ManifestEntry } from '@asl/bots';
import { toElo } from './rating';
import type { LeaderboardBot, LeaderboardData } from './report';

export interface ManifestOptions {
  /** Address the bots are served at (see `serveBots`): the endpoint of a bot is `baseUrl/<id>`. */
  baseUrl: string;
  /** Levels by bot id; they win over the levels derived from the ratings. */
  levels?: Record<string, BotLevel>;
  /**
   * The bots a server serves under `baseUrl`. The manifest then lists exactly these: each with the identity (name,
   * version, parameters) of the served bot, and the rating of the leaderboard variant that has the same id, version
   * and `paramsHash`. A served bot the leaderboard has no such variant for (never rated, or only other versions or
   * parameters) is still listed, but without a rating or a derived level: a rating is never advertised for a bot
   * that is not the one served. Without `served` the leaderboard is published as it is.
   */
  served?: BotRuntime[];
}

/** The ids the manifest format (and `serveBots`) accepts. */
export const BOT_ID_PATTERN = /^[a-z0-9._-]{1,40}$/;

const LEVELS: BotLevel[] = ['easy', 'medium', 'hard'];

function mean(xs: number[]): number {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}

/**
 * Per-scenario Elo of a bot: its rating in each scenario, averaged over the sides it played. A scenario that is flagged
 * (`side-determined` or `non-discriminating`, see `LeaderboardData.scenarioFlags`) is left out: its numbers are the
 * prior, not a measurement, and the game's bot picker would show them as if they were.
 */
function perScenario(d: LeaderboardData, key: string): Record<string, number> {
  const out: Record<string, number> = {};
  const flagged = new Set(d.scenarioFlags.filter((f) => f.excluded).map((f) => f.scenarioId));
  for (const scenario of Object.keys(d.fit.perScenarioSide).sort()) {
    if (flagged.has(scenario)) continue;
    const bySide = Object.values(d.fit.perScenarioSide[scenario]?.[key] ?? {}).filter(Number.isFinite);
    const r = bySide.length > 0 ? mean(bySide) : d.fit.perScenario[scenario]?.[key];
    if (r !== undefined && Number.isFinite(r)) out[scenario] = toElo(r);
  }
  return out;
}

/**
 * The bot list of a leaderboard, in the format `loadManifest` of `@asl/bots` reads: one entry per bot id, served at
 * `baseUrl/<id>`, with its global and per-scenario ratings on the Elo scale. A bot that occurs in several variants
 * (versions or parameters) is listed once, as its highest-rated variant, since a server answers for one bot per id;
 * with `opts.served` the served variant is the one listed (see `ManifestOptions.served`). Entries describe the bot itself
 * (its own parameters); the server's `/describe` adds the LOS mode it plays in.
 * Bots whose id is not a valid manifest id (for example `remote:...` bots, which are served elsewhere) are left out.
 * The level comes from `opts.levels`, else from the terciles of the global rating (weakest third easy, strongest
 * third hard) when at least 3 bots are rated, else it is left out.
 */
export function buildManifest(d: LeaderboardData, opts: ManifestOptions): BotManifest {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const globalOf = (b: LeaderboardBot): number | undefined => {
    const r = d.fit.global[b.key];
    return r !== undefined && Number.isFinite(r) ? toElo(r) : undefined;
  };

  interface Pick {
    id: string;
    name: string;
    version: string;
    params: Record<string, unknown>;
    paramsHash: string;
    /** The leaderboard variant whose rating the entry carries. */
    variant?: LeaderboardBot;
  }
  const fromVariant = (b: LeaderboardBot): Pick => ({ id: b.id, name: b.name, version: b.version, params: b.params, paramsHash: b.paramsHash, variant: b });
  let chosen: Pick[];
  if (opts.served) {
    chosen = opts.served.map((bot): Pick => {
      const own = bot.describe();
      const variant = d.bots.find((b) => b.id === bot.id && b.version === bot.version && b.paramsHash === own.paramsHash);
      return { id: bot.id, name: bot.name, version: bot.version, params: own.params, paramsHash: own.paramsHash, ...(variant ? { variant } : {}) };
    });
  } else {
    const best = new Map<string, LeaderboardBot>();
    for (const b of d.bots) {
      if (!BOT_ID_PATTERN.test(b.id)) continue;
      const held = best.get(b.id);
      if (!held || (globalOf(b) ?? -Infinity) >= (globalOf(held) ?? -Infinity)) best.set(b.id, b);
    }
    chosen = [...best.values()].map(fromVariant);
  }
  chosen = chosen.filter((p) => BOT_ID_PATTERN.test(p.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const ratingOf = (p: Pick): number | undefined => (p.variant ? globalOf(p.variant) : undefined);
  const rated = chosen.filter((p) => ratingOf(p) !== undefined).sort((a, b) => ratingOf(a)! - ratingOf(b)! || (a.id < b.id ? -1 : 1));
  const tercile = new Map<string, BotLevel>();
  if (rated.length >= 3) rated.forEach((b, i) => tercile.set(b.id, LEVELS[Math.floor((i * 3) / rated.length)]!));

  const bots = chosen.map((b): ManifestEntry => {
    const global = ratingOf(b);
    const scenarios = b.variant ? perScenario(d, b.variant.key) : {};
    const level = (opts.levels && Object.hasOwn(opts.levels, b.id) ? opts.levels[b.id] : undefined) ?? tercile.get(b.id);
    return {
      id: b.id,
      name: b.name,
      version: b.version,
      endpoint: `${base}/${b.id}`,
      params: b.params,
      paramsHash: b.paramsHash,
      ...(level !== undefined ? { level } : {}),
      ...(global !== undefined || Object.keys(scenarios).length > 0
        ? { rating: { ...(global !== undefined ? { global } : {}), ...(Object.keys(scenarios).length > 0 ? { perScenario: scenarios } : {}) } }
        : {}),
    };
  });
  return { v: 1, bots };
}

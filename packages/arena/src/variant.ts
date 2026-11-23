import {
  DEFAULT_GREEDY2_CONFIG,
  DEFAULT_MCTS2_CONFIG,
  DEFAULT_PARAMS2,
  makeGreedy2Bot,
  makeHeuristic2Bot,
  makeMcts2Bot,
  type BotRuntime,
  type Greedy2Config,
  type Heuristic2Params,
  type Mcts2Config,
} from '@asl/bots';

/**
 * Self-describing bot variants: the bot spec `<kind>+<base64url(JSON overrides)>` names a bot of that kind built with
 * those overrides of its default configuration. A variant needs no registry entry, so every worker thread resolves it
 * for itself from the string alone. The encoding sorts the keys (at every depth), so equal overrides give one spec.
 *
 * Three kinds: `heuristic2` (overrides of the Heuristic 2 parameter vector, ARN-001) and the search bots `greedy2` and
 * `mcts2` (overrides of their default configuration, SEA-001: `base` and `presets` carry Heuristic 2 vectors, validated
 * as in ARN-001). The search kinds are not registered in the engine pin, so their bare id (`mcts2`, no payload) is a
 * spec too: the default configuration. `heuristic2` bare stays a registry id.
 */

/** Overrides of the Heuristic 2 parameter vector. */
export type VariantOverrides = Record<string, number | boolean>;
/** Overrides of the default parameter vector (`heuristic2`) or of the default configuration (the search kinds): any JSON object, validated by kind. */
export type VariantConfig = Record<string, unknown>;

export type VariantKind = 'heuristic2' | 'greedy2' | 'mcts2';
const KINDS: readonly VariantKind[] = ['heuristic2', 'greedy2', 'mcts2'];
/** The kinds that have no registry entry, so that their bare id names the default configuration. */
const SEARCH_KINDS: readonly VariantKind[] = ['greedy2', 'mcts2'];
const SEPARATOR = '+';
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** True for a spec of a kind with a search bot: `greedy2`, `mcts2`, or either followed by `+<payload>` (right or wrong). */
export function isSearchSpec(spec: string): boolean {
  return SEARCH_KINDS.some((kind) => spec === kind || spec.startsWith(kind + SEPARATOR));
}

/** True when `spec` is a variant spec (right or wrong): such a spec must never fall back to a registry lookup. */
export function isVariantSpec(spec: string): boolean {
  return isSearchSpec(spec) || spec.startsWith('heuristic2' + SEPARATOR);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The problems of a Heuristic 2 vector as messages that name the offending keys (empty = valid): unknown keys, values of
 * another `typeof` than the parameter's default, and non-finite numbers. `mergeParams2` would drop all of these silently.
 */
function parameterProblems(overrides: Record<string, unknown>): string[] {
  const defaults = DEFAULT_PARAMS2 as unknown as Record<string, unknown>;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(defaults, key)) {
      problems.push(`unknown parameter "${key}"`);
      continue;
    }
    const expected = typeof defaults[key];
    if (typeof value !== expected) {
      problems.push(`parameter "${key}" must be a ${expected}, got ${value === null ? 'null' : typeof value}`);
    } else if (typeof value === 'number' && !Number.isFinite(value)) {
      problems.push(`parameter "${key}" must be finite, got ${String(value)}`);
    }
  }
  return problems;
}

const DEFAULT_CONFIGS: Record<'greedy2' | 'mcts2', object> = { greedy2: DEFAULT_GREEDY2_CONFIG, mcts2: DEFAULT_MCTS2_CONFIG };

const typeName = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

/**
 * The problems of a search configuration against the kind's own default configuration (SRC-008), naming every offending
 * key: keys the default does not have, values of another type than the default's (a JSON `NaN` is `null`) and non-finite
 * numbers. The bot factories are laxer than this (`greedy2` accepts unknown keys and `null`), and a spec must never be
 * read more kindly than it is written.
 */
function configProblems(kind: 'greedy2' | 'mcts2', config: Record<string, unknown>): string[] {
  const defaults = DEFAULT_CONFIGS[kind] as Record<string, unknown>;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(defaults, key)) {
      problems.push(`unknown configuration key "${key}" (known: ${Object.keys(defaults).join(', ')})`);
      continue;
    }
    const expected = typeName(defaults[key]);
    if (typeName(value) !== expected) problems.push(`configuration key "${key}" must be of type ${expected}, got ${typeName(value)}`);
    else if (typeof value === 'number' && !Number.isFinite(value)) problems.push(`configuration key "${key}" must be finite, got ${String(value)}`);
  }
  return problems;
}

/**
 * The bot of a search kind built with `config`, or the reasons it cannot be. First the configuration against the kind's
 * defaults (`configProblems`) and the Heuristic 2 vectors (`base`, the `presets` entries that are objects) exactly as the
 * parameters of a `heuristic2` variant, every offending key of both; only when those are clean, the bot factory's own
 * validation of SRC-008 (ranges, preset names, combinations of keys), which reports the first problem it meets.
 * The arena builds `mcts2` with yielding disabled (`sliceMs` 0, SRC-009): costs are measured that way.
 */
function buildSearchBot(kind: 'greedy2' | 'mcts2', config: Record<string, unknown>): { bot: BotRuntime } | { problems: string[] } {
  const vectors: [string, unknown][] = [['base', config.base]];
  if (Array.isArray(config.presets)) config.presets.forEach((preset, i) => vectors.push([`presets[${i}]`, preset]));
  const problems = [
    ...configProblems(kind, config),
    ...vectors.flatMap(([where, vector]) => (isPlainObject(vector) ? parameterProblems(vector).map((p) => `${where}: ${p}`) : [])),
  ];
  if (problems.length > 0) return { problems };
  try {
    return { bot: kind === 'mcts2' ? makeMcts2Bot(config as Partial<Mcts2Config>, { sliceMs: 0 }) : makeGreedy2Bot(config as Partial<Greedy2Config>) };
  } catch (e) {
    return { problems: [e instanceof Error ? e.message : String(e)] };
  }
}

/** The problems of `overrides` for a bot of kind `base` as messages that name the offending keys (empty = valid). */
export function validateOverrides(base: string, overrides: Record<string, unknown>): string[] {
  if (base === 'heuristic2') return parameterProblems(overrides);
  if (base === 'greedy2' || base === 'mcts2') {
    const built = buildSearchBot(base, overrides);
    return 'problems' in built ? built.problems : [];
  }
  return [`unknown variant base "${base}" (only ${KINDS.map((k) => `"${k}"`).join(', ')} have variants)`];
}

/** The value with the keys of every object sorted, so that equal values give one JSON text. Arrays keep their order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

/** `<kind>+<base64url(JSON of the overrides, keys sorted at every depth)>`. Throws on invalid overrides, naming the keys. */
export function encodeVariant(base: VariantKind, overrides: VariantConfig): string {
  const problems = validateOverrides(base, overrides);
  if (problems.length > 0) throw new Error(`invalid variant overrides: ${problems.join('; ')}`);
  return base + SEPARATOR + Buffer.from(JSON.stringify(sortKeys(overrides)), 'utf8').toString('base64url');
}

/** The kind and overrides inside a variant spec, or the reason it is malformed (not validated against the parameters). */
function parse(spec: string): { kind: VariantKind; overrides: Record<string, unknown> } | { error: string } {
  if (!isVariantSpec(spec)) return { error: `"${spec}" is not a variant spec` };
  const kind = KINDS.find((k) => spec === k || spec.startsWith(k + SEPARATOR))!;
  if (spec === kind) return { kind, overrides: {} }; // a bare search id: the default configuration
  const payload = spec.slice(kind.length + SEPARATOR.length);
  if (payload.length === 0 || !BASE64URL.test(payload)) return { error: 'the overrides are not base64url' };
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { error: 'the overrides are not JSON' };
  }
  if (!isPlainObject(value)) return { error: 'the overrides are not a JSON object' };
  return { kind, overrides: value };
}

/** The kind and overrides of a variant spec, or null when `spec` is not a well-formed variant spec. Does not validate the keys. */
export function decodeVariant(spec: string): { base: VariantKind; overrides: VariantConfig } | null {
  const parsed = parse(spec);
  return 'error' in parsed ? null : { base: parsed.kind, overrides: parsed.overrides };
}

/**
 * A variant spec in its canonical encoding: two encodings of the same overrides (any key order, any spacing) give one
 * string, so they are one candidate and one task key. Anything else is returned unchanged: a registry id, a bare search
 * id, a remote bot, a malformed spec. Throws, like `encodeVariant`, on invalid overrides.
 */
export function canonicalSpec(spec: string): string {
  if (!spec.includes(SEPARATOR)) return spec;
  const decoded = decodeVariant(spec);
  return decoded === null ? spec : encodeVariant(decoded.base, decoded.overrides);
}

/**
 * The bot of a variant spec. Throws on a malformed spec and on invalid overrides, with a message that names the
 * offending keys: a variant never turns into another bot.
 */
export function resolveVariant(spec: string): BotRuntime {
  const parsed = parse(spec);
  if ('error' in parsed) throw new Error(`malformed variant spec: ${parsed.error}`);
  const { kind, overrides } = parsed;
  if (kind === 'heuristic2') {
    const problems = parameterProblems(overrides);
    if (problems.length > 0) throw new Error(`invalid variant overrides: ${problems.join('; ')}`);
    return makeHeuristic2Bot(overrides as Partial<Heuristic2Params>);
  }
  const built = buildSearchBot(kind, overrides);
  if ('problems' in built) throw new Error(`invalid variant overrides: ${built.problems.join('; ')}`);
  return built.bot;
}

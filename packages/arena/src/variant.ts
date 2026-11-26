import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_GREEDY2_CONFIG,
  DEFAULT_MCTS2_CONFIG,
  DEFAULT_PARAMS2,
  makeGreedy2Bot,
  makeHeuristic2Bot,
  loadImitationModel,
  loadValueModel,
  makeImitationBot,
  makeMcts2Bot,
  type BotRuntime,
  type Greedy2Config,
  type Heuristic2Params,
  type ImitationModel,
  type Mcts2Config,
  type ValueModel,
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
 *
 * `mcts2` has one key the default configuration lacks: `value`, the path of a model JSON file (VAL-007 (b); absolute, or
 * relative to the process cwd). The file is read, parsed and passed through the engine's `loadValueModel` whenever the
 * spec is validated or resolved, so a missing or invalid model is refused wherever a bad spec is, before any pool starts.
 * The spec stays text (the path), so workers resolve it for themselves; the bot's parameter hash includes the model hash.
 *
 * A fourth kind, `imit` (IMP-004), is the behaviour-cloned student: `imit+<base64url JSON>` with `model` (the path of an imitation
 * model JSON file, REQUIRED), `temperature` (a number >= 0, default 0) and `base` (Heuristic 2 overrides of its fall-back play). It
 * has no default configuration, so the bare id `imit` is a spec too, and an invalid one (the model is required). The model file
 * is read, parsed and passed through the engine's `loadImitationModel` whenever the spec is validated or resolved (like `value`
 * above), so a missing, unreadable or invalid model is refused wherever a bad spec is, before any pool starts. Every worker
 * thread resolves the spec for itself and so reads the model file itself (a few MB at most, IMP-005); the model file must therefore
 * not change while a run is in progress. Its sessions report search statistics like those of the search bots (`searches` 0).
 */

/** Overrides of the Heuristic 2 parameter vector. */
export type VariantOverrides = Record<string, number | boolean>;
/** Overrides of the default parameter vector (`heuristic2`) or of the default configuration (the search kinds): any JSON object, validated by kind. */
export type VariantConfig = Record<string, unknown>;

export type VariantKind = 'heuristic2' | 'greedy2' | 'mcts2' | 'imit';
const KINDS: readonly VariantKind[] = ['heuristic2', 'greedy2', 'mcts2', 'imit'];
/** The kinds that have no registry entry, so that their bare id is a spec (the default configuration; for `imit` an invalid one) and whose sessions report search statistics. */
const SEARCH_KINDS: readonly VariantKind[] = ['greedy2', 'mcts2', 'imit'];
const SEPARATOR = '+';
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** True for a spec of a kind whose bot reports search statistics: `greedy2`, `mcts2`, `imit`, or any of them followed by `+<payload>` (right or wrong). */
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
  // `value` is a known key of `mcts2` only, absent by default (VAL-007 (b)); `loadModel` checks its content.
  const known = kind === 'mcts2' ? [...Object.keys(defaults), VALUE_KEY] : Object.keys(defaults);
  const problems: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (kind === 'mcts2' && key === VALUE_KEY) continue;
    if (!Object.hasOwn(defaults, key)) {
      problems.push(`unknown configuration key "${key}" (known: ${known.join(', ')})`);
      continue;
    }
    const expected = typeName(defaults[key]);
    if (typeName(value) !== expected) problems.push(`configuration key "${key}" must be of type ${expected}, got ${typeName(value)}`);
    else if (typeof value === 'number' && !Number.isFinite(value)) problems.push(`configuration key "${key}" must be finite, got ${String(value)}`);
  }
  return problems;
}

/** The key of the learned value in an `mcts2` spec (VAL-007 (b)): the path of a model JSON file. */
const VALUE_KEY = 'value';

/**
 * The model a path under `key` names (`value` of `mcts2`, `model` of `imit`), or the reason it cannot be loaded. The message names
 * the key and the path; the cause (file system error, JSON syntax error, or the loader's own message, which names the first
 * offending field) follows it.
 */
function loadModelFile<T>(key: string, path: unknown, load: (json: unknown) => T): { model: T } | { problem: string } {
  if (typeof path !== 'string' || path.length === 0) return { problem: `configuration key "${key}" must be the path of a model file (a non-empty string), got ${typeof path === 'string' ? 'an empty string' : typeName(path)}` };
  const where = `configuration key "${key}" (model file "${path}")`;
  const full = resolve(path);
  const cacheKey = `${key}\u0000${full}`;
  // Per-process cache (IME-003): a spec is resolved for every game, and the model is up to 200000 weights of JSON; loading it in every game would charge the
  // load to the cost of the bot. An entry is served only while the file's mtime AND size are those it was loaded under; any other state (changed, missing) loads afresh.
  let stamp: { mtimeMs: number; size: number } | null = null;
  try {
    const st = statSync(full);
    stamp = { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    modelCache.delete(cacheKey);
  }
  const cached = modelCache.get(cacheKey);
  if (stamp !== null && cached !== undefined && cached.mtimeMs === stamp.mtimeMs && cached.size === stamp.size) {
    cacheStats.hits++;
    return { model: cached.model as T };
  }
  const started = performance.now();
  let text: string;
  try {
    text = readFileSync(full, 'utf8');
  } catch (e) {
    return { problem: `${where}: cannot read the file: ${e instanceof Error ? e.message : String(e)}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    modelCache.delete(cacheKey);
    return { problem: `${where}: the file is not JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  try {
    const model = load(json);
    const ms = performance.now() - started;
    cacheStats.loads++;
    cacheStats.loadMs += ms;
    cacheStats.lastLoad = { key, path: full, ms };
    if (stamp !== null) modelCache.set(cacheKey, { ...stamp, model });
    return { model };
  } catch (e) {
    modelCache.delete(cacheKey);
    return { problem: `${where}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const modelCache = new Map<string, { mtimeMs: number; size: number; model: unknown }>();
const cacheStats = { loads: 0, hits: 0, loadMs: 0, lastLoad: null as { key: string; path: string; ms: number } | null };

/** The real loads (read, parse, validate) and cache hits of model files in this process, the milliseconds the loads took, and the last load. */
export function modelCacheStats(): { loads: number; hits: number; loadMs: number; lastLoad: { key: string; path: string; ms: number } | null } {
  return { ...cacheStats, lastLoad: cacheStats.lastLoad === null ? null : { ...cacheStats.lastLoad } };
}

/** Empties the model cache and its counters (tests). */
export function clearModelCache(): void {
  modelCache.clear();
  cacheStats.loads = 0;
  cacheStats.hits = 0;
  cacheStats.loadMs = 0;
  cacheStats.lastLoad = null;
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
  // The model file: read only for `mcts2` (greedy2 has no `value`, reported above as an unknown key) and only when present.
  let model: ValueModel | undefined;
  if (kind === 'mcts2' && Object.hasOwn(config, VALUE_KEY)) {
    const loaded = loadModelFile(VALUE_KEY, config[VALUE_KEY], loadValueModel);
    if ('problem' in loaded) problems.push(loaded.problem);
    else model = loaded.model;
  }
  if (problems.length > 0) return { problems };
  try {
    if (kind === 'greedy2') return { bot: makeGreedy2Bot(config as Partial<Greedy2Config>) };
    const { [VALUE_KEY]: _path, ...rest } = config;
    return { bot: makeMcts2Bot({ ...(rest as Partial<Mcts2Config>), ...(model ? { value: model } : {}) }, { sliceMs: 0 }) };
  } catch (e) {
    return { problems: [e instanceof Error ? e.message : String(e)] };
  }
}

/** The keys of an `imit` spec (IMP-004). */
const IMIT_KEYS: readonly string[] = ['model', 'temperature', 'base'];
const IMIT_MODEL_KEY = 'model';

/**
 * The `imit` bot built with `config`, or the reasons it cannot be: unknown keys (every one named), the required `model` path (read
 * and loaded here, so a bad file is refused now), the type of `temperature` and the Heuristic 2 vector `base` (every offending key);
 * only when those are clean, the factory's own validation (the range of the temperature), which reports the first problem.
 */
function buildImitationBot(config: Record<string, unknown>): { bot: BotRuntime } | { problems: string[] } {
  const problems: string[] = [];
  for (const key of Object.keys(config)) {
    if (!IMIT_KEYS.includes(key)) problems.push(`unknown configuration key "${key}" (known: ${IMIT_KEYS.join(', ')})`);
  }
  let model: ImitationModel | undefined;
  if (!Object.hasOwn(config, IMIT_MODEL_KEY)) problems.push(`configuration key "${IMIT_MODEL_KEY}" is required: the path of an imitation model file`);
  else {
    const loaded = loadModelFile(IMIT_MODEL_KEY, config[IMIT_MODEL_KEY], loadImitationModel);
    if ('problem' in loaded) problems.push(loaded.problem);
    else model = loaded.model;
  }
  if (Object.hasOwn(config, 'temperature') && (typeof config.temperature !== 'number' || !Number.isFinite(config.temperature) || config.temperature < 0)) {
    problems.push(`configuration key "temperature" must be a finite number >= 0, got ${typeof config.temperature === 'number' ? String(config.temperature) : typeName(config.temperature)}`);
  }
  if (Object.hasOwn(config, 'base')) {
    if (isPlainObject(config.base)) problems.push(...parameterProblems(config.base).map((p) => `base: ${p}`));
    else problems.push(`configuration key "base" must be an object of Heuristic 2 parameters, got ${typeName(config.base)}`);
  }
  if (problems.length > 0 || model === undefined) return { problems };
  try {
    return { bot: makeImitationBot({ model, ...(config.temperature !== undefined ? { temperature: config.temperature as number } : {}), ...(config.base !== undefined ? { base: config.base as Partial<Heuristic2Params> } : {}) }) };
  } catch (e) {
    return { problems: [e instanceof Error ? e.message : String(e)] };
  }
}

/** The problems of `overrides` for a bot of kind `base` as messages that name the offending keys (empty = valid). */
export function validateOverrides(base: string, overrides: Record<string, unknown>): string[] {
  if (base === 'heuristic2') return parameterProblems(overrides);
  if (base === 'imit') {
    const built = buildImitationBot(overrides);
    return 'problems' in built ? built.problems : [];
  }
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
  const built = kind === 'imit' ? buildImitationBot(overrides) : buildSearchBot(kind, overrides);
  if ('problems' in built) throw new Error(`invalid variant overrides: ${built.problems.join('; ')}`);
  return built.bot;
}

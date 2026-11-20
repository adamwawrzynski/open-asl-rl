import { DEFAULT_PARAMS2, makeHeuristic2Bot, type BotRuntime, type Heuristic2Params } from '@asl/bots';

/**
 * Self-describing Heuristic 2 variants: the bot spec `heuristic2+<base64url(JSON overrides)>` names Heuristic 2 built
 * with those parameter overrides. A variant needs no registry entry, so every worker thread resolves it for itself
 * from the string alone. The encoding sorts the keys, so equal overrides give one spec.
 */

export type VariantOverrides = Record<string, number | boolean>;

/** The only base a variant can be made from. */
const BASE = 'heuristic2';
const SEPARATOR = '+';
const PREFIX = BASE + SEPARATOR;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** True when `spec` is a variant spec (right or wrong): such a spec must never fall back to a registry lookup. */
export function isVariantSpec(spec: string): boolean {
  return spec.startsWith(PREFIX);
}

/**
 * The problems of `overrides` as messages that name the offending keys (empty = valid): unknown keys, values of another
 * `typeof` than the parameter's default, and non-finite numbers. `mergeParams2` would drop all of these silently.
 */
export function validateOverrides(base: string, overrides: Record<string, unknown>): string[] {
  if (base !== BASE) return [`unknown variant base "${base}" (only "${BASE}" has variants)`];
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

/** `heuristic2+<base64url(JSON of the overrides, keys sorted)>`. Throws on invalid overrides, naming the keys. */
export function encodeVariant(base: 'heuristic2', overrides: VariantOverrides): string {
  const problems = validateOverrides(base, overrides);
  if (problems.length > 0) throw new Error(`invalid variant overrides: ${problems.join('; ')}`);
  const sorted: VariantOverrides = {};
  for (const key of Object.keys(overrides).sort()) sorted[key] = overrides[key]!;
  return PREFIX + Buffer.from(JSON.stringify(sorted), 'utf8').toString('base64url');
}

/** The overrides inside a variant spec, or the reason it is malformed (not validated against the parameters). */
function parse(spec: string): { overrides: Record<string, unknown> } | { error: string } {
  if (!isVariantSpec(spec)) return { error: `"${spec}" is not a variant spec` };
  const payload = spec.slice(PREFIX.length);
  if (payload.length === 0 || !BASE64URL.test(payload)) return { error: 'the overrides are not base64url' };
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { error: 'the overrides are not JSON' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'the overrides are not a JSON object' };
  return { overrides: value as Record<string, unknown> };
}

/** The base and overrides of a variant spec, or null when `spec` is not a well-formed variant spec. Does not validate the keys. */
export function decodeVariant(spec: string): { base: string; overrides: VariantOverrides } | null {
  const parsed = parse(spec);
  return 'overrides' in parsed ? { base: BASE, overrides: parsed.overrides as VariantOverrides } : null;
}

/**
 * The Heuristic 2 bot of a variant spec. Throws on a malformed spec and on invalid overrides, with a message that names
 * the offending keys: a variant never turns into another bot.
 */
export function resolveVariant(spec: string): BotRuntime {
  const parsed = parse(spec);
  if ('error' in parsed) throw new Error(`malformed variant spec: ${parsed.error}`);
  const problems = validateOverrides(BASE, parsed.overrides);
  if (problems.length > 0) throw new Error(`invalid variant overrides: ${problems.join('; ')}`);
  return makeHeuristic2Bot(parsed.overrides as Partial<Heuristic2Params>);
}

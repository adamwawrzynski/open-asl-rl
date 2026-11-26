import { DEFAULT_PARAMS2, makeHeuristic2Bot, type Heuristic2Params } from '@asl/bots';
import { validateOverrides, type VariantOverrides } from '../variant';

/**
 * The search space of the tuner: the genes (parameters searched, in the unit cube) and the fixed parameters (everything
 * else). A point of the cube `[0, 1]^n`, one coordinate per gene in the order of `genes`, decodes into an override
 * vector for Heuristic 2.
 */
export interface Gene {
  /** A numeric parameter of the default vector (41 fields before FIX-007, 47 with the six play-fix flags, which are never genes). */
  name: string;
  lo: number;
  hi: number;
  /** `log` spaces the coordinate geometrically between the bounds (both must be positive). */
  scale: 'linear' | 'log';
  /** The decoded value is rounded to a whole number (after the scale mapping, before the clamp to the bounds). */
  integer?: boolean;
}

export interface SearchSpace {
  genes: Gene[];
  /**
   * Parameters held at a value in every decoded vector (the Stage A file lists every non-gene field of its 41 at its
   * default). A key a space does not list is not part of the overrides and comes from the base vector at merge time, so a
   * space file written for 41 fields still loads under the 47-field engine, the six play-fix flags (FIX-007) at 0.
   */
  fixed: Record<string, number | boolean>;
}

const DEFAULTS = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function noExtraKeys(what: string, o: Record<string, unknown>, allowed: string[]): void {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new Error(`${what}: unknown field ${extra.map((k) => `"${k}"`).join(', ')}`);
}

/**
 * Builds a search space from its JSON (the parsed value or the text) and rejects every inconsistency, naming the key: a
 * gene or fixed name that is not in the default vector, a gene listed twice or also fixed, bounds that are not finite
 * with `lo < hi`, a log scale with a non-positive bound, a boolean parameter as a gene, and fixed values that
 * `validateOverrides` refuses.
 */
export function loadSpace(json: unknown): SearchSpace {
  const raw = typeof json === 'string' ? (JSON.parse(json) as unknown) : json;
  if (!isRecord(raw)) throw new Error('search space must be a JSON object');
  noExtraKeys('search space', raw, ['genes', 'fixed']);
  if (!Array.isArray(raw.genes) || raw.genes.length === 0) throw new Error('search space needs at least one gene');
  if (!isRecord(raw.fixed)) throw new Error('search space needs a "fixed" object (possibly empty)');

  const genes: Gene[] = [];
  const names = new Set<string>();
  for (const g of raw.genes as unknown[]) {
    if (!isRecord(g)) throw new Error('every gene must be an object');
    const { name, lo, hi, scale, integer } = g;
    if (typeof name !== 'string') throw new Error('every gene needs a string "name"');
    noExtraKeys(`gene "${name}"`, g, ['name', 'lo', 'hi', 'scale', 'integer']);
    if (!Object.hasOwn(DEFAULTS, name)) throw new Error(`unknown gene "${name}": not a parameter of the default vector`);
    if (typeof DEFAULTS[name] !== 'number') throw new Error(`gene "${name}" is not numeric and cannot be searched`);
    if (names.has(name)) throw new Error(`gene "${name}" is listed twice`);
    names.add(name);
    if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(lo) || !Number.isFinite(hi) || !(lo < hi)) {
      throw new Error(`gene "${name}" needs finite bounds with lo < hi, got [${String(lo)}, ${String(hi)}]`);
    }
    if (scale !== 'linear' && scale !== 'log') throw new Error(`gene "${name}" has scale ${JSON.stringify(scale)}, expected "linear" or "log"`);
    if (scale === 'log' && lo <= 0) throw new Error(`gene "${name}" has a log scale and needs positive bounds, got lo ${lo}`);
    if (integer !== undefined && typeof integer !== 'boolean') throw new Error(`gene "${name}": integer must be a boolean`);
    genes.push({ name, lo, hi, scale, ...(integer === true ? { integer: true } : {}) });
  }

  const fixed = raw.fixed as Record<string, number | boolean>;
  for (const key of Object.keys(fixed)) if (names.has(key)) throw new Error(`"${key}" is a gene and cannot be fixed as well`);
  const problems = validateOverrides('heuristic2', fixed);
  if (problems.length > 0) throw new Error(`invalid fixed parameters: ${problems.join('; ')}`);
  return { genes, fixed: { ...fixed } };
}

/** Significant digits kept by `decode` for a continuous gene. */
const SIGNIFICANT_DIGITS = 12;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function checkPoint(space: SearchSpace, x: readonly number[]): void {
  if (x.length !== space.genes.length) throw new Error(`a point needs ${space.genes.length} coordinates, got ${x.length}`);
  for (const v of x) if (!Number.isFinite(v)) throw new Error(`every coordinate must be finite, got ${String(v)}`);
}

/**
 * A point of the unit cube as an override vector: genes (log or linear between the bounds, rounded when `integer`, always
 * within the bounds, to 12 significant digits) merged with the fixed parameters. Coordinates outside [0, 1] are clamped first, so 0 and 1 hit the
 * bounds exactly. The vector is validated (ARN-001) before it is returned.
 */
export function decode(space: SearchSpace, x: readonly number[]): Record<string, number | boolean> {
  checkPoint(space, x);
  const out: Record<string, number | boolean> = { ...space.fixed };
  space.genes.forEach((g, i) => {
    const u = clamp(x[i]!, 0, 1);
    let v: number;
    if (u === 0) v = g.lo;
    else if (u === 1) v = g.hi;
    else v = g.scale === 'log' ? Math.exp(Math.log(g.lo) + u * (Math.log(g.hi) - Math.log(g.lo))) : g.lo + u * (g.hi - g.lo);
    // 12 significant digits: floating-point noise of the mapping (encode then decode) must not make the default vector
    // hash differently from the plain bot, and the vectors in the history stay readable.
    v = g.integer ? Math.round(v) : Number(v.toPrecision(SIGNIFICANT_DIGITS));
    out[g.name] = clamp(v, g.lo, g.hi);
  });
  const problems = validateOverrides('heuristic2', out);
  if (problems.length > 0) throw new Error(`decoded vector is invalid: ${problems.join('; ')}`);
  return out;
}

/**
 * The point of the unit cube of an override vector (the inverse of `decode` on the genes). A gene missing from
 * `overrides` takes its default, a value outside the bounds is clamped into the cube; `encode(space, {})` is where the
 * search starts. An integer gene encodes to the middle of its rounding interval's value, so `decode` returns it exactly.
 */
export function encode(space: SearchSpace, overrides: Record<string, number | boolean>): number[] {
  return space.genes.map((g) => {
    const raw = Object.hasOwn(overrides, g.name) ? overrides[g.name] : DEFAULTS[g.name];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error(`gene "${g.name}" needs a finite number, got ${String(raw)}`);
    const v = clamp(raw, g.lo, g.hi);
    const u = g.scale === 'log' ? (Math.log(v) - Math.log(g.lo)) / (Math.log(g.hi) - Math.log(g.lo)) : (v - g.lo) / (g.hi - g.lo);
    return clamp(u, 0, 1);
  });
}

/**
 * The bot's own parameter hash of the merged vector, 41 fields before FIX-007 and 47 since (`describe().paramsHash` of `makeHeuristic2Bot`), so it is
 * the hash the records and the task keys carry and the dedupe key of the evaluator. Overrides equal to the defaults, and
 * key order, do not matter. Invalid overrides throw (the bot would drop them silently and hash as the default).
 */
export function vectorHash(overrides: VariantOverrides): string {
  const problems = validateOverrides('heuristic2', overrides);
  if (problems.length > 0) throw new Error(`invalid overrides: ${problems.join('; ')}`);
  return makeHeuristic2Bot(overrides as Partial<Heuristic2Params>).describe().paramsHash;
}

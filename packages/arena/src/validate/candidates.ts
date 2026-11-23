import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { specOf } from '../tune/evaluate';
import type { HistoryEntry } from '../tune/run';
import { vectorHash, type SearchSpace } from '../tune/space';
import type { VariantOverrides } from '../variant';

/**
 * The candidates of a validation: the best vector of a campaign (`best.json`) or the top k of its history
 * (`history.jsonl`). A candidate is a decoded override vector, identified by the parameter hash of its merged vector.
 */

export interface Candidate {
  /** 1 = the best ranked. */
  rank: number;
  /** `paramsHash` of the merged vector. */
  hash: string;
  /** The bot spec that plays it: Heuristic 2 with the non-default part of the vector. */
  spec: string;
  overrides: VariantOverrides;
  source: { generation: number | null; index: number | null; objective: number | null; probe?: string };
}

const DEFAULTS = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;

/** Order of the ranking: the highest objective first; on a tie the earlier generation, then the lower index (as `best.json` breaks ties). */
function byRank(a: HistoryEntry, b: HistoryEntry): number {
  return b.objective - a.objective || a.generation - b.generation || a.index - b.index;
}

/**
 * The top `k` candidates of a history: ranked by objective (ties: earlier generation, then lower index), without
 * flagged candidates (objective -1), without any entry whose vector is the default vector (a probe of generation 0), and
 * with one entry per parameter hash (the best ranked). Fewer than `k` come back when fewer exist. An entry whose stored
 * hash is not the hash of its vector is refused.
 */
export function selectTop(history: readonly HistoryEntry[], k: number): Candidate[] {
  if (!Number.isInteger(k) || k < 1) throw new Error(`top must be a positive integer, got ${k}`);
  const defaultHash = vectorHash({});
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const e of [...history].sort(byRank)) {
    if (e.flagged || !Number.isFinite(e.objective)) continue;
    const hash = vectorHash(e.params);
    if (hash !== e.hash) throw new Error(`generation ${e.generation} index ${e.index}: the stored hash ${String(e.hash).slice(0, 12)} is not the hash of its vector (${hash.slice(0, 12)}): the history is damaged`);
    if (hash === defaultHash || seen.has(hash)) continue;
    seen.add(hash);
    out.push({
      rank: out.length + 1,
      hash,
      spec: specOf(e.params),
      overrides: { ...e.params },
      source: { generation: e.generation, index: e.index, objective: e.objective, ...(e.probe !== undefined ? { probe: e.probe } : {}) },
    });
    if (out.length === k) break;
  }
  return out;
}

export interface LoadedCandidates {
  candidates: Candidate[];
  /** The file the candidates came from. */
  file: string;
  /** The `run.json` of the campaign: beside the file. */
  runJson: string;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (e) {
    throw new Error(`cannot read ${path}: ${(e as Error).message}`);
  }
}

function readHistory(path: string): HistoryEntry[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`cannot read ${path}: ${(e as Error).message}`);
  }
  return text
    .split('\n')
    .filter((l) => l !== '')
    .map((l, i) => {
      try {
        return JSON.parse(l) as HistoryEntry;
      } catch {
        throw new Error(`${path} line ${i + 1} is not JSON`);
      }
    });
}

/**
 * Loads the candidates from a campaign: `best.json` (one candidate), `history.jsonl` (the top `top`) or a campaign
 * directory (its `history.jsonl`, else its `best.json`).
 */
export function loadCandidates(path: string, top: number): LoadedCandidates {
  if (!existsSync(path)) throw new Error(`cannot read ${path}: it does not exist`);
  let file = path;
  if (statSync(path).isDirectory()) {
    file = existsSync(join(path, 'history.jsonl')) ? join(path, 'history.jsonl') : join(path, 'best.json');
    if (!existsSync(file)) throw new Error(`${path} holds neither history.jsonl nor best.json`);
  }
  const name = basename(file);
  const runJson = join(dirname(file), 'run.json');
  if (name === 'best.json') {
    const b = readJson(file) as { generation?: number; index?: number; objective?: number; hash?: string; overrides?: VariantOverrides; probe?: string };
    if (typeof b !== 'object' || b === null || typeof b.overrides !== 'object' || b.overrides === null) throw new Error(`${file} is not a best.json (no "overrides")`);
    if (vectorHash(b.overrides) === vectorHash({})) throw new Error(`${file} is the default vector: nothing to validate`);
    const entry: HistoryEntry = {
      generation: b.generation ?? 0,
      index: b.index ?? 0,
      ...(b.probe !== undefined ? { probe: b.probe as 'default' | 'all-in' } : {}),
      x: [],
      params: b.overrides,
      hash: b.hash ?? vectorHash(b.overrides),
      objective: b.objective ?? 0,
      perOpponent: {},
      perScenario: {},
      failed: 0,
      diagnostics: { outcomeThrows: 0, dispatchErrors: 0 },
      flagged: false,
    };
    return { candidates: selectTop([entry], 1), file, runJson };
  }
  if (name.endsWith('.jsonl')) {
    const candidates = selectTop(readHistory(file), top);
    if (candidates.length === 0) throw new Error(`${file} holds no candidate to validate (no unflagged vector other than the default)`);
    return { candidates, file, runJson };
  }
  throw new Error(`${file} is neither a best.json nor a history.jsonl`);
}

/**
 * Refuses a candidate that the search space could not have produced: a fixed parameter that differs from the space, a gene
 * outside its bounds (or a non-whole integer gene), or any other parameter that differs from the default. Names the parameter.
 */
export function checkAgainstSpace(c: Candidate, space: SearchSpace): void {
  const merged: Record<string, number | boolean> = { ...DEFAULTS, ...c.overrides };
  const genes = new Map(space.genes.map((g) => [g.name, g]));
  for (const key of Object.keys(merged)) {
    const g = genes.get(key);
    const v = merged[key]!;
    if (g !== undefined) {
      if (typeof v !== 'number' || v < g.lo || v > g.hi) throw new Error(`candidate ${c.hash.slice(0, 12)}: gene ${key} = ${String(v)} is outside the search space [${g.lo}, ${g.hi}]`);
      if (g.integer === true && !Number.isInteger(v)) throw new Error(`candidate ${c.hash.slice(0, 12)}: gene ${key} = ${v} is not a whole number`);
    } else if (Object.hasOwn(space.fixed, key)) {
      if (v !== space.fixed[key]) throw new Error(`candidate ${c.hash.slice(0, 12)}: fixed parameter ${key} = ${String(v)} differs from the search space (${String(space.fixed[key])})`);
    } else if (v !== DEFAULTS[key]) {
      throw new Error(`candidate ${c.hash.slice(0, 12)}: parameter ${key} = ${String(v)} is neither a gene nor fixed in the search space and differs from the default`);
    }
  }
}

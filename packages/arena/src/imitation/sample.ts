import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

/**
 * The interchange of the imitation extractor (R5, IMD-003) as the dataset writer reads it. The extractor lives in the fork
 * (`vendor/open-asl/packages/bots/eval/decision-extract.ts`) and is NOT exported by the `@asl/bots` barrel, so the types below
 * are declared here from the fork's `DecisionRow`, `ScenarioCounts` and `DecisionOutput` at the pin (the interchange is JSON, so
 * nothing is imported from `eval/`). If the fork's row changes, this file and the dataset `schema` change with it.
 */

/** One sample: the decision of the teacher seat, as one line of a samples JSONL file (`DecisionRow` of the fork). */
export interface ImitationSample {
  /** `contextFeatures` of the teacher's view, in `CONTEXT_FEATURE_NAMES` order. */
  context: number[];
  /** One entry per legal action, in the order of the legal list: a type index and the `CANDIDATE_FEATURE_NAMES` vector. */
  candidates: { typeIndex: number; numeric: number[] }[];
  /** Index into `candidates` of the recorded action. */
  chosen: number;
  meta: {
    scenario: string;
    seed: string;
    /** The seed without a mirror suffix: with `scenario` the cluster of the split. */
    baseSeed: string;
    mirror: boolean;
    turn: number;
    decisionIndex: number;
    side: string;
    actionType: string;
  };
}

/** The numbers of a set of records (`ScenarioCounts` of the fork). */
export interface SummaryCounts {
  games: number;
  used: number;
  samples: number;
  forced: number;
  excluded: Record<string, number>;
}

/** The summary JSON of one extraction (the totals and teacher part of the fork's `DecisionOutput`, without the samples). */
export interface ExtractSummary {
  counts: { total: SummaryCounts; perScenario: Record<string, SummaryCounts> };
  /** Every (id, paramsHash) pair seen on seats with the teacher id, with the number of records. */
  teacherSeen: { id: string; paramsHash: string | null; games: number }[];
  /** Where the records came from (free-form: files, hashes). */
  source: unknown;
}

/** A bad input of the dataset tools (a sample, a summary, a dataset directory). */
export class DatasetError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumbers = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number');

/** Checks the shape of a parsed sample (types only; the ranges are the writer's), `at` names where it came from. */
export function checkSampleShape(raw: unknown, at: string): ImitationSample {
  if (!isObject(raw)) throw new DatasetError(`${at}: not an object`);
  if (!isNumbers(raw['context'])) throw new DatasetError(`${at}: context is not an array of numbers`);
  const cands = raw['candidates'];
  if (!Array.isArray(cands)) throw new DatasetError(`${at}: candidates is not an array`);
  cands.forEach((c, i) => {
    if (!isObject(c) || typeof c['typeIndex'] !== 'number' || !isNumbers(c['numeric'])) throw new DatasetError(`${at}: candidates[${i}] is not { typeIndex: number, numeric: number[] }`);
  });
  if (typeof raw['chosen'] !== 'number') throw new DatasetError(`${at}: chosen is not a number`);
  const m = raw['meta'];
  if (!isObject(m)) throw new DatasetError(`${at}: meta is not an object`);
  for (const k of ['scenario', 'seed', 'baseSeed', 'side', 'actionType'] as const) if (typeof m[k] !== 'string') throw new DatasetError(`${at}: meta.${k} is not a string`);
  for (const k of ['turn', 'decisionIndex'] as const) if (typeof m[k] !== 'number') throw new DatasetError(`${at}: meta.${k} is not a number`);
  if (typeof m['mirror'] !== 'boolean') throw new DatasetError(`${at}: meta.mirror is not a boolean`);
  return raw as unknown as ImitationSample;
}

/** Reads a samples JSONL file (one sample per line, blank lines skipped) one line at a time; a bad line is refused naming its number. */
export async function* readSampleJsonl(path: string): AsyncGenerator<ImitationSample> {
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of lines) {
      n++;
      if (line.trim() === '') continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch (e) {
        throw new DatasetError(`${path}: line ${n} is not valid JSON (${(e as Error).message})`);
      }
      yield checkSampleShape(raw, `${path}: line ${n}`);
    }
  } finally {
    lines.close();
  }
}

/** Reads and checks the summary JSON of one extraction. */
export function readExtractSummary(path: string): ExtractSummary {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new DatasetError(`${path}: cannot read the extraction summary (${(e as Error).message})`);
  }
  if (!isObject(raw) || !isObject(raw['counts']) || !isObject(raw['counts']['total']) || !isObject(raw['counts']['perScenario'])) throw new DatasetError(`${path}: summary has no counts.total and counts.perScenario`);
  const t = raw['counts']['total'];
  for (const k of ['games', 'used', 'samples', 'forced'] as const) if (typeof t[k] !== 'number') throw new DatasetError(`${path}: counts.total.${k} is not a number`);
  if (!isObject(t['excluded'])) throw new DatasetError(`${path}: counts.total.excluded is not an object`);
  const seen = raw['teacherSeen'];
  if (!Array.isArray(seen) || !seen.every((p) => isObject(p) && typeof p['id'] === 'string' && (p['paramsHash'] === null || typeof p['paramsHash'] === 'string') && typeof p['games'] === 'number')) throw new DatasetError(`${path}: teacherSeen is not a list of { id, paramsHash, games }`);
  return raw as unknown as ExtractSummary;
}

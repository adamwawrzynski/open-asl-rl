import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { CANDIDATE_FEATURE_NAMES, CONTEXT_FEATURE_NAMES, FEATURE_LISTS } from '@asl/bots';
import { GATE_SCENARIOS as SEARCH_SCENARIOS } from '../src/search/gate';
import { fnv1a32 } from '../src/value/split';
import type { ExtractSummary, ImitationSample } from '../src/imitation/sample';
import { datasetChecksums, readDataset, writeDataset } from '../src/imitation/dataset';
import type { WriteOptions } from '../src/imitation/dataset';

/** The index of the `sideIsScenarioAttacker` flag in the context vector. */
export const SIDE_FLAG = CONTEXT_FEATURE_NAMES.indexOf('sideIsScenarioAttacker');

/** mulberry32: a tiny seeded generator, so the synthetic data are the same on every machine. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SampleSpec {
  scenario: string;
  baseSeed: string;
  mirror?: boolean;
  turn?: number;
  decisionIndex?: number;
  /** True when the acting side is the scenario attacker. */
  attacker?: boolean;
  /** Candidate count. */
  n?: number;
  rnd?: () => number;
  /** The feature schema of the vectors (default 1): the schema 2 vectors are the schema 1 values followed by extra values, as the real schema 2 features are. */
  featureSchema?: 1 | 2;
}

/** One synthetic sample. Values are doubles that are NOT exactly float32 (so the writer's rounding is visible). */
export function makeSample(spec: SampleSpec): ImitationSample {
  const rnd = spec.rnd ?? mulberry32(1);
  const n = spec.n ?? 3;
  const attacker = spec.attacker ?? true;
  const context = Array.from({ length: CONTEXT_FEATURE_NAMES.length }, () => rnd() * 10 - 3);
  context[SIDE_FLAG] = attacker ? 1 : 0;
  context[0] = 0.1;
  const candidates = Array.from({ length: n }, () => ({
    typeIndex: Math.floor(rnd() * 65),
    numeric: Array.from({ length: CANDIDATE_FEATURE_NAMES.length }, () => rnd() / 3 - 0.1),
  }));
  const mirror = spec.mirror ?? false;
  if (spec.featureSchema === 2) {
    // the extra entries come from their own generator, so the decisions (the draws above) are those of the schema 1 sample
    const extra = mulberry32(fnv1a32(`${spec.scenario}|${spec.baseSeed}|${spec.decisionIndex ?? 0}`));
    const lists = FEATURE_LISTS[2];
    while (context.length < lists.contextNames.length) context.push(Math.floor(extra() * 100) / 4);
    for (const c of candidates) while (c.numeric.length < lists.candidateNames.length) c.numeric.push(extra() * 2 - 1);
  }
  return {
    context,
    candidates,
    chosen: Math.floor(rnd() * n),
    meta: {
      scenario: spec.scenario,
      seed: mirror ? `${spec.baseSeed}!mirror` : spec.baseSeed,
      baseSeed: spec.baseSeed,
      mirror,
      turn: spec.turn ?? 1,
      decisionIndex: spec.decisionIndex ?? 0,
      side: attacker ? 'ge' : 'am',
      actionType: 'move.step',
    },
  };
}

export const FIXTURE_ENGINE_COMMIT = 'affd2f8ab0e57b162e8fff6639638c0ff0dea8c2';

/** The cluster of a (scenario, baseSeed) as the dataset's split rule gives it. */
const residue = (scenario: string, baseSeed: string): number => fnv1a32(`${scenario}|${baseSeed}`) % 10;

/**
 * The synthetic input of the committed fixture dataset (task 3.5): 60 samples over 3 scenarios in 12 clusters (4 per scenario: one test, one validation and
 * two train), each cluster played plain and mirrored, 2 or 3 decisions per game, candidate counts from a fixed list that contains 2 and 40.
 */
export function fixtureSamples(): ImitationSample[] {
  const rnd = mulberry32(20260719);
  const scenarios = [SEARCH_SCENARIOS[0]!, SEARCH_SCENARIOS[5]!, SEARCH_SCENARIOS[13]!];
  const counts = [2, 3, 5, 40, 8, 2, 13, 20, 4, 40, 7, 11];
  let c = 0;
  let game = 0;
  const out: ImitationSample[] = [];
  for (const scenario of scenarios) {
    const seeds: string[] = [];
    const want = [0, 1, -1, -1]; // test, validation, then two train (any other residue)
    for (let k = 0; want.some((_, i) => seeds[i] === undefined); k++) {
      const seed = `r5trn-${k}`;
      const r = residue(scenario, seed);
      const slot = want.findIndex((w, i) => seeds[i] === undefined && (w === -1 ? r > 1 : r === w));
      if (slot >= 0) seeds[slot] = seed;
    }
    for (const baseSeed of seeds) {
      for (const mirror of [false, true]) {
        const decisions = game++ % 2 === 0 ? 3 : 2;
        for (let d = 0; d < decisions; d++) {
          out.push(makeSample({ scenario, baseSeed, mirror, turn: 1 + d * 2, decisionIndex: 5 * d + 1, attacker: (d + (mirror ? 1 : 0)) % 2 === 0, n: counts[c++ % counts.length]!, rnd }));
        }
      }
    }
  }
  return out;
}

export const FIXTURE_SUMMARY: ExtractSummary = {
  counts: {
    total: { games: 26, used: 24, samples: 60, forced: 31, excluded: { 'no winner': 2 } },
    perScenario: {},
  },
  teacherSeen: [{ id: 'mcts2', paramsHash: 'fixture-params-hash', games: 24 }],
  source: { note: 'synthetic fixture, no records' },
};

export const FIXTURE_OPTIONS: WriteOptions = {
  shardSamples: 25,
  teacher: { id: 'mcts2', paramsHash: 'fixture-params-hash' },
  seedPrefixes: ['r5trn'],
  engineCommit: FIXTURE_ENGINE_COMMIT,
  summaries: [FIXTURE_SUMMARY],
};

export const FIXTURE_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'imitation-fixture');

/**
 * Writes the fixture dataset (and `expected.json`, computed by the TypeScript reader) into `dir`. The committed directory is made by
 * `npx tsx test/imitationData.ts` from `packages/arena` (no argument) and the test regenerates it into a temp dir to check it byte for byte.
 */
export async function writeFixture(dir: string): Promise<void> {
  await writeDataset(fixtureSamples(), dir, FIXTURE_OPTIONS);
  writeFileSync(join(dir, 'expected.json'), JSON.stringify(datasetChecksums(readDataset(dir)), null, 2) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFixture(process.argv[2] ?? FIXTURE_DIR);
}

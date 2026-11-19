import type { BotSpec, GameRecord, LosMode, ProgressItem } from '../src/record';
import type { RunRef } from '../src/provenance';

export const FAKE_RUN: RunRef = {
  id: 'run-fake',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

export function fakeBot(id: string, name = id): BotSpec {
  return { id, version: '1', name, params: {}, paramsHash: `hash-${id}` };
}

export interface FakeRecordOptions {
  scenarioId: string;
  /** Bot id per side id; exactly two sides. */
  bots: Record<string, string>;
  /** Winning side id; null for a draw. Ignored when `result` is `null`. */
  winner?: string | null;
  /** When true the record is a capped game without a result. */
  capped?: boolean;
  /** Explicit `result: null` without being capped. */
  noResult?: boolean;
  los?: LosMode;
  rulesVersion?: string;
  seed?: string;
  mirror?: boolean;
  /** Fraction of achieved goals per side (5 goals each); defaults to 0. */
  progress?: Record<string, number>;
  /** Display names per bot id; defaults to the id. */
  names?: Record<string, string>;
  /** Overrides of the bot spec (version, params, paramsHash, ...) per side id. */
  specs?: Record<string, Partial<BotSpec>>;
}

const GOALS = 5;

function fakeProgress(achievedFraction: number): ProgressItem[] {
  const achieved = Math.round(achievedFraction * GOALS);
  return Array.from({ length: GOALS }, (_, i) => ({ id: `g${i}`, achieved: i < achieved, metrics: [] }));
}

let counter = 0;

/** A minimal valid `GameRecord`: no actions, no engine involved. Statistics code only reads the fields set here. */
export function fakeRecord(o: FakeRecordOptions): GameRecord {
  const sides = Object.keys(o.bots);
  const capped = o.capped ?? false;
  const hasResult = !capped && !(o.noResult ?? false);
  const bots: Record<string, BotSpec> = {};
  const progress: Record<string, ProgressItem[]> = {};
  for (const side of sides) {
    const id = o.bots[side] as string;
    bots[side] = { ...fakeBot(id, o.names?.[id] ?? id), ...o.specs?.[side] };
    progress[side] = fakeProgress(o.progress?.[side] ?? 0);
  }
  counter += 1;
  const seed = o.seed ?? `fake-${counter}`;
  return {
    v: 1,
    key: `${o.scenarioId}|${seed}|${o.mirror ?? false}|${sides.map((s) => `${s}=${o.bots[s]}`).join(',')}|${counter}`,
    run: FAKE_RUN,
    rulesVersion: o.rulesVersion ?? 'rules-1',
    los: o.los ?? 'grid',
    scenarioId: o.scenarioId,
    balance: [],
    seed,
    mirror: o.mirror ?? false,
    bots,
    actions: [],
    checkpoints: [],
    result: hasResult ? { winner: o.winner ?? null, reason: 'fake' } : null,
    capped,
    steps: 0,
    ms: 0,
    progress,
  };
}

/** `n` games of `botOnA` (on side `a`) against `botOnB` (on side `b`) in one scenario; `winner(i)` picks each result. */
export function fakeSeries(
  scenarioId: string,
  botOnA: string,
  botOnB: string,
  n: number,
  winner: (i: number) => 'a' | 'b' | null,
  extra: Partial<FakeRecordOptions> = {},
): GameRecord[] {
  return Array.from({ length: n }, (_, i) =>
    fakeRecord({ scenarioId, bots: { a: botOnA, b: botOnB }, winner: winner(i), ...extra }),
  );
}

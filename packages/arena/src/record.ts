import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { crc32, gzipSync, inflateRawSync } from 'node:zlib';
import { applyBalance, newGame, scenarioById } from '@asl/content';
import {
  MIRROR,
  applyPatch,
  deepEqual,
  diffStates,
  hashValue,
  type Action,
  type GameResult,
  type GameState,
  type LoggedEvent,
  type SideId,
  type ViewPatch,
} from '@asl/engine';
import { produce } from 'immer';
import type { RunRef } from './provenance';

export type LosMode = 'grid' | 'pixel';
/** How much of a game a record keeps: its actions only, plus per-action state patches, or plus the event log. */
export type RecordMode = 'actions' | 'trajectory' | 'events';

export interface BotSpec {
  id: string;
  version: string;
  name: string;
  params: Record<string, unknown>;
  paramsHash: string;
  endpoint?: string;
  model?: { mlflowRunId?: string; artifact?: string; sha256?: string };
}

export interface ProgressItem {
  id: string;
  achieved: boolean;
  metrics: { id: string; current: number; required: number | null }[];
}

/** The change one action made to the state; `seq` is the state's `seq` afterwards (one action may emit many events). */
export interface TrajectoryStep {
  seq: number;
  patch: ViewPatch;
}

export interface Trajectory {
  initial: GameState;
  steps: TrajectoryStep[];
}

export interface GameRecord {
  v: 1;
  key: string;
  run: RunRef;
  rulesVersion: string;
  los: LosMode;
  scenarioId: string;
  balance: string[];
  seed: string;
  mirror: boolean;
  bots: Record<SideId, BotSpec>;
  actions: Action[];
  /**
   * `hash` is `hashValue(state)` of the engine state whose `seq` is given, addressed after an action (or the initial
   * seq). Writers must always add a final checkpoint at the last action: it is what pins the end state of a capped
   * game that has no result and no trajectory.
   */
  checkpoints: { seq: number; hash: string }[];
  trajectory?: Trajectory;
  events?: LoggedEvent[];
  result: GameResult | null;
  capped: boolean;
  steps: number;
  ms: number;
  progress: Record<SideId, ProgressItem[]>;
}

/** The seed the engine plays with: the antithetic (mirrored) game uses the seed plus the `MIRROR` suffix. */
export function gameSeed(r: { seed: string; mirror: boolean }): string {
  return r.mirror ? r.seed + MIRROR : r.seed;
}

/** `states` are the states after each action, in order, without `initial`. */
export function buildTrajectory(initial: GameState, states: GameState[]): Trajectory {
  const steps: TrajectoryStep[] = [];
  let prev = initial;
  for (const next of states) {
    steps.push({ seq: next.seq, patch: diffStates(prev, next) });
    prev = next;
  }
  return { initial, steps };
}

/** The states after each action (the initial state is not included). */
export function rebuildStates(t: Trajectory): GameState[] {
  const out: GameState[] = [];
  let cur = t.initial;
  for (const step of t.steps) {
    cur = produce(cur, (draft) => {
      applyPatch(draft, step.patch);
      draft.seq = step.seq;
    });
    out.push(cur);
  }
  return out;
}

/** Appends records to a `.jsonl.gz` file, each as its own gzip member, so a killed run damages at most the last one. */
export class RecordWriter {
  private fd: number | null;

  constructor(path: string) {
    this.fd = openSync(path, 'a');
  }

  append(rec: GameRecord): void {
    if (this.fd === null) throw new Error('RecordWriter is closed');
    const member = gzipSync(Buffer.from(JSON.stringify(rec) + '\n', 'utf8'));
    let off = 0;
    while (off < member.length) off += writeSync(this.fd, member, off);
  }

  close(): void {
    if (this.fd === null) return;
    closeSync(this.fd);
    this.fd = null;
  }
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b, 0x08]);
const GZIP_HEADER_BYTES = 10;
const GZIP_TRAILER_BYTES = 8;

/**
 * Decodes the gzip member that starts at `pos` (a header written by `RecordWriter`: no optional fields) and returns
 * its text and the offset just after it, or null when the member is damaged or cut short. Never throws.
 */
function decodeMember(buf: Buffer, pos: number): { text: string; end: number } | null {
  if (pos + GZIP_HEADER_BYTES > buf.length || buf[pos + 3] !== 0) return null;
  try {
    // With `info: true` zlib returns the buffer and the engine (whose `bytesWritten` is the input consumed), but the typings say Buffer.
    const r = inflateRawSync(buf.subarray(pos + GZIP_HEADER_BYTES), { info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    const end = pos + GZIP_HEADER_BYTES + r.engine.bytesWritten + GZIP_TRAILER_BYTES;
    if (end > buf.length) return null;
    if (buf.readUInt32LE(end - 8) !== crc32(r.buffer) || buf.readUInt32LE(end - 4) !== r.buffer.length % 2 ** 32) return null;
    return { text: r.buffer.toString('utf8'), end };
  } catch {
    return null;
  }
}

/**
 * Reads every record of a `.jsonl.gz` file, decoding it member by member. A damaged or cut-off member (a killed run,
 * possibly followed by the members a resumed run appended) is skipped: decoding re-syncs at the next gzip header, so
 * every intact record is returned. `truncated` is true when any damage was seen; `damagedMembers` counts the damaged
 * stretches. Never throws on file content.
 */
export function readRecords(path: string): { records: GameRecord[]; truncated: boolean; damagedMembers: number } {
  const buf = readFileSync(path);
  const records: GameRecord[] = [];
  let damagedMembers = 0;
  let pos = 0;
  while (pos < buf.length) {
    let m = buf.subarray(pos, pos + 3).equals(GZIP_MAGIC) ? decodeMember(buf, pos) : null;
    if (!m) {
      damagedMembers++;
      // Re-sync at the next header that decodes; a header-like byte run inside damaged data fails and is skipped.
      let next = buf.indexOf(GZIP_MAGIC, pos + 1);
      while (next !== -1 && !(m = decodeMember(buf, next))) next = buf.indexOf(GZIP_MAGIC, next + 1);
      if (!m) break;
    }
    let intact = true;
    for (const line of m.text.split('\n')) {
      if (line === '') continue;
      try {
        records.push(JSON.parse(line) as GameRecord);
      } catch {
        intact = false;
      }
    }
    if (!intact) damagedMembers++;
    pos = m.end;
  }
  return { records, truncated: damagedMembers > 0, damagedMembers };
}

/** Replays a record on the current rules and checks it against what it stored. Never throws, even on a malformed record. */
export function verifyRecord(rec: GameRecord): { ok: boolean; errors: string[] } {
  try {
    return verifyRecordUnsafe(rec);
  } catch (err) {
    return { ok: false, errors: [`malformed record: ${(err as Error).message}`] };
  }
}

function verifyRecordUnsafe(rec: GameRecord): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (rec.steps !== rec.actions.length) errors.push(`steps is ${rec.steps} but the record holds ${rec.actions.length} actions`);
  const base = scenarioById(rec.scenarioId);
  if (!base) return { ok: false, errors: [`unknown scenario ${rec.scenarioId}`] };

  let game: ReturnType<typeof newGame>;
  try {
    const scenario = rec.balance.length > 0 ? applyBalance(base, rec.balance) : base;
    game = newGame(scenario, gameSeed(rec), { los: rec.los });
  } catch (err) {
    return { ok: false, errors: [`cannot set up the game: ${(err as Error).message}`] };
  }

  if (game.engine.ruleset.versionHash !== rec.rulesVersion) {
    errors.push(`rules changed: recorded ${rec.rulesVersion}, current ${game.engine.ruleset.versionHash}`);
  }

  const bySeq = new Map<number, string>();
  const states: GameState[] = [];
  bySeq.set(game.state.seq, hashValue(game.state));
  let state = game.state;
  let replayed = true;
  for (let i = 0; i < rec.actions.length; i++) {
    try {
      state = game.engine.submit(state, rec.actions[i]!).state;
    } catch (err) {
      errors.push(`action ${i} rejected at seq ${state.seq}: ${(err as Error).message}`);
      replayed = false;
      break;
    }
    states.push(state);
    bySeq.set(state.seq, hashValue(state));
  }
  if (!replayed) return { ok: false, errors };

  for (const cp of rec.checkpoints) {
    const got = bySeq.get(cp.seq);
    if (got === undefined) errors.push(`checkpoint at seq ${cp.seq}: the replay never reached that seq`);
    else if (got !== cp.hash) errors.push(`checkpoint mismatch at seq ${cp.seq}`);
  }

  if (!deepEqual(state.result, rec.result)) {
    errors.push(`result mismatch: recorded ${JSON.stringify(rec.result)}, replayed ${JSON.stringify(state.result)}`);
  }

  if (rec.trajectory) {
    if (!deepEqual(rec.trajectory.initial, game.state)) errors.push('trajectory initial state differs from the replay');
    const rebuilt = rebuildStates(rec.trajectory);
    if (rebuilt.length !== states.length) {
      errors.push(`trajectory has ${rebuilt.length} steps, the replay ${states.length}`);
    } else {
      for (let i = 0; i < states.length; i++) {
        if (!deepEqual(rebuilt[i], states[i])) {
          errors.push(`trajectory mismatch at action ${i} (seq ${states[i]!.seq})`);
          break;
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

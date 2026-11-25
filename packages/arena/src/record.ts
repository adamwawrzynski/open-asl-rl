import { closeSync, existsSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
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
import type { SearchStats } from '@asl/bots';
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

/**
 * The search statistics (SRC-007) of the seats that played a search bot, by side: counters of the whole game, read when it
 * ended. A seat that played any other bot has no entry.
 */
export type SeatSearchStats = Partial<Record<SideId, SearchStats>>;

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
  /**
   * Search statistics of each seat that played `greedy2` or `mcts2` (SEA-002); absent when no seat did, and in every record
   * written before the field existed. Additive, so the record version stays 1: readers that do not know it ignore it.
   */
  searchStats?: SeatSearchStats;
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

  /** Appends the record and returns the number of uncompressed bytes of its line (the JSON text and the newline). */
  append(rec: GameRecord): number {
    return this.appendLine(JSON.stringify(rec) + '\n');
  }

  /** Appends one already serialised line (it must end with a newline) and returns its uncompressed size in bytes. */
  appendLine(line: string): number {
    if (this.fd === null) throw new Error('RecordWriter is closed');
    const raw = Buffer.from(line, 'utf8');
    const member = gzipSync(raw);
    let off = 0;
    while (off < member.length) off += writeSync(this.fd, member, off);
    return raw.length;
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
 * its text, its size in bytes and the offset just after it, or null when the member is damaged or cut short. Never throws.
 */
function decodeMember(buf: Buffer, pos: number): { text: string; bytes: number; end: number } | null {
  if (pos + GZIP_HEADER_BYTES > buf.length || buf[pos + 3] !== 0) return null;
  try {
    // With `info: true` zlib returns the buffer and the engine (whose `bytesWritten` is the input consumed), but the typings say Buffer.
    const r = inflateRawSync(buf.subarray(pos + GZIP_HEADER_BYTES), { info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    const end = pos + GZIP_HEADER_BYTES + r.engine.bytesWritten + GZIP_TRAILER_BYTES;
    if (end > buf.length) return null;
    if (buf.readUInt32LE(end - 8) !== crc32(r.buffer) || buf.readUInt32LE(end - 4) !== r.buffer.length % 2 ** 32) return null;
    return { text: r.buffer.toString('utf8'), bytes: r.buffer.length, end };
  } catch {
    return null;
  }
}

/** What reading a file found: `truncated` is true when any damage was seen; `damagedMembers` counts the damaged stretches. */
export interface ReadStats {
  truncated: boolean;
  damagedMembers: number;
}

/**
 * Decodes a `.jsonl.gz` buffer member by member, yielding each intact member's lines (empty ones left out). A damaged
 * or cut-off member (a killed run, possibly followed by the members a resumed run appended) is skipped: decoding
 * re-syncs at the next gzip header that decodes, so every intact member is yielded. Returns the damage seen.
 */
function* members(buf: Buffer): Generator<{ lines: string[]; bytes: number }, ReadStats> {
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
    yield { lines: m.text.split('\n').filter((l) => l !== ''), bytes: m.bytes };
    pos = m.end;
  }
  return { truncated: damagedMembers > 0, damagedMembers };
}

/**
 * Streams the records of a `.jsonl.gz` file one at a time, in file order: only the compressed file and the member being
 * decoded are in memory, so a file of any number of records can be read with a small heap. Damage is skipped as in
 * `readRecords` (a member whose line is not valid JSON counts as damage too). The generator's return value is the
 * damage seen, which is complete only when the generator ran to its end. Never throws on file content.
 */
export function* iterRecords(path: string): Generator<GameRecord, ReadStats> {
  const it = members(readFileSync(path));
  let extra = 0;
  for (;;) {
    const next = it.next();
    if (next.done) return { truncated: next.value.truncated || extra > 0, damagedMembers: next.value.damagedMembers + extra };
    let intact = true;
    for (const line of next.value.lines) {
      let rec: GameRecord;
      try {
        rec = JSON.parse(line) as GameRecord;
      } catch {
        intact = false;
        continue;
      }
      yield rec;
    }
    if (!intact) extra++;
  }
}

/**
 * Calls `fn` for each record of the file in turn (see `iterRecords`); `fn` returning `false` stops the read early, and
 * the returned damage is then only what was seen so far.
 */
export function forEachRecord(path: string, fn: (rec: GameRecord) => void | boolean): ReadStats {
  const it = iterRecords(path);
  for (;;) {
    const next = it.next();
    if (next.done) return next.value;
    if (fn(next.value) === false) {
      it.return({ truncated: false, damagedMembers: 0 });
      return { truncated: false, damagedMembers: 0 };
    }
  }
}

/**
 * Reads every record of a `.jsonl.gz` file into memory, decoding it member by member (see `iterRecords` for the damage
 * rules). `truncated` is true when any damage was seen; `damagedMembers` counts the damaged stretches. Holds all the
 * records at once: use `iterRecords`, `forEachRecord` or `readSummaries` for runs of more than a few hundred records.
 */
export function readRecords(path: string): { records: GameRecord[]; truncated: boolean; damagedMembers: number } {
  const records: GameRecord[] = [];
  const stats = forEachRecord(path, (r) => void records.push(r));
  return { records, ...stats };
}

/**
 * What a file holds, found without parsing any record: the number of lines, their size when decompressed (the size a
 * reader must hold as one string), and the damage seen.
 */
export function scanFile(path: string): ReadStats & { records: number; bytes: number } {
  const it = members(readFileSync(path));
  let records = 0;
  let bytes = 0;
  for (;;) {
    const next = it.next();
    if (next.done) return { ...next.value, records, bytes };
    records += next.value.lines.length;
    bytes += next.value.bytes;
  }
}

export const GAMES_FILE = /^games-\d+\.jsonl\.gz$/;

/** Names of the `games-NNNN.jsonl.gz` files of a directory, sorted; none when the directory is missing. */
export function gameFiles(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((f) => GAMES_FILE.test(f)).sort() : [];
}

/**
 * The part of a record that statistics need. The heavy fields (`actions`, `checkpoints`, `trajectory`, `events`) are
 * not part of it, so a run of tens of thousands of games can be summarised in memory: a record with a trajectory is
 * close to a megabyte of heap, its summary a few kilobytes.
 */
export interface RecordSummary {
  key: string;
  run: RunRef;
  rulesVersion: string;
  los: LosMode;
  scenarioId: string;
  balance?: string[];
  bots: Record<SideId, BotSpec>;
  searchStats?: SeatSearchStats;
  result: GameResult | null;
  capped: boolean;
  steps: number;
  /** The record's wall time in ms (its cost, SEA-005); absent on a summary built without it. */
  ms?: number;
  progress: Record<SideId, ProgressItem[]>;
}

/** The fields of `RecordSummary`, in the order of the interface (a test checks that a summary has no others). */
export const SUMMARY_FIELDS = ['key', 'run', 'rulesVersion', 'los', 'scenarioId', 'balance', 'bots', 'searchStats', 'result', 'capped', 'steps', 'ms', 'progress'] as const;

/** Copies the summary fields of a record; the original (and its heavy fields) can then be dropped. */
export function summarize(rec: GameRecord): RecordSummary {
  const s: RecordSummary = {
    key: rec.key,
    run: rec.run,
    rulesVersion: rec.rulesVersion,
    los: rec.los,
    scenarioId: rec.scenarioId,
    bots: rec.bots,
    result: rec.result,
    capped: rec.capped,
    steps: rec.steps,
    progress: rec.progress,
  };
  if (rec.balance !== undefined) s.balance = rec.balance;
  if (rec.searchStats !== undefined) s.searchStats = rec.searchStats;
  if (typeof rec.ms === 'number') s.ms = rec.ms;
  return s;
}

/**
 * Streams the summaries of a file's records, each dropped from the full record as soon as it is parsed. `intern` shares
 * the `run` and bot objects that every record of a run repeats, so a large run holds each of them once.
 */
export function readSummaries(path: string, fn: (s: RecordSummary) => void | boolean, intern: SummaryIntern = new SummaryIntern()): ReadStats {
  return forEachRecord(path, (rec) => fn(intern.summarize(rec)));
}

/** Shares equal `run` and `BotSpec` objects between summaries (a summary is read-only, so sharing is safe). */
export class SummaryIntern {
  private readonly runs = new Map<string, RunRef>();
  private readonly bots = new Map<string, BotSpec>();

  summarize(rec: GameRecord): RecordSummary {
    const s = summarize(rec);
    const run = this.runs.get(rec.run.id);
    if (run && JSON.stringify(run) === JSON.stringify(rec.run)) s.run = run;
    else if (!run) this.runs.set(rec.run.id, rec.run);
    const bots = {} as Record<SideId, BotSpec>;
    for (const [side, spec] of Object.entries(rec.bots)) {
      const key = JSON.stringify(spec);
      let held = this.bots.get(key);
      if (!held) this.bots.set(key, (held = spec));
      bots[side] = held;
    }
    s.bots = bots;
    return s;
  }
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

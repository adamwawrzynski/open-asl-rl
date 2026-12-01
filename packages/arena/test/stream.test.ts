import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildLeaderboard, renderMarkdown } from '../src/report';
import {
  RecordWriter,
  SUMMARY_FIELDS,
  SummaryIntern,
  forEachRecord,
  iterRecords,
  readRecords,
  readSummaries,
  scanFile,
  summarize,
  type GameRecord,
  type RecordSummary,
} from '../src/record';
import { fakeRecord, fakeSeries } from './fixtures';

const dirs: string[] = [];
function tmpFile(name: string): string {
  const d = mkdtempSync(join(tmpdir(), 'arena-stream-'));
  dirs.push(d);
  return join(d, name);
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const HEAVY = ['actions', 'checkpoints', 'trajectory', 'events'];

/** A record with a fake trajectory of about `kb` kilobytes: statistics code must never need it. */
function heavy(rec: GameRecord, kb: number): GameRecord {
  const filler = 'x'.repeat(1024);
  return { ...rec, trajectory: { initial: {}, steps: Array.from({ length: kb }, (_, i) => ({ seq: i, patch: filler })) } } as unknown as GameRecord;
}

function member(rec: GameRecord): Buffer {
  const path = tmpFile('m.jsonl.gz');
  const w = new RecordWriter(path);
  w.append(rec);
  w.close();
  return readFileSync(path);
}

const recs = (n: number): GameRecord[] => fakeSeries('sk-s7', 'random', 'pass', n, (i) => (i % 2 === 0 ? 'a' : 'b'));
const plain = (r: GameRecord[]): GameRecord[] => JSON.parse(JSON.stringify(r)) as GameRecord[];

describe('iterRecords', () => {
  it('yields the same records and damage as readRecords on an intact file', () => {
    const all = recs(5);
    const path = tmpFile('ok.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of all) w.append(r);
    w.close();
    const it = iterRecords(path);
    const got: GameRecord[] = [];
    let step = it.next();
    while (!step.done) {
      got.push(step.value);
      step = it.next();
    }
    expect(got).toEqual(plain(all));
    expect(step.value).toEqual({ truncated: false, damagedMembers: 0 });
    expect(readRecords(path).records).toEqual(got);
  });

  it('re-syncs after a damaged middle member and reads a truncated tail like readRecords', () => {
    const [r1, r2, r3, r4] = recs(4) as [GameRecord, GameRecord, GameRecord, GameRecord];
    const m2 = member(r2);
    const m4 = member(r4);
    const path = tmpFile('dmg.jsonl.gz');
    writeFileSync(path, Buffer.concat([member(r1), m2.subarray(0, Math.floor(m2.length / 2)), member(r3), m4.subarray(0, m4.length - 6)]));

    const streamed: GameRecord[] = [];
    const stats = forEachRecord(path, (r) => void streamed.push(r));
    const whole = readRecords(path);
    expect(streamed).toEqual(plain([r1, r3]));
    expect(streamed).toEqual(whole.records);
    expect(stats).toEqual({ truncated: whole.truncated, damagedMembers: whole.damagedMembers });
    expect(stats.truncated).toBe(true);
    expect(stats.damagedMembers).toBe(2);
  });

  it('counts a member whose line is not JSON as damage', () => {
    const path = tmpFile('bad.jsonl.gz');
    const w = new RecordWriter(path);
    w.appendLine('{"broken\n');
    w.append(recs(1)[0]!);
    w.close();
    const stats = forEachRecord(path, () => undefined);
    expect(stats).toEqual({ truncated: true, damagedMembers: 1 });
  });

  it('stops early when the callback returns false', () => {
    const path = tmpFile('early.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of recs(6)) w.append(r);
    w.close();
    let seen = 0;
    forEachRecord(path, () => ++seen < 2);
    expect(seen).toBe(2);
  });
});

describe('scanFile', () => {
  it('counts records and uncompressed bytes without parsing, and reports damage', () => {
    const all = recs(3);
    const path = tmpFile('scan.jsonl.gz');
    const w = new RecordWriter(path);
    let bytes = 0;
    for (const r of all) bytes += w.append(r);
    w.close();
    expect(scanFile(path)).toEqual({ records: 3, bytes, truncated: false, damagedMembers: 0 });
    truncateSync(path, readFileSync(path).length - 5);
    const cut = scanFile(path);
    expect(cut.records).toBe(2);
    expect(cut.truncated).toBe(true);
  });
});

describe('RecordSummary', () => {
  it('has the summary fields only, none of the heavy ones', () => {
    const rec = heavy(fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'random', b: 'pass' }, winner: 'a' }), 4);
    const s = summarize(rec);
    for (const k of HEAVY) expect(Object.keys(s)).not.toContain(k);
    expect(Object.keys(s).every((k) => (SUMMARY_FIELDS as readonly string[]).includes(k))).toBe(true);
    expect(s.key).toBe(rec.key);
    expect(s.result).toEqual(rec.result);
  });

  it('is what the leaderboard takes: its input type has no trajectory', () => {
    const input: Parameters<typeof buildLeaderboard>[0][number] = summarize(fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'random', b: 'pass' }, winner: 'a' }));
    // @ts-expect-error a summary has no trajectory, so the leaderboard cannot need one
    void input.trajectory;
    // @ts-expect-error nor actions
    void input.actions;
    const typed: RecordSummary = input;
    expect(typed.scenarioId).toBe('sk-s7');
  });

  it('shares equal run and bot objects between summaries', () => {
    const path = tmpFile('intern.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of recs(4)) w.append(r);
    w.close();
    const all: RecordSummary[] = [];
    readSummaries(path, (s) => void all.push(s), new SummaryIntern());
    expect(all).toHaveLength(4);
    expect(all[1]!.run).toBe(all[0]!.run);
    expect(all[1]!.bots['a']).toBe(all[0]!.bots['a']);
  });

  it('summarises 3000 records with large trajectories and reports on them without keeping the trajectories', () => {
    const base = fakeSeries('sk-s7', 'random', 'pass', 3000, (i) => (i % 3 === 0 ? 'a' : 'b'));
    const path = tmpFile('big.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of base) w.append(heavy(r, 64));
    w.close();

    const summaries: RecordSummary[] = [];
    const stats = readSummaries(path, (s) => void summaries.push(s));
    expect(stats.truncated).toBe(false);
    expect(summaries).toHaveLength(3000);
    for (const s of summaries) for (const k of HEAVY) expect(Object.hasOwn(s, k)).toBe(false);

    const data = buildLeaderboard(summaries, { resamples: 5 });
    expect(data.games).toBe(3000);
    expect(renderMarkdown(data)).toContain('# Leaderboard');
  }, 120_000);
});

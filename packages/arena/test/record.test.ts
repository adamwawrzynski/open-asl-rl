import { mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { applyBalance, newGame, scenarioById } from '@asl/content';
import { resolveBot, rngFor, decide } from '@asl/bots';
import { MIRROR, deepEqual, hashValue, type Action, type GameState, type SideId } from '@asl/engine';
import { describe, expect, it } from 'vitest';
import {
  RecordWriter,
  buildTrajectory,
  gameSeed,
  readRecords,
  rebuildStates,
  verifyRecord,
  type BotSpec,
  type GameRecord,
} from '../src/record';

const SCENARIO_ID = 'sk-s7';

/** Plays `maxActions` random-bot actions of sk-s7 and returns the record plus every state after an action. */
async function play(
  seed: string,
  maxActions: number,
  opts: { mirror?: boolean; withTrajectory?: boolean; balance?: string[] } = {},
): Promise<{ rec: GameRecord; states: GameState[] }> {
  const mirror = opts.mirror ?? false;
  const balance = opts.balance ?? [];
  const base = scenarioById(SCENARIO_ID)!;
  const scenario = balance.length > 0 ? applyBalance(base, balance) : base;
  const gs = gameSeed({ seed, mirror });
  const g = newGame(scenario, gs, { los: 'grid' });
  const bot = resolveBot('random');
  const desc = bot.describe();
  const bots = {} as Record<SideId, BotSpec>;
  const sessions = new Map<SideId, Awaited<ReturnType<typeof bot.start>>>();
  for (const s of g.state.sides) {
    bots[s] = { id: bot.id, version: bot.version, name: bot.name, params: desc.params, paramsHash: desc.paramsHash };
    sessions.set(s, await bot.start({ scenario, side: s, engine: g.engine, seed: gs }));
  }
  const rands = new Map(g.state.sides.map((s) => [s, rngFor(gs, s, bot.id)]));
  let state = g.state;
  const actions: Action[] = [];
  const states: GameState[] = [];
  const checkpoints: { seq: number; hash: string }[] = [];
  while (!state.result && actions.length < maxActions) {
    const owner = g.engine.currentDecision(state)!.owner;
    const a = await decide(g.engine, state, owner, sessions.get(owner)!, { rand: rands.get(owner)! });
    if (!a) break;
    state = g.engine.submit(state, a).state;
    actions.push(a);
    states.push(state);
    if (actions.length % 10 === 0) checkpoints.push({ seq: state.seq, hash: hashValue(state) });
  }
  const rec: GameRecord = {
    v: 1,
    key: `${SCENARIO_ID}|${seed}|${mirror}`,
    run: { id: 'run-1', command: 'test', startedAt: '2026-01-01T00:00:00.000Z', git: { commit: null, branch: null, dirty: false, diffHash: null }, engineCommit: null },
    rulesVersion: g.engine.ruleset.versionHash,
    los: 'grid',
    scenarioId: SCENARIO_ID,
    balance,
    seed,
    mirror,
    bots,
    actions,
    checkpoints,
    ...(opts.withTrajectory ? { trajectory: buildTrajectory(g.state, states) } : {}),
    result: state.result,
    capped: !state.result,
    steps: actions.length,
    ms: 1,
    progress: Object.fromEntries(g.state.sides.map((s) => [s, []])) as GameRecord['progress'],
  };
  return { rec, states };
}

function tmpFile(name: string): string {
  return join(mkdtempSync(join(tmpdir(), 'arena-rec-')), name);
}

describe('gameSeed', () => {
  it('appends MIRROR only for the mirrored game', () => {
    expect(gameSeed({ seed: 'a', mirror: true })).toBe('a' + MIRROR);
    expect(gameSeed({ seed: 'a', mirror: false })).toBe('a');
  });
});

describe('trajectory', () => {
  it('rebuildStates reproduces the state after every action', async () => {
    const { rec, states } = await play('t1', 60, { withTrajectory: true });
    const initial = rec.trajectory!.initial;
    expect(states.length).toBe(60);
    const rebuilt = rebuildStates(buildTrajectory(initial, states));
    expect(rebuilt.length).toBe(states.length);
    rebuilt.forEach((s, i) => expect(deepEqual(s, states[i]), `state ${i}`).toBe(true));
  });

  it('carries the seq of every step', async () => {
    const { rec, states } = await play('t1', 20, { withTrajectory: true });
    expect(rec.trajectory!.steps.map((s) => s.seq)).toEqual(states.map((s) => s.seq));
  });
});

describe('verifyRecord', () => {
  it('accepts a faithfully recorded game', async () => {
    const { rec } = await play('s7-a', 60);
    expect(rec.actions.length).toBe(60);
    expect(rec.checkpoints.length).toBe(6);
    expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
  });

  it('accepts a mirrored game and a game with a trajectory', async () => {
    const { rec } = await play('s7-b', 30, { mirror: true, withTrajectory: true });
    expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
  });

  it('rejects a game replayed with the wrong mirror flag', async () => {
    const { rec } = await play('s7-a', 30);
    const r = verifyRecord({ ...rec, mirror: true });
    expect(r.ok).toBe(false);
  });

  it('flags a changed checkpoint hash and names its seq', async () => {
    const { rec } = await play('s7-a', 30);
    const bad = structuredClone(rec);
    const cp = bad.checkpoints[1]!;
    cp.hash = 'deadbeef';
    const r = verifyRecord(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes(`seq ${cp.seq}`))).toBe(true);
  });

  it('flags a changed action', async () => {
    const { rec } = await play('s7-a', 30);
    const bad = structuredClone(rec);
    const original = bad.actions[12]!;
    bad.actions[12] = { ...original, type: original.type === 'endPhase' ? 'defPass' : 'endPhase' };
    const r = verifyRecord(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /seq \d+/.test(e))).toBe(true);
  });

  it('flags a steps count that disagrees with the actions', async () => {
    const { rec } = await play('s7-a', 30);
    const r = verifyRecord({ ...rec, steps: 29 });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('steps'))).toBe(true);
  });

  it('never throws on malformed records', async () => {
    const { rec } = await play('s7-a', 10, { withTrajectory: true });
    const broken: unknown[] = [
      { ...rec, balance: undefined },
      { ...rec, actions: undefined },
      { ...rec, checkpoints: null },
      { ...rec, trajectory: { initial: rec.trajectory!.initial, steps: [null] } },
      {},
      null,
    ];
    for (const b of broken) {
      const r = verifyRecord(b as GameRecord);
      expect(r.ok).toBe(false);
      expect(r.errors.length).toBeGreaterThan(0);
    }
  });

  it('flags a changed result', async () => {
    const { rec } = await play('s7-a', 20);
    const r = verifyRecord({ ...rec, result: { winner: 'am', reason: 'forged' } });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('result'))).toBe(true);
  });

  it('flags a trajectory that does not match the replay', async () => {
    const { rec } = await play('s7-a', 20, { withTrajectory: true });
    const bad = structuredClone(rec);
    bad.trajectory!.steps[5]!.patch.turn = 99;
    const r = verifyRecord(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('trajectory'))).toBe(true);
  });

  it('flags a different rules version', async () => {
    const { rec } = await play('s7-a', 10);
    const r = verifyRecord({ ...rec, rulesVersion: 'old' });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('rules changed'))).toBe(true);
  });

  it('flags an unknown scenario', async () => {
    const { rec } = await play('s7-a', 5);
    const r = verifyRecord({ ...rec, scenarioId: 'nope' });
    expect(r.ok).toBe(false);
  });
});

describe('RecordWriter and readRecords', () => {
  async function three(): Promise<GameRecord[]> {
    return [(await play('w1', 8)).rec, (await play('w2', 8)).rec, (await play('w3', 8)).rec];
  }

  it('round-trips three records, each its own gzip member', async () => {
    const recs = await three();
    const path = tmpFile('a.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of recs) w.append(r);
    w.close();
    const out = readRecords(path);
    expect(out.truncated).toBe(false);
    expect(out.records).toEqual(JSON.parse(JSON.stringify(recs)));
    expect(gunzipSync(readFileSync(path)).toString().trim().split('\n').length).toBe(3);
  });

  it('appends to an existing file', async () => {
    const recs = await three();
    const path = tmpFile('b.jsonl.gz');
    const w1 = new RecordWriter(path);
    w1.append(recs[0]!);
    w1.close();
    const w2 = new RecordWriter(path);
    w2.append(recs[1]!);
    w2.close();
    expect(readRecords(path).records.length).toBe(2);
  });

  it('returns the earlier records and truncated when the last 10 bytes are cut off', async () => {
    const recs = await three();
    const path = tmpFile('c.jsonl.gz');
    const w = new RecordWriter(path);
    for (const r of recs) w.append(r);
    w.close();
    const size = readFileSync(path).length;
    truncateSync(path, size - 10);
    const out = readRecords(path);
    expect(out.truncated).toBe(true);
    expect(out.records).toEqual(JSON.parse(JSON.stringify(recs.slice(0, 2))));
  });

  it('reads an empty file as no records', () => {
    const path = tmpFile('d.jsonl.gz');
    writeFileSync(path, '');
    expect(readRecords(path)).toEqual({ records: [], truncated: false, damagedMembers: 0 });
  });
  describe('damaged files', () => {
    /** One record as its own gzip member, exactly as RecordWriter writes it. */
    function member(rec: GameRecord): Buffer {
      const path = tmpFile('m.jsonl.gz');
      const w = new RecordWriter(path);
      w.append(rec);
      w.close();
      return readFileSync(path);
    }
    const plain = (r: GameRecord[]) => JSON.parse(JSON.stringify(r)) as GameRecord[];

    it('keeps the intact records after a crash mid-member and a resumed append', async () => {
      const [r1, r2, r3] = await three();
      const m1 = member(r1!);
      const m2 = member(r2!);
      // Inside the header, early and late in the data, and inside the trailer of member 2.
      for (const cut of [4, 12, Math.floor(m2.length / 2), m2.length - 12, m2.length - 4, m2.length - 1]) {
        const path = tmpFile('r.jsonl.gz');
        writeFileSync(path, Buffer.concat([m1, m2.subarray(0, cut)]));
        const w = new RecordWriter(path);
        w.append(r3!);
        w.close();
        const out = readRecords(path);
        expect(out.records, `cut ${cut}`).toEqual(plain([r1!, r3!]));
        expect(out.truncated).toBe(true);
        expect(out.damagedMembers).toBe(1);
      }
    });

    it('skips a cut member in the middle and keeps the later intact ones', async () => {
      const [r1, r2, r3] = await three();
      const path = tmpFile('mid.jsonl.gz');
      const m2 = member(r2!);
      writeFileSync(path, Buffer.concat([member(r1!), m2.subarray(0, Math.floor(m2.length / 2)), member(r3!), member(r1!)]));
      const out = readRecords(path);
      expect(out.records).toEqual(plain([r1!, r3!, r1!]));
      expect(out.truncated).toBe(true);
    });

    it('does not throw on garbage and recovers records after it', async () => {
      const [r1] = await three();
      const path = tmpFile('g.jsonl.gz');
      writeFileSync(path, Buffer.concat([Buffer.from('not gzip at all'), member(r1!), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2])]));
      const out = readRecords(path);
      expect(out.records).toEqual(plain([r1!]));
      expect(out.truncated).toBe(true);
    });

    it('reads 300 records quickly and correctly', async () => {
      const base = (await play('big', 8)).rec;
      const path = tmpFile('big.jsonl.gz');
      const w = new RecordWriter(path);
      for (let i = 0; i < 300; i++) w.append({ ...base, key: `k${i}` });
      w.close();
      const t0 = Date.now();
      const out = readRecords(path);
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(out.truncated).toBe(false);
      expect(out.records.map((r) => r.key)).toEqual(Array.from({ length: 300 }, (_, i) => `k${i}`));
    });
  });
});

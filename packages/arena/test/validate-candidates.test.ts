import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HistoryEntry } from '../src/tune/run';
import { vectorHash } from '../src/tune/space';
import { encodeVariant } from '../src/variant';
import { loadCandidates, selectTop, checkAgainstSpace } from '../src/validate/candidates';
import { entry, fullVector, space } from './fixtures/validation-history';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'val-cand-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const writeHistory = (entries: HistoryEntry[], d = dir): string => {
  mkdirSync(d, { recursive: true });
  const path = join(d, 'history.jsonl');
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return path;
};

const E = [
  entry(0, 0, 0.48, {}, { probe: 'default' }), // the default vector itself
  entry(0, 1, 0.4773, { pAllInTurns: 4, wPathExposure: 0 }, { probe: 'all-in' }),
  entry(1, 0, 0.55, { wKill: 2 }),
  entry(1, 1, 0.6, { wKill: 3 }),
  entry(2, 0, 0.6, { wKill: 3.5 }), // ties with (1, 1)
  entry(2, 1, 0.58, { wKill: 2.5 }),
  entry(2, 2, 0.7, { wKill: 3.9 }, { flagged: true }), // flagged: never a candidate
];

describe('top-k selection', () => {
  it('[TUN-007] takes the highest objectives; ties go to the earlier generation, then the lower index', () => {
    const top = selectTop(E, 3).map((c) => [c.source.generation, c.source.index]);
    expect(top).toEqual([[1, 1], [2, 0], [2, 1]]);
  });

  it('[TUN-007] leaves out the default vector (its hash is the default hash), flagged candidates and repeated hashes', () => {
    const top = selectTop([...E, entry(3, 0, 0.9, { wKill: 3 })], 10); // same vector as (1, 1)
    expect(top.some((c) => c.source.probe === 'default')).toBe(false);
    expect(top.some((c) => c.source.objective === 0.7)).toBe(false);
    expect(top.filter((c) => c.hash === vectorHash(fullVector({ wKill: 3 })))).toHaveLength(1);
    // the repeated hash keeps its best-ranked occurrence: the 0.9 one
    expect(top[0]!.source).toMatchObject({ generation: 3, index: 0, objective: 0.9 });
  });

  it('[TUN-007] returns fewer than k when fewer exist, and each candidate carries its variant spec and rank', () => {
    const top = selectTop(E, 50);
    expect(top).toHaveLength(5);
    expect(top.map((c) => c.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(top[0]!.spec).toBe(encodeVariant('heuristic2', { wKill: 3 }));
  });

  it('[TUN-007] a spec holds only the non-default part of the vector', () => {
    expect(selectTop(E, 1)[0]!.spec).toBe(encodeVariant('heuristic2', { wKill: 3 }));
  });

  it('[TUN-007] an entry whose stored hash is not the hash of its vector is refused', () => {
    expect(() => selectTop([entry(1, 0, 0.6, { wKill: 3 }, { hash: 'deadbeef' })], 1)).toThrow(/hash/);
  });

  it('[TUN-007] a non-positive k is refused', () => {
    expect(() => selectTop(E, 0)).toThrow(/top/);
  });
});

describe('loading candidates', () => {
  it('[TUN-007] history.jsonl: the top k by objective', () => {
    const got = loadCandidates(writeHistory(E), 2);
    expect(got.candidates.map((c) => c.source.objective)).toEqual([0.6, 0.6]);
    expect(got.runJson).toBe(join(dir, 'run.json'));
  });

  it('[TUN-007] a campaign directory is read through its history.jsonl', () => {
    writeHistory(E);
    expect(loadCandidates(dir, 1).candidates).toHaveLength(1);
  });

  it('[TUN-007] best.json is one candidate (its overrides), whatever k is', () => {
    const best = entry(1, 1, 0.6, { wKill: 3 });
    const path = join(dir, 'best.json');
    writeFileSync(path, JSON.stringify({ generation: 1, index: 1, objective: 0.6, paramsHash: best.hash, hash: best.hash, x: [], overrides: best.params, params: {} }));
    const got = loadCandidates(path, 3);
    expect(got.candidates).toHaveLength(1);
    expect(got.candidates[0]).toMatchObject({ hash: best.hash, rank: 1, source: { generation: 1, index: 1, objective: 0.6 } });
  });

  it('[TUN-007] a best.json that is the default vector gives no candidate', () => {
    const best = entry(0, 0, 0.5, {});
    const path = join(dir, 'best.json');
    writeFileSync(path, JSON.stringify({ generation: 0, index: 0, objective: 0.5, paramsHash: best.hash, hash: best.hash, x: [], overrides: best.params, params: {} }));
    expect(() => loadCandidates(path, 3)).toThrow(/default vector/);
  });

  it('[TUN-007] a missing file, a file that is neither, and an empty history are errors', () => {
    expect(() => loadCandidates(join(dir, 'nope.json'), 3)).toThrow(/cannot read|does not exist/);
    const odd = join(dir, 'x.txt');
    writeFileSync(odd, '{}');
    expect(() => loadCandidates(odd, 3)).toThrow(/best\.json|history\.jsonl/);
    const empty = join(dir, 'e');
    expect(() => loadCandidates(writeHistory([], empty), 3)).toThrow(/no candidate/);
  });

  it('[TUN-007] the run.json of the campaign is the one beside the candidates file', () => {
    expect(loadCandidates(writeHistory(E), 1).runJson).toBe(join(dir, 'run.json'));
  });
});

describe('checking a candidate against the search space', () => {
  it('[TUN-007] accepts the vector of a campaign candidate', () => {
    expect(() => checkAgainstSpace(selectTop(E, 1)[0]!, space)).not.toThrow();
  });

  it('[TUN-007] refuses a vector whose fixed parameter differs from the space, naming it', () => {
    const fixedName = Object.keys(space.fixed).find((k) => typeof space.fixed[k] === 'number')!;
    const bad = entry(1, 0, 0.6, { [fixedName]: (space.fixed[fixedName] as number) + 1 });
    expect(() => checkAgainstSpace(selectTop([bad], 1)[0]!, space)).toThrow(new RegExp(fixedName));
  });

  it('[TUN-007] refuses a gene outside its bounds', () => {
    const g = space.genes[0]!;
    const bad = entry(1, 0, 0.6, { [g.name]: g.hi + 1 });
    expect(() => checkAgainstSpace(selectTop([bad], 1)[0]!, space)).toThrow(new RegExp(g.name));
  });
});

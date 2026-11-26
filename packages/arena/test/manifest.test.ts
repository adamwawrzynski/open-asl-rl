import { loadManifest, randomBot, type BotRuntime } from '@asl/bots';
import { describe, expect, it } from 'vitest';
import { buildManifest } from '../src/manifest';
import { buildLeaderboard, type LeaderboardData } from '../src/report';
import { fakeSeries } from './fixtures';

const BASE = 'http://127.0.0.1:8787';

/** Three bots of rising strength: weak loses to mid, mid loses to strong, weak loses badly to strong. */
function threeBots(): LeaderboardData {
  const records = ['sk-s7', 'sk-s8'].flatMap((sc) => [
    ...fakeSeries(sc, 'strong', 'mid', 20, (i) => (i % 5 === 0 ? 'b' : 'a')),
    ...fakeSeries(sc, 'mid', 'strong', 20, (i) => (i % 5 === 0 ? 'a' : 'b')),
    ...fakeSeries(sc, 'mid', 'weak', 20, (i) => (i % 5 === 0 ? 'b' : 'a')),
    ...fakeSeries(sc, 'weak', 'mid', 20, (i) => (i % 5 === 0 ? 'a' : 'b')),
    ...fakeSeries(sc, 'strong', 'weak', 20, (i) => (i % 10 === 0 ? 'b' : 'a')),
    ...fakeSeries(sc, 'weak', 'strong', 20, (i) => (i % 10 === 0 ? 'a' : 'b')),
  ]);
  return buildLeaderboard(records, { resamples: 3, anchor: 'weak' });
}

function twoBots(): LeaderboardData {
  const records = [...fakeSeries('sk-s7', 'strong', 'weak', 20, () => 'a'), ...fakeSeries('sk-s7', 'weak', 'strong', 20, () => 'b')];
  return buildLeaderboard(records, { resamples: 3, anchor: 'weak' });
}

describe('buildManifest', () => {
  it('rates bots by strength, with an endpoint under baseUrl and per-scenario ratings', () => {
    const m = buildManifest(threeBots(), { baseUrl: BASE });
    expect(m.v).toBe(1);
    const by = Object.fromEntries(m.bots.map((b) => [b.id, b]));
    expect(Object.keys(by).sort()).toEqual(['mid', 'strong', 'weak']);
    expect(by['weak']!.rating!.global).toBeCloseTo(1000, 6); // the anchor
    expect(by['mid']!.rating!.global!).toBeGreaterThan(by['weak']!.rating!.global!);
    expect(by['strong']!.rating!.global!).toBeGreaterThan(by['mid']!.rating!.global!);
    for (const b of m.bots) {
      expect(b.endpoint).toBe(`${BASE}/${b.id}`);
      expect(Object.keys(b.rating!.perScenario!).sort()).toEqual(['sk-s7', 'sk-s8']);
      expect(b.version).toBe('1');
      expect(typeof b.paramsHash).toBe('string');
    }
    expect(by['strong']!.rating!.perScenario!['sk-s7']!).toBeGreaterThan(by['weak']!.rating!.perScenario!['sk-s7']!);
  });

  it('assigns levels by terciles of the global rating when there are 3 or more bots', () => {
    const m = buildManifest(threeBots(), { baseUrl: BASE });
    const level = Object.fromEntries(m.bots.map((b) => [b.id, b.level]));
    expect(level).toEqual({ weak: 'easy', mid: 'medium', strong: 'hard' });
  });

  it('assigns no level with fewer than 3 bots', () => {
    const m = buildManifest(twoBots(), { baseUrl: BASE });
    expect(m.bots).toHaveLength(2);
    for (const b of m.bots) expect('level' in b).toBe(false);
  });

  it('prefers explicit levels over terciles, also with 2 bots', () => {
    const m = buildManifest(twoBots(), { baseUrl: BASE, levels: { strong: 'hard', weak: 'easy' } });
    expect(Object.fromEntries(m.bots.map((b) => [b.id, b.level]))).toEqual({ strong: 'hard', weak: 'easy' });
    const three = buildManifest(threeBots(), { baseUrl: BASE, levels: { weak: 'hard' } });
    expect(three.bots.find((b) => b.id === 'weak')!.level).toBe('hard');
    expect(three.bots.find((b) => b.id === 'strong')!.level).toBe('hard');
  });

  it('tolerates a trailing slash on baseUrl', () => {
    const m = buildManifest(twoBots(), { baseUrl: `${BASE}/` });
    expect(m.bots[0]!.endpoint).toBe(`${BASE}/${m.bots[0]!.id}`);
  });

  it('lists one entry per bot id when a bot occurs in several variants, and skips ids that are not served here', () => {
    const records = [
      ...fakeSeries('sk-s7', 'strong', 'weak', 20, () => 'a'),
      ...fakeSeries('sk-s7', 'weak', 'strong', 20, () => 'b'),
      ...fakeSeries('sk-s7', 'strong', 'weak', 20, () => 'a', { specs: { a: { version: '2', paramsHash: 'other-hash' } } }),
      ...fakeSeries('sk-s7', 'remote:someone', 'weak', 20, () => 'a'),
    ];
    const d = buildLeaderboard(records, { resamples: 3, anchor: 'weak', allowMixed: true });
    const m = buildManifest(d, { baseUrl: BASE });
    expect(m.bots.map((b) => b.id).sort()).toEqual(['strong', 'weak']);
  });

  it('produces a manifest that loadManifest accepts', async () => {
    const m = buildManifest(threeBots(), { baseUrl: BASE });
    const fetchImpl = (async () => new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } })) as typeof fetch;
    const entries = await loadManifest(`${BASE}/manifest.json`, fetchImpl);
    expect(entries.warnings).toEqual([]);
    expect(entries.map((e) => e.id).sort()).toEqual(['mid', 'strong', 'weak']);
    expect(entries.find((e) => e.id === 'strong')!.endpoint).toBe(`${BASE}/strong`);
    expect(entries.find((e) => e.id === 'strong')!.level).toBe('hard');
  });

  describe('with served bots', () => {
    /** A served bot with the identity `fakeRecord` gives its bots (version 1, paramsHash `hash-<id>`), unless overridden. */
    const served = (id: string, over: Partial<BotRuntime> = {}): BotRuntime => ({
      ...randomBot,
      id,
      name: `Served ${id}`,
      version: '1',
      describe: () => ({ params: {}, paramsHash: `hash-${id}` }),
      ...over,
    });

    it('lists exactly the served bots, with the rating of the variant that is served', () => {
      const m = buildManifest(threeBots(), { baseUrl: BASE, served: [served('strong'), served('weak')] });
      expect(m.bots.map((b) => b.id)).toEqual(['strong', 'weak']);
      const strong = m.bots.find((b) => b.id === 'strong')!;
      expect(strong.name).toBe('Served strong');
      expect(strong.rating!.global!).toBeGreaterThan(m.bots.find((b) => b.id === 'weak')!.rating!.global!);
      expect(strong.endpoint).toBe(`${BASE}/strong`);
    });

    it('prefers the served variant over a higher-rated historical one', () => {
      const records = [
        ...fakeSeries('sk-s7', 'strong', 'weak', 20, () => 'a'),
        ...fakeSeries('sk-s7', 'weak', 'strong', 20, () => 'b'),
        // An older version of "weak" that beat everything.
        ...fakeSeries('sk-s7', 'weak', 'strong', 40, () => 'a', { specs: { a: { version: '0', paramsHash: 'old-hash' } } }),
      ];
      const d = buildLeaderboard(records, { resamples: 3, anchor: 'strong', allowMixed: true });
      const current = buildManifest(d, { baseUrl: BASE, served: [served('weak')] }).bots[0]!;
      const historical = buildManifest(d, { baseUrl: BASE }).bots.find((b) => b.id === 'weak')!;
      expect(historical.version).toBe('0');
      expect(current.version).toBe('1');
      expect(current.rating!.global!).toBeLessThan(historical.rating!.global!);
    });

    it('lists a served bot without a rating or level when the leaderboard has no such variant', () => {
      const d = threeBots();
      const m = buildManifest(d, { baseUrl: BASE, served: [served('mid', { version: '2' }), served('strong'), served('brand-new')] });
      expect(m.bots.map((b) => b.id)).toEqual(['brand-new', 'mid', 'strong']);
      for (const id of ['mid', 'brand-new']) {
        const e = m.bots.find((b) => b.id === id)!;
        expect(e.rating).toBeUndefined();
        expect(e.level).toBeUndefined();
      }
      expect(m.bots.find((b) => b.id === 'mid')!.version).toBe('2');
      expect(m.bots.find((b) => b.id === 'strong')!.rating).toBeDefined();
    });

    it('still takes explicit levels for a bot without a rating, and validates with loadManifest', async () => {
      const m = buildManifest(threeBots(), { baseUrl: BASE, served: [served('strong'), served('new')], levels: { new: 'easy' } });
      expect(m.bots.find((b) => b.id === 'new')!.level).toBe('easy');
      const fetchImpl = (async () => new Response(JSON.stringify(m))) as typeof fetch;
      const entries = await loadManifest(`${BASE}/manifest.json`, fetchImpl);
      expect(entries.warnings).toEqual([]);
      expect(entries.map((e) => e.id).sort()).toEqual(['new', 'strong']);
    });
  });
});

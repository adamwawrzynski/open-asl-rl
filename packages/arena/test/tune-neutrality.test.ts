import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import { expandGauntlet } from '../src/gauntlet';
import { playGame } from '../src/play';
import { fakeRecord, FAKE_RUN } from './fixtures';
import { checkNeutrality, neutralityGame, type NeutralityGame } from '../src/tune/neutrality';
import { decode, loadSpace } from '../src/tune/space';
import { encodeVariant } from '../src/variant';
import { readFileSync } from 'node:fs';

const game = (scenarioId: string, seed: string, winner: string | null, actions: number, mirror = false): NeutralityGame => ({ scenarioId, seed, mirror, winner, actions });

const SAMPLE: NeutralityGame[] = [
  game('sk-s7', 'valb-0', 'am', 120),
  game('sk-s7', 'valb-1', 'ge', 98),
  game('lma-4', 'valb-0', 'am', 210),
];
const copy = (): NeutralityGame[] => SAMPLE.map((g) => ({ ...g }));

describe('neutrality check', () => {
  it('DEF-004: identical attacker play: games with the same winner and action count pass', () => {
    const r = checkNeutrality(copy(), SAMPLE);
    expect(r).toEqual({ pass: true, games: 3, differences: [] });
  });

  it('DEF-004: the order of the games does not matter', () => {
    expect(checkNeutrality([...copy()].reverse(), SAMPLE).pass).toBe(true);
  });

  it('DEF-004: a difference fails: one game with another action count fails and names scenario and seed', () => {
    const v = copy();
    v[1] = game('sk-s7', 'valb-1', 'ge', 99);
    const r = checkNeutrality(v, SAMPLE);
    expect(r.pass).toBe(false);
    expect(r.games).toBe(3);
    expect(r.differences).toEqual([{ scenarioId: 'sk-s7', seed: 'valb-1', mirror: false, fields: ['actions'], vector: v[1], base: SAMPLE[1] }]);
  });

  it('DEF-004: a different winner fails and is named; a draw against a win differs', () => {
    const v = copy();
    v[2] = game('lma-4', 'valb-0', null, 210);
    const r = checkNeutrality(v, SAMPLE);
    expect(r.pass).toBe(false);
    expect(r.differences).toHaveLength(1);
    expect(r.differences[0]).toMatchObject({ scenarioId: 'lma-4', seed: 'valb-0', fields: ['winner'] });
  });

  it('DEF-004: a game that differs in winner and action count is one difference listing both; every differing game is listed', () => {
    const v = copy();
    v[0] = game('sk-s7', 'valb-0', 'ge', 5);
    v[2] = game('lma-4', 'valb-0', 'am', 211);
    const r = checkNeutrality(v, SAMPLE);
    expect(r.differences.map((d) => [d.scenarioId, d.seed, d.fields])).toEqual([
      ['sk-s7', 'valb-0', ['winner', 'actions']],
      ['lma-4', 'valb-0', ['actions']],
    ]);
  });

  it('DEF-004: a game played for one of the two and not the other fails (the sample must be the same games)', () => {
    const r = checkNeutrality(copy().slice(0, 2), SAMPLE);
    expect(r.pass).toBe(false);
    expect(r.differences).toEqual([{ scenarioId: 'lma-4', seed: 'valb-0', mirror: false, fields: ['missing'], vector: null, base: SAMPLE[2] }]);
  });

  it('DEF-004: a plain and a mirrored game of one seed are two games; an empty sample does not pass', () => {
    const base = [game('sk-s7', 'valb-0', 'am', 10), game('sk-s7', 'valb-0', 'ge', 12, true)];
    expect(checkNeutrality(base.map((g) => ({ ...g })), base)).toMatchObject({ pass: true, games: 2 });
    const v = base.map((g) => ({ ...g }));
    v[1] = game('sk-s7', 'valb-0', 'ge', 13, true);
    expect(checkNeutrality(v, base).differences[0]).toMatchObject({ mirror: true, fields: ['actions'] });
    expect(checkNeutrality([], []).pass).toBe(false);
  });

  it('DEF-004: a game listed twice in one arm is reported with its scenario and seed instead of being collapsed', () => {
    const dup = [...copy(), game('sk-s7', 'valb-1', 'ge', 98)];
    expect(() => checkNeutrality(dup, SAMPLE)).toThrow(/vector arm.*sk-s7 seed valb-1.*twice/);
    expect(() => checkNeutrality(copy(), [...SAMPLE, game('lma-4', 'valb-0', 'am', 210)])).toThrow(/base arm.*lma-4 seed valb-0.*twice/);
  });

  it('DEF-004: neutralityGame reads scenario, seed, mirror, winner and action count from a game record', () => {
    const rec = { ...fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'a', ge: 'b' }, winner: 'ge', seed: 'valb-3', mirror: true }), steps: 77 };
    expect(neutralityGame(rec)).toEqual({ scenarioId: 'sk-s7', seed: 'valb-3', mirror: true, winner: 'ge', actions: 77 });
    const capped = { ...fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'a', ge: 'b' }, capped: true, seed: 'valb-3' }), steps: 3000 };
    expect(neutralityGame(capped)).toMatchObject({ winner: null, actions: 3000 });
  });
});

describe('neutrality of a real vector', () => {
  it('DEF-004: a decoded vector of the Stage B space and the default play the attacker seat identically on 3 scenarios, 2 plain seeds (valb) against the default defender', async () => {
    const space = loadSpace(JSON.parse(readFileSync(new URL('../../../experiments/tune/stageB.space.json', import.meta.url), 'utf8')));
    const overrides = decode(space, [0.9, 0.8, 0.7]); // all three genes moved from the base
    const GENES = ['pCounterattackRatio', 'wPreserve', 'pDefFireEndBelow'] as const;
    for (const g of GENES) expect(overrides[g], g).not.toBe(DEFAULT_PARAMS2[g]); // the base is the default vector, not the cube centre
    const vectorSpec = encodeVariant('heuristic2', overrides);
    const DEFENDER = 'heuristic2';

    const scenarios = ['demo-crossroads', 'sk-s7', 'sk-s8'];
    const tasks = expandGauntlet({
      candidates: [vectorSpec, 'heuristic2'],
      opponents: [{ spec: DEFENDER, role: 'defender' }], // the candidate is the scenario's attacker
      scenarios,
      seeds: { prefix: 'valb', count: 2 },
      mirrored: false,
      seats: 'attacker-only',
    });
    expect(tasks).toHaveLength(2 * 3 * 2);
    for (const t of tasks) expect(t.candidateSide).toBe(attackerOfScenario(scenarioById(t.scenarioId)!));

    const played = { vector: [] as NeutralityGame[], base: [] as NeutralityGame[] };
    for (const t of tasks) {
      const rec = await playGame(t, { run: FAKE_RUN, record: 'actions', maxSteps: 3000 });
      expect(rec.capped, `${t.scenarioId} ${t.seed}`).toBe(false);
      (t.candidate === vectorSpec ? played.vector : played.base).push(neutralityGame(rec));
    }
    expect(played.vector).toHaveLength(6);
    const verdict = checkNeutrality(played.vector, played.base);
    expect(verdict.differences).toEqual([]);
    expect(verdict.pass).toBe(true);
  }, 180_000);
});

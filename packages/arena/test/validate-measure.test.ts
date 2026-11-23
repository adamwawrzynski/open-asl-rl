import { describe, expect, it } from 'vitest';
import { newGame, scenarioById } from '@asl/content';
import { statics, T } from '@asl/rules';
import { produce } from 'immer';
import { measureFinalState, measureRecord, startingUnits } from '../src/validate/measure';
import { fakeRecord } from './fixtures';

const UNIT_KINDS = new Set(['squad', 'hs', 'crew', 'leader', 'vehicle']);

describe('V5 measures from a replayed record', () => {
  it('[TUN-007] a record without actions replays to the initial state: no casualty VP and no broken unit on either side', () => {
    const rec = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'heuristic2', ge: 'heuristic2' }, winner: null, capped: true });
    expect(measureRecord(rec)).toEqual({ cvpLost: { am: 0, ge: 0 }, brokenEnd: { am: 0, ge: 0 } });
  });

  it('[TUN-007] a record of an unknown scenario or with an action the rules refuse is an error naming the record', () => {
    expect(() => measureRecord({ ...fakeRecord({ scenarioId: 'nope', bots: { am: 'a', ge: 'b' } }) })).toThrow(/unknown scenario/);
    const bad = { ...fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'a', ge: 'b' } }), actions: [{ type: 'no.such.action', side: 'am', decisionId: 'x' }] };
    expect(() => measureRecord(bad)).toThrow(/action 0/);
  });
});

describe('the replay must reproduce the record', () => {
  it('[TUN-007] a record whose winner the replay does not reproduce is refused', () => {
    const rec = fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'a', ge: 'b' }, winner: 'am' }); // result says am won, the replay of no action has no result
    expect(() => measureRecord(rec)).toThrow(/winner|result/);
  });

  it('[TUN-007] a record whose step count is not its number of actions is refused', () => {
    const rec = { ...fakeRecord({ scenarioId: 'sk-s7', bots: { am: 'a', ge: 'b' }, capped: true }), steps: 3 };
    expect(() => measureRecord(rec)).toThrow(/steps/);
  });
});

describe('measures of a final state', () => {
  it('[TUN-007] casualty VP is the sum of the side\'s own ledger, not the other side\'s', () => {
    const game = newGame(scenarioById('sk-s7')!, 'val-0', { los: 'grid' });
    const line = (side: string, vp: number) => ({ unit: 'x', side, kind: 'eliminated', defId: 'd', vp, turn: 1, phase: 'p', reason: 'r' });
    const final = produce(game.state, (draft) => {
      draft.ext['sk1.casualties'] = [line('ge', 3), line('ge', 2), line('am', 1)];
    });
    const m = measureFinalState(final, game.engine.env(final), startingUnits(game.state, game.engine.env(game.state)));
    expect(m.cvpLost).toEqual({ am: 1, ge: 5 });
  });

  const game = newGame(scenarioById('sk-s7')!, 'val-0', { los: 'grid' });
  const env0 = game.engine.env(game.state);
  const units0 = startingUnits(game.state, env0);
  const unitsOf = (side: string): string[] => units0[side]!;

  it('[TUN-007] starting units are the squads, half-squads, crews, leaders and vehicles of each side', () => {
    for (const side of game.state.sides) {
      expect(unitsOf(side).length).toBeGreaterThan(0);
      for (const id of unitsOf(side)) expect(UNIT_KINDS.has(statics(env0).counters[game.state.pieces[id]!.defId]!.kind)).toBe(true);
    }
  });

  it('[TUN-007] counts the side\'s units that are broken at the end, and leaves out eliminated ones', () => {
    const [a, b, c] = unitsOf('ge');
    const final = produce(game.state, (draft) => {
      draft.pieces[a!]!.tags[T.broken] = true;
      draft.pieces[b!]!.tags[T.broken] = true;
      draft.pieces[b!]!.loc = { kind: 'eliminated' }; // broken but gone: not counted
      void c;
    });
    const m = measureFinalState(final, game.engine.env(final), units0);
    expect(m.brokenEnd).toEqual({ am: 0, ge: 1 });
    expect(m.cvpLost).toEqual({ am: 0, ge: 0 });
  });
});

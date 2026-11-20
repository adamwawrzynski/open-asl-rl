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

describe('measures of a final state', () => {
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

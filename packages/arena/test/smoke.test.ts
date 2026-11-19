import { describe, expect, it } from 'vitest';
import { newGame, scenarioById } from '@asl/content';
import { MIRROR } from '@asl/engine';
import { resolveBot } from '@asl/bots';

describe('workspace smoke test', () => {
  it('builds a game from the vendored engine', () => {
    const { state } = newGame(scenarioById('sk-s7')!, 's', { los: 'grid' });
    expect(state.decisions.length).toBeGreaterThan(0);
  });

  it('resolves a bot from the vendored registry', () => {
    expect(resolveBot('random').id).toBe('random');
    expect(resolveBot('heuristic').id).toBe('heuristic');
  });

  it('exposes the antithetic-dice seed suffix', () => {
    expect(typeof MIRROR).toBe('string');
    expect(MIRROR.length).toBeGreaterThan(0);
  });
});

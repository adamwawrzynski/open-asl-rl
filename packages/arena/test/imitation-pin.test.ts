import { describe, expect, it } from 'vitest';
import { ACTION_TYPES, CANDIDATE_FEATURE_NAMES, CONTEXT_FEATURE_NAMES, FEATURE_SCHEMA, actionKey, candidateFeatures, contextFeatures, decisionSample } from '@asl/bots';

// The engine pin of the R5 change carries the imitation exports of the bots package (IMD-001, IMD-002): RL-side code imports them from `@asl/bots`.
describe('the engine pin exports the imitation module', () => {
  it('[IMD-001] [IMD-002] the key, the sample, the vocabulary and the feature functions are importable from @asl/bots', () => {
    expect(typeof actionKey).toBe('function');
    expect(typeof decisionSample).toBe('function');
    expect(typeof candidateFeatures).toBe('function');
    expect(typeof contextFeatures).toBe('function');
    expect(FEATURE_SCHEMA).toBe(1);
    expect(ACTION_TYPES[0]).toBe('other');
    expect(CANDIDATE_FEATURE_NAMES.length).toBeGreaterThan(0);
    expect(CONTEXT_FEATURE_NAMES.length).toBeGreaterThan(0);
    expect(actionKey({ type: 'endPhase', side: 'am', decisionId: 'x' })).toBe(actionKey({ type: 'endPhase', side: 'ge', decisionId: 'y' }));
  });
});

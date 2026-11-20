import { readFileSync } from 'node:fs';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import type { HistoryEntry } from '../../src/tune/run';
import { loadSpace, vectorHash } from '../../src/tune/space';

export const space = loadSpace(readFileSync(new URL('../../../../experiments/tune/stageA.space.json', import.meta.url), 'utf8'));
const DEFAULTS = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;
export const fullVector = (over: Record<string, number>): Record<string, number | boolean> => ({ ...space.fixed, ...Object.fromEntries(space.genes.map((g) => [g.name, DEFAULTS[g.name]!])), ...over });

export function entry(generation: number, index: number, objective: number, over: Record<string, number>, extra: Partial<HistoryEntry> = {}): HistoryEntry {
  const params = fullVector(over);
  return { generation, index, x: [], params, hash: vectorHash(params), objective, perOpponent: {}, perScenario: {}, failed: 0, diagnostics: { outcomeThrows: 0, dispatchErrors: 0 }, flagged: false, ...extra };
}


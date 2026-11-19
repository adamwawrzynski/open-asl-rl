import { BOTS, randomBot, type BotRuntime } from '@asl/bots';
import { scenarioById } from '@asl/content';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskKey } from '../src/play';
import { ALL_STARTER_KIT, R1_SCENARIOS, expandTasks, pending, type MatchupSpec } from '../src/tasks';

/**
 * Stands in for the heuristic bot, which the engine pin does not carry yet: plays like the random bot under another
 * id. Switch the bot list below to `heuristic` after the submodule bump.
 */
const THIRD_BOT_ID = 'random-b';
const thirdBot: BotRuntime = { ...randomBot, id: THIRD_BOT_ID, name: 'Random B' };

beforeAll(() => {
  BOTS[THIRD_BOT_ID] = thirdBot;
});
afterAll(() => {
  delete BOTS[THIRD_BOT_ID];
});

function spec(over: Partial<MatchupSpec> = {}): MatchupSpec {
  return {
    scenarios: ['sk-s7', 'sk-s8'],
    bots: ['random', 'pass', THIRD_BOT_ID],
    games: 4,
    los: 'grid',
    seedPrefix: 'm',
    ...over,
  };
}

describe('expandTasks', () => {
  it('expands 3 bots x 2 scenarios x 4 games into 72 tasks with distinct keys', () => {
    const tasks = expandTasks(spec());
    expect(tasks).toHaveLength(72); // 2 scenarios x (3 own pairs + 3 mixed pairs x 2 side assignments) x 4 games
    expect(new Set(tasks.map((t) => taskKey(t))).size).toBe(72);
  });

  it('is deterministic: the same spec gives the same tasks in the same order', () => {
    expect(expandTasks(spec())).toEqual(expandTasks(spec()));
  });

  it('plays each seed once plain and once mirrored, for k < games / 2', () => {
    const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random'], games: 4 }));
    expect(tasks.map((t) => [t.seed, t.mirror])).toEqual([
      ['m-0', false],
      ['m-0', true],
      ['m-1', false],
      ['m-1', true],
    ]);
  });

  it('gives a mixed pair both side assignments, in scenario side order', () => {
    const scenario = scenarioById('sk-s7')!;
    const [a, b] = [scenario.sides[0]!.side, scenario.sides[1]!.side];
    const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random', 'pass'], games: 2 }));
    const mixed = tasks.filter((t) => t.bots[a] !== t.bots[b]);
    // The first listed bot takes the first side first.
    expect(mixed.map((t) => [t.bots[a], t.bots[b]])).toEqual([
      ['random', 'pass'],
      ['random', 'pass'],
      ['pass', 'random'],
      ['pass', 'random'],
    ]);
    const assignments = new Set(mixed.map((t) => `${t.bots[a]}/${t.bots[b]}`));
    expect(assignments).toEqual(new Set(['random/pass', 'pass/random']));
    // One own pair per bot, with a single side assignment.
    expect(tasks.filter((t) => t.bots[a] === t.bots[b])).toHaveLength(2 * 2);
  });

  it('carries the balance patches and the los mode into every task', () => {
    const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random'], games: 2, los: 'pixel', balance: [] }));
    expect(tasks.every((t) => t.los === 'pixel' && t.balance.length === 0)).toBe(true);
  });

  it('rejects an odd number of games', () => {
    expect(() => expandTasks(spec({ games: 3 }))).toThrow(/even/);
  });

  it('rejects an unknown bot id instead of silently playing the random bot', () => {
    expect(() => expandTasks(spec({ bots: ['random', 'no-such-bot'] }))).toThrow('unknown bot "no-such-bot"');
  });

  it('lets remote bot ids through (the caller resolves them)', () => {
    expect(() => expandTasks(spec({ scenarios: ['sk-s7'], bots: ['remote:http://localhost:1'], games: 2 }))).not.toThrow();
  });

  it('plays a remote bot only where its resolved runtime supports the side', () => {
    const url = 'remote:http://127.0.0.1:1/picky';
    const s7 = scenarioById('sk-s7')!;
    const none: BotRuntime = { ...randomBot, supports: () => false };
    const firstSideOnly: BotRuntime = { ...randomBot, supports: (_s, side) => side === s7.sides[0]!.side };
    const plan = (runtimes: Record<string, BotRuntime>) => expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random', url], games: 2, runtimes }));
    const withBot = (tasks: ReturnType<typeof plan>) => tasks.filter((t) => Object.values(t.bots).includes(url));
    expect(withBot(plan({}))).toHaveLength(6); // unknown runtime: assumed to play every side
    expect(withBot(plan({ [url]: none }))).toHaveLength(0);
    // Only the assignment that puts the remote bot on the first side (against random) survives: 1 seed, plain and mirrored.
    const first = withBot(plan({ [url]: firstSideOnly }));
    expect(first).toHaveLength(2);
    expect(first.every((t) => t.bots[s7.sides[0]!.side] === url)).toBe(true);
  });

  it('takes fingerprints for the keys that `pending` skips', () => {
    const url = 'remote:http://127.0.0.1:1/x';
    const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random', url], games: 2 }));
    const prints = { random: 'random@1#h', [url]: 'remote:x@1#h' };
    const done = new Set([taskKey(tasks[0]!, prints)]);
    expect(pending(tasks, done, prints)).toHaveLength(tasks.length - 1);
    expect(() => pending(tasks, done)).toThrow(/fingerprint for remote bot/);
  });

  it('rejects an unknown scenario id', () => {
    expect(() => expandTasks(spec({ scenarios: ['nope-1'] }))).toThrow('unknown scenario "nope-1"');
  });

  it('skips bots that do not support a side', () => {
    const picky: BotRuntime = { ...randomBot, id: 'picky', supports: (_s, side) => side === scenarioById('sk-s7')!.sides[0]!.side };
    BOTS['picky'] = picky;
    try {
      const scenario = scenarioById('sk-s7')!;
      const [a, b] = [scenario.sides[0]!.side, scenario.sides[1]!.side];
      const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random', 'picky'], games: 2 }));
      // picky cannot sit on the second side: no (picky, picky) and no (random, picky) tasks.
      expect(tasks.some((t) => t.bots[b] === 'picky')).toBe(false);
      expect(tasks.some((t) => t.bots[a] === 'picky' && t.bots[b] === 'random')).toBe(true);
    } finally {
      delete BOTS['picky'];
    }
  });
});

describe('scenario sets', () => {
  it('ALL_STARTER_KIT lists the 27 playable starter-kit scenarios', () => {
    expect(ALL_STARTER_KIT).toHaveLength(27);
    expect(new Set(ALL_STARTER_KIT).size).toBe(27);
  });

  it('R1_SCENARIOS all exist and are part of ALL_STARTER_KIT', () => {
    for (const id of R1_SCENARIOS) {
      expect(scenarioById(id), id).toBeDefined();
      expect(ALL_STARTER_KIT, id).toContain(id);
    }
    expect(R1_SCENARIOS).toHaveLength(10);
  });
});

describe('pending', () => {
  it('drops the tasks whose key is done', () => {
    const tasks = expandTasks(spec({ scenarios: ['sk-s7'], bots: ['random'], games: 4 }));
    const done = new Set([taskKey(tasks[0]!), taskKey(tasks[2]!)]);
    expect(pending(tasks, done)).toEqual([tasks[1], tasks[3]]);
    expect(pending(tasks, new Set())).toEqual(tasks);
  });
});

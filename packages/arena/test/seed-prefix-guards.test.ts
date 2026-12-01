import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, type CliIo } from '../src/cli';
import { PREFIX_COMMANDS, R4_PREFIX_OWNERS, R5_PREFIX_OWNERS, IMITATION_COMMAND_PREFIX, assertImitationPrefix, assertPrefixOwnedBy, assertValuePhasePrefix, type PrefixCommand } from '../src/seedPrefixes';
import { runCalibration } from '../src/tune/calibrateRun';
import { defaultEvalConfig, loadConfig } from '../src/tune/config';
import { loadSpace } from '../src/tune/space';
import { assertSeedPrefix } from '../src/validate/plan';
import { assertFixesSeedPrefix } from '../src/validate/fixes-plan';
import { assertSearchSeedPrefix } from '../src/validate/search-plan';
import { entry } from './fixtures/validation-history';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'r4-prefix-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const R4 = ['r4trn', 'r4sel', 'r4acc'] as const;
/** The seed prefixes of every earlier phase and baseline, as an example seed each (VEX-001). */
const EARLIER = ['tune-g', 'tune-g3', 'cal', 'cal0', 'val', 'valb', 'fixv', 'arena-', 'arena', 'd0', 'd12', 'gate', 'gate-x', 'scal', 'sval'];

function io(): CliIo & { out: string; err: string } {
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
  };
  return o;
}

describe('the ownership table of the R4 seed prefixes', () => {
  it('[VEX-001] r4trn belongs to the generic arena run, r4sel and r4acc to the future validate --mode value', () => {
    expect(R4_PREFIX_OWNERS).toEqual({ r4trn: 'run', r4sel: 'validate-value', r4acc: 'validate-value' });
  });

  it('[VEX-001] table-driven: a command accepts an R4 prefix only when it owns it (and the prefix with a suffix, like r4trn2), every command refuses the other two', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const base of R4) {
        const owned = R4_PREFIX_OWNERS[base] === command;
        for (const prefix of [base, `${base}2`, `${base}-x`]) {
          const attempt = (): void => assertPrefixOwnedBy(prefix, command);
          if (owned) expect(attempt, `${command} ${prefix}`).not.toThrow();
          else expect(attempt, `${command} ${prefix}`).toThrow(new RegExp(`${base}.*(reserved|belongs to)`));
        }
      }
    }
  });

  it('[VEX-001] the existing commands refuse r4sel and r4acc; only arena run takes r4trn; every other existing command refuses all three', () => {
    const existing = PREFIX_COMMANDS.filter((c) => c !== 'validate-value');
    const accepts = (command: PrefixCommand, prefix: string): boolean => {
      try {
        assertPrefixOwnedBy(prefix, command);
        return true;
      } catch {
        return false;
      }
    };
    for (const command of existing) {
      expect(accepts(command, 'r4sel'), `${command} r4sel`).toBe(false);
      expect(accepts(command, 'r4acc'), `${command} r4acc`).toBe(false);
      expect(accepts(command, 'r4trn'), `${command} r4trn`).toBe(command === 'run');
    }
    expect(accepts('validate-value', 'r4trn')).toBe(false);
  });

  it('[VEX-001] prefixes that merely look alike (r4, r4x, r4tr) and the earlier prefixes are no R4 prefixes: every command accepts them', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const prefix of ['r4', 'r4x', 'r4tr', 'xr4trn', ...EARLIER]) expect(() => assertPrefixOwnedBy(prefix, command), `${command} ${prefix}`).not.toThrow();
    }
  });

  it('[VEX-001] the R4 prefixes are disjoint from every earlier prefix in both directions (none starts with another), compared as the guards compare: startsWith', () => {
    for (const r4 of R4) {
      for (const earlier of EARLIER) {
        expect(r4.startsWith(earlier), `${r4} starts with ${earlier}`).toBe(false);
        expect(earlier.startsWith(r4), `${earlier} starts with ${r4}`).toBe(false);
      }
    }
    for (const a of R4) for (const b of R4) if (a !== b) expect(a.startsWith(b)).toBe(false);
  });
});

describe('the guards of the existing commands', () => {
  it('[VEX-001] the validate prefix check reserves r4trn, r4sel and r4acc (with suffixes); the fixes and search validations refuse them too', () => {
    for (const base of R4) {
      for (const prefix of [base, `${base}7`]) {
        expect(() => assertSeedPrefix(prefix), prefix).toThrow(/reserved/);
        expect(() => assertFixesSeedPrefix(prefix), prefix).toThrow(/prefix/);
        expect(() => assertSearchSeedPrefix(prefix), prefix).toThrow(/prefix/);
      }
    }
  });

  it('[VEX-001] a tune evaluation config (tune and tune-calibrate) refuses an R4 seed prefix and still takes tune-g and others', () => {
    for (const base of R4) expect(() => loadConfig({ seedPrefix: base }), base).toThrow(new RegExp(base));
    expect(() => loadConfig({ seedPrefix: 'tune-g' })).not.toThrow();
    expect(() => loadConfig({ seedPrefix: 'myprefix' })).not.toThrow();
  });
});

describe('the calibration runner (tune-calibrate) builds its seeds from the tag', () => {
  const space = loadSpace({ genes: [{ name: 'wPathExposure', lo: 0, hi: 2, scale: 'linear' }], fixed: {} });
  const RUN = { id: 'run-1', command: 'pnpm arena tune-calibrate', startedAt: '2026-01-01T00:00:00.000Z', git: { commit: 'abc', branch: 'b', dirty: false, diffHash: null }, engineCommit: 'def' };

  it('[VEX-001] runCalibration refuses an R4 tag before it evaluates or writes anything (a stub evaluator: no game is played)', async () => {
    for (const seedTag of R4) {
      const calls: string[] = [];
      const out = join(dir, `cal-${seedTag}`);
      const evaluate = async (_o: unknown, gen: number, cfg: ReturnType<typeof defaultEvalConfig>): Promise<never> => {
        calls.push(cfg.seedPrefix(gen));
        throw new Error('the stub evaluator must not be reached');
      };
      await expect(
        runCalibration({ space, config: { ...defaultEvalConfig(), train: ['sk-s7'] }, outDir: out, repeats: 1, seedTag }, { evaluate, coreSeconds: () => 1, now: () => 0, run: RUN }),
        seedTag,
      ).rejects.toThrow(/reserved/);
      expect(calls, seedTag).toEqual([]);
      expect(existsSync(out), seedTag).toBe(false);
    }
  });
});

describe('the command line: refused with a usage error before any game, any pool and any write', () => {
  const runArgs = (prefix: string): string[] => ['run', '--bots', 'pass,heuristic2', '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix', prefix];

  it('[VEX-001] arena run refuses r4sel and r4acc (exit 2, nothing written); the bots are a missing model, so that a missing guard fails on another message and can never reach the task expansion', async () => {
    const spec = `mcts2+${Buffer.from(JSON.stringify({ value: join(dir, 'missing-model.json') }), 'utf8').toString('base64url')}`;
    for (const prefix of ['r4sel', 'r4acc', 'r4sel2']) {
      const c = io();
      const args = ['run', '--bots', `pass,${spec}`, '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix', prefix];
      expect(await main(args, c), prefix).toBe(2);
      expect(c.err, prefix).toMatch(/reserved/);
      expect(c.err, prefix).toContain(prefix);
      expect(c.err, prefix).not.toContain('missing-model');
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
  });

  it('[VEX-001] arena tune-calibrate refuses an R4 --seed-tag (exit 2, nothing written); the inputs do not exist, so that a missing guard fails on another message and nothing can be played', async () => {
    for (const tag of [...R4, 'r4sel2']) {
      const c = io();
      const args = ['tune-calibrate', '--space', join(dir, 'no-space.json'), '--config', join(dir, 'no-config.json'), '--out', join(dir, 'cal-out'), '--seed-tag', tag];
      expect(await main(args, c), tag).toBe(2);
      expect(c.err, tag).toMatch(/reserved/);
      expect(c.err, tag).toContain(tag);
      expect(existsSync(join(dir, 'cal-out')), tag).toBe(false);
    }
    const c = io();
    expect(await main(['tune-calibrate', '--space', join(dir, 'no-space.json'), '--config', join(dir, 'no-config.json'), '--out', join(dir, 'cal-out'), '--seed-tag', 'cal'], c)).toBe(2);
    expect(c.err).not.toMatch(/reserved/); // the ordinary tag passes the guard and fails on the missing inputs
  });

  it('[VEX-001] arena run accepts r4trn: the guard lets it through (the run then stops at a bad model path, still before any pool)', async () => {
    const missing = join(dir, 'missing-model.json');
    const spec = `mcts2+${Buffer.from(JSON.stringify({ value: missing }), 'utf8').toString('base64url')}`;
    for (const prefix of ['r4trn', 'r4trn2']) {
      const c = io();
      const args = ['run', '--bots', `pass,${spec}`, '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix', prefix];
      expect(await main(args, c), prefix).toBe(2);
      expect(c.err, prefix).toContain(missing);
      expect(c.err, prefix).not.toMatch(/seed prefix/);
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
  });

  it('[VEX-001] arena validate (attacker, fixes, search) refuses all three R4 prefixes, also in the plan-only forms', async () => {
    const config = join(dir, 'r3-search.json');
    writeFileSync(config, JSON.stringify({ primaryBudget: 32, grid: [8, 32, 128], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }, maxP90CoreSeconds: 300, enginePin: 'a'.repeat(40), seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false }));
    const out = join(dir, 'vout');
    const history = join(dir, 'history.jsonl');
    writeFileSync(history, [entry(0, 0, 0.48, {}, { probe: 'default' }), entry(1, 0, 0.55, { wKill: 2 })].map((e) => JSON.stringify(e)).join('\n') + '\n');
    const space = new URL('../../../experiments/tune/stageA.space.json', import.meta.url).pathname;
    for (const prefix of R4) {
      const forms: string[][] = [
        ['validate', '--mode', 'fixes', '--plan', '--out', out, '--seed-prefix', prefix],
        ['validate', '--mode', 'search', '--plan-only', '--out', out, '--config', config, '--seed-prefix', prefix],
        ['validate', '--plan', '--candidates', history, '--space', space, '--out', out, '--seed-prefix', prefix],
      ];
      for (const args of forms) {
        const c = io();
        expect(await main(args, c), args.join(' ')).toBe(2);
        expect(c.err, args.join(' ')).toMatch(/prefix/);
      }
    }
    expect(existsSync(out)).toBe(false);
  });
});

// ---- R5 (imitation): r5trn and r5acc [IME-001] ----

const R5 = ['r5trn', 'r5acc', 'r5cost'] as const;
/** Every prefix that another command owns, as an example seed each: refused by both imitation commands. */
const OTHERS = [...R4, 'r4trn2', 'sval', 'sval-3', 'tune-g', 'cal', 'val', 'valb', 'fixv', 'arena', 'arena-', 'd0', 'd12', 'gate', 'scal', 'myprefix'];
const accepts = (prefix: string, command: PrefixCommand): boolean => {
  try {
    assertPrefixOwnedBy(prefix, command);
    return true;
  } catch {
    return false;
  }
};

describe('the ownership table of the R5 seed prefixes', () => {
  it('[IME-001] r5trn belongs to the imitation data play command and the generic arena run, r5acc to the imitation validation only', () => {
    expect(R5_PREFIX_OWNERS).toEqual({ r5trn: ['run', 'imitation-play'], r5acc: ['validate-imitation'], r5cost: ['imitation-cost'] });
    expect(IMITATION_COMMAND_PREFIX).toEqual({ 'imitation-play': 'r5trn', 'imitation-cost': 'r5cost', 'validate-imitation': 'r5acc' });
  });

  it('[IME-001] table-driven: a command accepts an R5 prefix (and with a suffix) only when it owns it; every other command refuses it', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const base of R5) {
        const owned = R5_PREFIX_OWNERS[base]!.includes(command);
        for (const prefix of [base, `${base}2`, `${base}-x`]) {
          const attempt = (): void => assertPrefixOwnedBy(prefix, command);
          if (owned) expect(attempt, `${command} ${prefix}`).not.toThrow();
          else expect(attempt, `${command} ${prefix}`).toThrow(new RegExp(`${base}.*(reserved|belongs to)`));
        }
      }
    }
  });

  it('[IME-001] the pre-existing commands refuse r5acc, and only arena run takes r5trn; the R4 ownership is unchanged', () => {
    for (const command of PREFIX_COMMANDS.filter((c) => c !== 'imitation-play' && c !== 'validate-imitation' && c !== 'imitation-cost')) {
      expect(accepts('r5acc', command), `${command} r5acc`).toBe(false);
      expect(accepts('r5cost', command), `${command} r5cost`).toBe(false);
      expect(accepts('r5trn', command), `${command} r5trn`).toBe(command === 'run');
    }
    expect(accepts('r4trn', 'imitation-play')).toBe(false);
    expect(accepts('r4sel', 'validate-imitation')).toBe(false);
    expect(accepts('r4trn', 'run')).toBe(true);
    expect(accepts('r4acc', 'validate-value')).toBe(true);
  });

  it('[IME-001] look-alikes (r5, r5x, r5tr, xr5trn) and the earlier prefixes are no R5 prefixes for assertPrefixOwnedBy', () => {
    for (const command of PREFIX_COMMANDS) for (const prefix of ['r5', 'r5x', 'r5tr', 'r5ac', 'xr5trn', ...EARLIER]) expect(accepts(prefix, command), `${command} ${prefix}`).toBe(true);
  });

  it('[IME-001] the R5 prefixes are disjoint from every earlier prefix and from the R4 ones in both directions (startsWith), and from each other', () => {
    for (const r5 of R5) {
      for (const other of [...EARLIER, ...R4]) {
        expect(r5.startsWith(other), `${r5} starts with ${other}`).toBe(false);
        expect(other.startsWith(r5), `${other} starts with ${r5}`).toBe(false);
      }
    }
    expect('r5trn'.startsWith('r5acc') || 'r5acc'.startsWith('r5trn')).toBe(false);
  });
});

describe('the guards of the imitation commands', () => {
  it('[IME-001] imitation-play takes r5trn* and nothing else: r5acc, sval, r4trn, r4sel, r4acc and every other owned prefix are refused', () => {
    for (const prefix of ['r5trn', 'r5trn2', 'r5trn-x']) expect(() => assertImitationPrefix(prefix, 'imitation-play'), prefix).not.toThrow();
    for (const prefix of ['r5acc', 'r5acc2', ...OTHERS, '']) expect(() => assertImitationPrefix(prefix, 'imitation-play'), prefix).toThrow(/prefix/);
  });

  it('[IME-001] validate-imitation takes r5acc* and nothing else: r5trn, sval, r4trn, r4sel, r4acc and every other owned prefix are refused', () => {
    for (const prefix of ['r5acc', 'r5acc2', 'r5acc-x']) expect(() => assertImitationPrefix(prefix, 'validate-imitation'), prefix).not.toThrow();
    for (const prefix of ['r5trn', 'r5trn2', ...OTHERS, '']) expect(() => assertImitationPrefix(prefix, 'validate-imitation'), prefix).toThrow(/prefix/);
  });

  it('[IME-003] imitation-cost takes r5cost* and nothing else: r5trn, r5acc, sval, r4trn, r4sel, r4acc, scal and every other owned prefix are refused', () => {
    for (const prefix of ['r5cost', 'r5cost2', 'r5cost-x']) expect(() => assertImitationPrefix(prefix, 'imitation-cost'), prefix).not.toThrow();
    for (const prefix of ['r5trn', 'r5acc', 'r5acc2', ...OTHERS, '']) expect(() => assertImitationPrefix(prefix, 'imitation-cost'), prefix).toThrow(/r5cost/);
    expect(() => assertImitationPrefix('r5cost-3', 'imitation-play')).toThrow(/r5cost-3.*r5trn/);
    expect(() => assertImitationPrefix('r5cost-3', 'validate-imitation')).toThrow(/r5cost-3.*r5acc/);
  });

  it('[IME-001] the refusal names the offending prefix and the family the command takes', () => {
    expect(() => assertImitationPrefix('sval-3', 'imitation-play')).toThrow(/sval-3.*r5trn/);
    expect(() => assertImitationPrefix('r5trn-3', 'validate-imitation')).toThrow(/r5trn-3.*r5acc/);
    expect(() => assertImitationPrefix('r5acc-3', 'imitation-play')).toThrow(/r5acc-3.*r5trn/);
    expect(() => assertImitationPrefix('r4acc-3', 'validate-imitation')).toThrow(/r4acc-3.*r5acc/);
  });
});

describe('the guards of the existing commands refuse the R5 prefixes', () => {
  it('[IME-001] the validate prefix check reserves r5trn and r5acc (with suffixes); the fixes and search validations refuse them too', () => {
    for (const base of R5) {
      for (const prefix of [base, `${base}7`]) {
        expect(() => assertSeedPrefix(prefix), prefix).toThrow(/reserved/);
        expect(() => assertFixesSeedPrefix(prefix), prefix).toThrow(/prefix/);
        expect(() => assertSearchSeedPrefix(prefix), prefix).toThrow(/prefix/);
      }
    }
  });

  it('[IME-001] both phases of validate --mode value refuse the R5 prefixes', () => {
    for (const prefix of R5) for (const phase of ['select', 'accept'] as const) expect(() => assertValuePhasePrefix(prefix, phase), `${phase} ${prefix}`).toThrow(/reserved/);
  });

  it('[IME-001] a tune evaluation config refuses an R5 seed prefix and still takes tune-g', () => {
    for (const base of R5) expect(() => loadConfig({ seedPrefix: base }), base).toThrow(new RegExp(base));
    expect(() => loadConfig({ seedPrefix: 'tune-g' })).not.toThrow();
  });

  it('[IME-001] runCalibration refuses an R5 tag before it evaluates or writes anything', async () => {
    const space = loadSpace({ genes: [{ name: 'wPathExposure', lo: 0, hi: 2, scale: 'linear' }], fixed: {} });
    const RUN = { id: 'run-1', command: 'pnpm arena tune-calibrate', startedAt: '2026-01-01T00:00:00.000Z', git: { commit: 'abc', branch: 'b', dirty: false, diffHash: null }, engineCommit: 'def' };
    for (const seedTag of R5) {
      const out = join(dir, `cal-${seedTag}`);
      const evaluate = async (): Promise<never> => {
        throw new Error('the stub evaluator must not be reached');
      };
      await expect(
        runCalibration({ space, config: { ...defaultEvalConfig(), train: ['sk-s7'] }, outDir: out, repeats: 1, seedTag }, { evaluate, coreSeconds: () => 1, now: () => 0, run: RUN }),
        seedTag,
      ).rejects.toThrow(/reserved/);
      expect(existsSync(out), seedTag).toBe(false);
    }
  });
});

describe('the command line and the R5 prefixes', () => {
  it('[IME-001] arena run refuses r5acc (exit 2, nothing written, before the bots are touched) and lets r5trn through to the next check', async () => {
    const missing = join(dir, 'missing-model.json');
    const spec = `mcts2+${Buffer.from(JSON.stringify({ value: missing }), 'utf8').toString('base64url')}`;
    const base = ['run', '--bots', `pass,${spec}`, '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix'];
    for (const prefix of ['r5acc', 'r5acc2']) {
      const c = io();
      expect(await main([...base, prefix], c), prefix).toBe(2);
      expect(c.err, prefix).toMatch(/reserved/);
      expect(c.err, prefix).toContain(prefix);
      expect(c.err, prefix).not.toContain('missing-model');
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
    for (const prefix of ['r5trn', 'r5trn2']) {
      const c = io();
      expect(await main([...base, prefix], c), prefix).toBe(2);
      expect(c.err, prefix).toContain(missing);
      expect(c.err, prefix).not.toMatch(/seed prefix/);
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
  });

  it('[IME-001] arena tune-calibrate refuses an R5 --seed-tag (exit 2, nothing written)', async () => {
    for (const tag of R5) {
      const c = io();
      const args = ['tune-calibrate', '--space', join(dir, 'no-space.json'), '--config', join(dir, 'no-config.json'), '--out', join(dir, 'cal-out'), '--seed-tag', tag];
      expect(await main(args, c), tag).toBe(2);
      expect(c.err, tag).toMatch(/reserved/);
      expect(existsSync(join(dir, 'cal-out')), tag).toBe(false);
    }
  });

  it('[IME-001] arena validate (attacker, fixes, search) refuses both R5 prefixes, also in the plan-only forms', async () => {
    const config = join(dir, 'r3-search.json');
    writeFileSync(config, JSON.stringify({ primaryBudget: 32, grid: [8, 32, 128], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210, 128: 900 }, maxP90CoreSeconds: 300, enginePin: 'a'.repeat(40), seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false }));
    const out = join(dir, 'vout');
    const history = join(dir, 'history.jsonl');
    writeFileSync(history, [entry(0, 0, 0.48, {}, { probe: 'default' }), entry(1, 0, 0.55, { wKill: 2 })].map((e) => JSON.stringify(e)).join('\n') + '\n');
    const space = new URL('../../../experiments/tune/stageA.space.json', import.meta.url).pathname;
    for (const prefix of R5) {
      const forms: string[][] = [
        ['validate', '--mode', 'fixes', '--plan', '--out', out, '--seed-prefix', prefix],
        ['validate', '--mode', 'search', '--plan-only', '--out', out, '--config', config, '--seed-prefix', prefix],
        ['validate', '--plan', '--candidates', history, '--space', space, '--out', out, '--seed-prefix', prefix],
      ];
      for (const args of forms) {
        const c = io();
        expect(await main(args, c), args.join(' ')).toBe(2);
        expect(c.err, args.join(' ')).toMatch(/prefix/);
      }
    }
    expect(existsSync(out)).toBe(false);
  });
});

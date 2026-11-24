import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, type CliIo } from '../src/cli';
import { PREFIX_COMMANDS, R4_PREFIX_OWNERS, assertPrefixOwnedBy, type PrefixCommand } from '../src/seedPrefixes';
import { loadConfig } from '../src/tune/config';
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

describe('the command line: refused with a usage error before any game, any pool and any write', () => {
  const runArgs = (prefix: string): string[] => ['run', '--bots', 'pass,heuristic2', '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix', prefix];

  it('[VEX-001] arena run refuses r4sel and r4acc (exit 2, nothing written)', async () => {
    for (const prefix of ['r4sel', 'r4acc', 'r4sel2']) {
      const c = io();
      expect(await main(runArgs(prefix), c), prefix).toBe(2);
      expect(c.err, prefix).toMatch(new RegExp(prefix.slice(0, 5)));
      expect(c.err, prefix).toMatch(/validate --mode value|reserved|belongs/);
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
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

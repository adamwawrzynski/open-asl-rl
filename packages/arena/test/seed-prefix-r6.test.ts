import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, type CliIo } from '../src/cli';
import {
  IMITATION_COMMAND_PREFIX,
  PREFIX_COMMANDS,
  R4_PREFIX_OWNERS,
  R5B_PREFIX_OWNERS,
  R5_PREFIX_OWNERS,
  R6_PREFIX_OWNERS,
  assertImitationPrefix,
  assertPpoPrefix,
  assertPrefixOwnedBy,
  assertValuePhasePrefix,
  type PrefixCommand,
} from '../src/seedPrefixes';
import { assertSeedPrefix } from '../src/validate/plan';

/**
 * [PPO-003] [PPO-005] The R6 (PPO) seed families: `r6trn` (rollouts), `r6sel` (selection), `r6acc` (acceptance). Each has its owner(s); every other command
 * refuses it (`assertPrefixOwnedBy`), the generic `arena run` is NOT an owner of `r6trn`, and the rollout takes `r6trn*` only.
 */

const R6 = ['r6trn', 'r6sel', 'r6acc'] as const;
const EARLIER = ['tune-g', 'cal', 'val', 'valb', 'fixv', 'arena', 'd0', 'gate', 'scal', 'sval', 'r4trn', 'r4sel', 'r4acc', 'r5trn', 'r5cost', 'r5acc', 'r5bacc'];

const accepts = (prefix: string, command: PrefixCommand): boolean => {
  try {
    assertPrefixOwnedBy(prefix, command);
    return true;
  } catch {
    return false;
  }
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'r6-prefix-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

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

describe('the ownership table of the R6 seed prefixes', () => {
  it('[PPO-005] r6trn belongs to ppo-rollout and ppo-train, r6sel to ppo-select, r6acc to validate-ppo; the earlier tables are unchanged', () => {
    expect(R6_PREFIX_OWNERS).toEqual({ r6trn: ['ppo-rollout', 'ppo-train'], r6sel: ['ppo-select'], r6acc: ['validate-ppo'] });
    expect(R4_PREFIX_OWNERS).toEqual({ r4trn: 'run', r4sel: 'validate-value', r4acc: 'validate-value' });
    expect(R5_PREFIX_OWNERS).toEqual({ r5trn: ['run', 'imitation-play'], r5acc: ['validate-imitation'], r5cost: ['imitation-cost'] });
    expect(R5B_PREFIX_OWNERS).toEqual({ r5bacc: ['validate-imitation'] });
    expect(IMITATION_COMMAND_PREFIX).toEqual({ 'imitation-play': 'r5trn', 'imitation-cost': 'r5cost', 'validate-imitation': 'r5acc' });
    for (const c of ['ppo-rollout', 'ppo-train', 'ppo-select', 'validate-ppo'] as const) expect(PREFIX_COMMANDS as readonly string[]).toContain(c);
  });

  it('[PPO-005] table-driven: a command accepts an R6 prefix (with a suffix too) only when it owns it, every other command refuses it', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const base of R6) {
        const owned = R6_PREFIX_OWNERS[base]!.includes(command);
        for (const prefix of [base, `${base}2`, `${base}-pilot`, `${base}-x`]) {
          const attempt = (): void => assertPrefixOwnedBy(prefix, command);
          if (owned) expect(attempt, `${command} ${prefix}`).not.toThrow();
          else expect(attempt, `${command} ${prefix}`).toThrow(new RegExp(`${base}.*(reserved|belongs to)`));
        }
      }
    }
  });

  it('[PPO-005] the generic run is not an owner of r6trn; the earlier ownership (r4trn and r5trn of run) is unchanged and no new command takes an earlier family', () => {
    expect(accepts('r6trn-1', 'run')).toBe(false);
    expect(accepts('r4trn', 'run')).toBe(true);
    expect(accepts('r5trn', 'run')).toBe(true);
    for (const command of ['ppo-rollout', 'ppo-train', 'ppo-select', 'validate-ppo'] as const) {
      for (const prefix of ['r4trn', 'r4sel', 'r4acc', 'r5trn', 'r5acc', 'r5cost', 'r5bacc']) expect(accepts(prefix, command), `${command} ${prefix}`).toBe(false);
    }
  });

  it('[PPO-005] look-alikes (r6, r6x, r6tr, xr6trn) and the earlier prefixes are no R6 prefixes', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const prefix of ['r6', 'r6x', 'r6tr', 'r6ac', 'xr6trn', 'tune-g', 'cal', 'val', 'valb', 'fixv', 'arena', 'd0', 'gate', 'scal', 'sval']) {
        expect(accepts(prefix, command), `${command} ${prefix}`).toBe(true);
      }
    }
  });

  it('[PPO-005] the R6 prefixes are disjoint from every earlier prefix and from each other in both directions (startsWith)', () => {
    for (const r6 of R6) {
      for (const other of EARLIER) {
        expect(r6.startsWith(other), `${r6} starts with ${other}`).toBe(false);
        expect(other.startsWith(r6), `${other} starts with ${r6}`).toBe(false);
      }
      for (const other of R6) if (other !== r6) expect(r6.startsWith(other)).toBe(false);
    }
  });
});

describe('the guards that refuse r6* outside their owners', () => {
  it('[PPO-005] the generic validate prefix check, the value phases and the imitation commands refuse every R6 prefix', () => {
    for (const prefix of ['r6trn', 'r6trn-1', 'r6sel', 'r6sel-2', 'r6acc', 'r6acc-3']) {
      expect(() => assertSeedPrefix(prefix), prefix).toThrow(/reserved \(r6/);
      expect(() => assertValuePhasePrefix(prefix, 'select'), prefix).toThrow(/r6/);
      expect(() => assertValuePhasePrefix(prefix, 'accept'), prefix).toThrow(/r6/);
      expect(() => assertImitationPrefix(prefix, 'imitation-play'), prefix).toThrow();
      expect(() => assertImitationPrefix(prefix, 'imitation-cost'), prefix).toThrow();
      expect(() => assertImitationPrefix(prefix, 'validate-imitation'), prefix).toThrow();
    }
  });

  it('[PPO-005] arena run refuses r6trn, r6sel and r6acc (exit 2, nothing written)', async () => {
    for (const prefix of ['r6trn', 'r6trn-1', 'r6sel', 'r6acc']) {
      const c = io();
      const args = ['run', '--bots', 'pass,random', '--scenarios', 'sk-s7', '--games', '2', '--out', join(dir, 'out'), '--seed-prefix', prefix];
      expect(await main(args, c), prefix).toBe(2);
      expect(c.err, prefix).toMatch(/reserved/);
      expect(existsSync(join(dir, 'out')), prefix).toBe(false);
    }
  });
});

describe('the guard of the PPO commands', () => {
  it('[PPO-003] the rollout and the training driver take r6trn* only (r6trn-pilot-<k> included); every other family and prefix is refused', () => {
    for (const command of ['ppo-rollout', 'ppo-train'] as const) {
      for (const prefix of ['r6trn', 'r6trn-1', 'r6trn2', 'r6trn-pilot']) expect(() => assertPpoPrefix(prefix, command), `${command} ${prefix}`).not.toThrow();
      for (const prefix of ['r6acc-x', 'r6sel-x', 'r5acc-x', 'r5trn', 'r4trn', 'foo', 'arena', 'sval', '', 'r6', 'xr6trn']) {
        expect(() => assertPpoPrefix(prefix, command), `${command} ${prefix}`).toThrow(/r6trn/);
      }
    }
  });

  it('[PPO-005] the selection takes r6sel* only and the acceptance r6acc* only', () => {
    expect(() => assertPpoPrefix('r6sel-1', 'ppo-select')).not.toThrow();
    expect(() => assertPpoPrefix('r6acc-1', 'validate-ppo')).not.toThrow();
    for (const prefix of ['r6trn-1', 'r6acc-1', 'foo']) expect(() => assertPpoPrefix(prefix, 'ppo-select'), prefix).toThrow(/r6sel/);
    for (const prefix of ['r6trn-1', 'r6sel-1', 'foo']) expect(() => assertPpoPrefix(prefix, 'validate-ppo'), prefix).toThrow(/r6acc/);
  });
});

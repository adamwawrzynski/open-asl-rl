import { describe, expect, it } from 'vitest';
import {
  IMITATION_ACCEPT_PREFIXES,
  IMITATION_COMMAND_PREFIX,
  PREFIX_COMMANDS,
  R4_PREFIX_OWNERS,
  R5B_PREFIX_OWNERS,
  R5_PREFIX_OWNERS,
  assertImitationPrefix,
  assertPrefixOwnedBy,
  assertValuePhasePrefix,
} from '../src/seedPrefixes';
import { assertSeedPrefix } from '../src/validate/plan';

/**
 * [IMF-005] `r5bacc-` is a FOURTH seed family next to the three of IME-001 (`r5trn-`, `r5cost`, `r5acc-`): the acceptance of the schema 2 student plays it, the
 * experiment configuration names it as its acceptance prefix, and every other command refuses it. The R5 tables are unchanged.
 */

const OTHERS = ['sval', 'scal', 'gate', 'tune-g1', 'cal', 'val', 'valb', 'fixv', 'arena', 'd0', 'r4trn', 'r4sel', 'r4acc'];

describe('[IMF-005] the fourth seed family r5bacc', () => {
  it('[IMF-005] belongs to the imitation validation only; the R5 and R4 owner tables and the command prefixes of R5 are unchanged', () => {
    expect(R5B_PREFIX_OWNERS).toEqual({ r5bacc: ['validate-imitation'] });
    expect(R5_PREFIX_OWNERS).toEqual({ r5trn: ['run', 'imitation-play'], r5acc: ['validate-imitation'], r5cost: ['imitation-cost'] });
    expect(R4_PREFIX_OWNERS).toEqual({ r4trn: 'run', r4sel: 'validate-value', r4acc: 'validate-value' });
    expect(IMITATION_COMMAND_PREFIX).toEqual({ 'imitation-play': 'r5trn', 'imitation-cost': 'r5cost', 'validate-imitation': 'r5acc' });
    expect([...IMITATION_ACCEPT_PREFIXES]).toEqual(['r5acc', 'r5bacc']);
  });

  it('[IMF-005] is disjoint from the three families of R5 and none of them starts with another (startsWith guards)', () => {
    const family = ['r5trn', 'r5cost', 'r5acc', 'r5bacc'];
    for (const a of family) for (const b of family) if (a !== b) expect(a.startsWith(b), `${a} starts with ${b}`).toBe(false);
  });

  it('[IMF-005] assertPrefixOwnedBy: every command but the acceptance refuses r5bacc (with a suffix too), the acceptance takes it', () => {
    for (const command of PREFIX_COMMANDS) {
      for (const prefix of ['r5bacc', 'r5bacc-3', 'r5bacc2']) {
        const attempt = (): void => assertPrefixOwnedBy(prefix, command);
        if (command === 'validate-imitation') expect(attempt, `${command} ${prefix}`).not.toThrow();
        else expect(attempt, `${command} ${prefix}`).toThrow(/reserved.*r5bacc.*arena validate --mode imitation/);
      }
    }
  });

  it('[IMF-005] the generic validate prefix check and the value phases refuse it too', () => {
    for (const prefix of ['r5bacc', 'r5bacc-1']) {
      expect(() => assertSeedPrefix(prefix), prefix).toThrow(/reserved \(r5bacc\*\)/);
      expect(() => assertValuePhasePrefix(prefix, 'select'), prefix).toThrow(/r5bacc/);
      expect(() => assertValuePhasePrefix(prefix, 'accept'), prefix).toThrow(/r5bacc/);
    }
  });

  it('[IMF-005] the data play and the cost pass refuse r5bacc, naming their own family', () => {
    for (const prefix of ['r5bacc', 'r5bacc-3']) {
      expect(() => assertImitationPrefix(prefix, 'imitation-play'), prefix).toThrow(/r5bacc.*r5trn/);
      expect(() => assertImitationPrefix(prefix, 'imitation-cost'), prefix).toThrow(/r5bacc.*r5cost/);
    }
  });

  it('[IMF-005] the acceptance with the default (R5) configuration takes r5acc* and refuses r5bacc', () => {
    for (const prefix of ['r5acc', 'r5acc2', 'r5acc-x']) expect(() => assertImitationPrefix(prefix, 'validate-imitation'), prefix).not.toThrow();
    for (const prefix of ['r5bacc', 'r5bacc-1', 'r5trn', 'r5cost', ...OTHERS, '']) expect(() => assertImitationPrefix(prefix, 'validate-imitation'), prefix).toThrow(/r5acc/);
  });

  it('[IMF-005] the acceptance whose configuration names r5bacc takes r5bacc* only: r5acc, r5trn, r5cost, the R4 families and every prefix of another command are refused', () => {
    for (const prefix of ['r5bacc', 'r5bacc2', 'r5bacc-x']) expect(() => assertImitationPrefix(prefix, 'validate-imitation', 'r5bacc'), prefix).not.toThrow();
    for (const prefix of ['r5acc', 'r5acc-1', 'r5trn', 'r5trn-1', 'r5cost', 'r5cost-1', ...OTHERS, 'r5b', 'r5', '']) {
      expect(() => assertImitationPrefix(prefix, 'validate-imitation', 'r5bacc'), prefix).toThrow(/r5bacc/);
    }
    expect(() => assertImitationPrefix('r5acc-1', 'validate-imitation', 'r5bacc')).toThrow(/"r5acc-1".*takes r5bacc\*/);
  });

  it('[IMF-005] the configuration may name one of the two acceptance families only; the acceptance prefix argument does not change the other commands', () => {
    for (const bad of ['r5trn', 'r5cost', 'r5acc2', 'x', '', 'sval']) {
      expect(() => assertImitationPrefix('r5acc', 'validate-imitation', bad), bad).toThrow(/acceptance prefix.*r5acc.*r5bacc/);
    }
    // for the data play and the cost pass the argument is ignored: their family is fixed
    expect(() => assertImitationPrefix('r5trn-1', 'imitation-play', 'r5bacc')).not.toThrow();
    expect(() => assertImitationPrefix('r5bacc-1', 'imitation-play', 'r5bacc')).toThrow(/r5trn/);
    expect(() => assertImitationPrefix('r5cost-1', 'imitation-cost', 'r5bacc')).not.toThrow();
  });
});

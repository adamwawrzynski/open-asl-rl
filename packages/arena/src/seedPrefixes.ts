/**
 * The seed prefixes of the learned-value experiment (R4, VEX-001) and the commands that own them. A seed prefix is the text
 * `<prefix>-<k>` is built on; the guards compare with `startsWith`, like the guards of the earlier phases, so `r4trn2` is an
 * `r4trn` prefix too. `r4trn`, `r4sel` and `r4acc` are disjoint from every earlier prefix (`tune-g*`, `cal*`, `val*`, `valb*`,
 * `fixv*`, `arena-*`, `d<digits>*`, `gate*`, `scal*`, `sval*`) and none starts with another.
 */

/** The commands that take a seed prefix of some kind. */
export const PREFIX_COMMANDS = ['run', 'tune', 'tune-calibrate', 'validate-attacker', 'validate-fixes', 'validate-search', 'validate-value', 'search-calibrate', 'search-gate'] as const;
export type PrefixCommand = (typeof PREFIX_COMMANDS)[number];

const LABELS: Readonly<Record<PrefixCommand, string>> = {
  run: 'arena run',
  tune: 'arena tune',
  'tune-calibrate': 'arena tune-calibrate',
  'validate-attacker': 'arena validate',
  'validate-fixes': 'arena validate --mode fixes',
  'validate-search': 'arena validate --mode search',
  'validate-value': 'arena validate --mode value',
  'search-calibrate': 'arena search-calibrate',
  'search-gate': 'arena search-gate',
};

/**
 * Which command owns which R4 prefix: the only command that accepts it (VEX-001). `r4trn` (training and validation data) is
 * played by the generic `arena run`; `r4sel` (configuration choice) and `r4acc` (acceptance) by `arena validate --mode
 * value`, whose two phases take one each (`assertValuePhasePrefix`).
 */
export const R4_PREFIX_OWNERS: Readonly<Record<string, PrefixCommand>> = Object.freeze({ r4trn: 'run', r4sel: 'validate-value', r4acc: 'validate-value' });

/**
 * Refuses an R4 seed prefix (one that starts with `r4trn`, `r4sel` or `r4acc`) for every command but its owner, and accepts
 * everything else: the prefixes of the other phases are checked by the guards of their own commands.
 */
export function assertPrefixOwnedBy(prefix: string, command: PrefixCommand): void {
  for (const [r4, owner] of Object.entries(R4_PREFIX_OWNERS)) {
    if (!prefix.startsWith(r4) || owner === command) continue;
    throw new Error(`seed prefix "${prefix}" is reserved (${r4}*): it belongs to ${LABELS[owner]}, not to ${LABELS[command]} (VEX-001)`);
  }
}

export type ValuePhase = 'select' | 'accept';

/** The seed prefix of each phase of `arena validate --mode value` (the select phase plays `r4sel`, the accept phase `r4acc`). */
export const VALUE_PHASE_PREFIX: Readonly<Record<ValuePhase, string>> = Object.freeze({ select: 'r4sel', accept: 'r4acc' });

/**
 * The guard of one phase of `arena validate --mode value` (VEX-001): the command owns both `r4sel` and `r4acc`, but the select
 * phase accepts `r4sel*` only and the accept phase `r4acc*` only; every other prefix, the earlier phases' included, is refused.
 */
export function assertValuePhasePrefix(prefix: string, phase: ValuePhase): void {
  const own = VALUE_PHASE_PREFIX[phase];
  const other = phase === 'select' ? 'accept' : 'select';
  if (prefix.startsWith(own)) return assertPrefixOwnedBy(prefix, 'validate-value');
  if (prefix.startsWith(VALUE_PHASE_PREFIX[other])) {
    throw new Error(`seed prefix "${prefix}" belongs to the ${other} phase (${VALUE_PHASE_PREFIX[other]}*), not to the ${phase} phase, which takes ${own}* (VEX-001)`);
  }
  try {
    assertPrefixOwnedBy(prefix, 'validate-value');
  } catch (e) {
    throw new Error(`${(e as Error).message}; the ${phase} phase takes ${own}*`);
  }
  throw new Error(`seed prefix "${prefix}" is not the ${phase} phase's: it must start with ${own} (VEX-001)`);
}

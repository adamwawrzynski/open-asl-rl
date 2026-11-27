/**
 * The seed prefixes of the learned-value experiment (R4, VEX-001) and the commands that own them. A seed prefix is the text
 * `<prefix>-<k>` is built on; the guards compare with `startsWith`, like the guards of the earlier phases, so `r4trn2` is an
 * `r4trn` prefix too. `r4trn`, `r4sel` and `r4acc` are disjoint from every earlier prefix (`tune-g*`, `cal*`, `val*`, `valb*`,
 * `fixv*`, `arena-*`, `d<digits>*`, `gate*`, `scal*`, `sval*`) and none starts with another. The R5 prefixes `r5trn` and `r5acc`
 * (IME-001) are disjoint from those and from the R4 ones.
 *
 * R5b (IMF-005) adds a FOURTH imitation seed family next to the three of IME-001 (`r5trn`, `r5cost`, `r5acc`): `r5bacc`, the acceptance prefix of the
 * schema 2 student. It is disjoint from the other three (none starts with another) and has ONE owner: `arena validate --mode imitation`, which takes
 * `r5acc*` or `r5bacc*` according to the acceptance prefix its experiment configuration names (`acceptSeedPrefix`, default `r5acc`, so the R5 configuration
 * works unchanged) and refuses the other one; every other command refuses `r5bacc*` (`assertPrefixOwnedBy`) and the acceptance refuses `r5trn`, `r5cost`,
 * the R4 families and every prefix owned by another command (`assertImitationPrefix`).
 *
 * R6 (PPO-005) adds THREE families, all together: `r6trn` (the rollouts and the training loop: `arena ppo-rollout`, `arena ppo-train`; the pilot seeds `r6trn-pilot-<k>-<i>` are
 * plain `r6trn` seeds), `r6sel` (the selection evaluation: `arena ppo-select`) and `r6acc` (the acceptance: `arena validate --mode ppo`, command `validate-ppo`). They are disjoint from every
 * earlier prefix and none starts with another. Unlike `r4trn` and `r5trn` the generic `arena run` is NOT an owner of `r6trn`: every command but the owners refuses `r6*`
 * (`assertPrefixOwnedBy`, and the reserved list of the generic validation), and each PPO command takes its own family only (`assertPpoPrefix`). The commands `ppo-train`, `ppo-select` and
 * `validate-ppo` do not exist yet: only their ownership entries do.
 */

/** The commands that take a seed prefix of some kind. */
export const PREFIX_COMMANDS = ['run', 'tune', 'tune-calibrate', 'validate-attacker', 'validate-fixes', 'validate-search', 'validate-value', 'search-calibrate', 'search-gate', 'imitation-play', 'imitation-cost', 'validate-imitation', 'ppo-rollout', 'ppo-train', 'ppo-select', 'validate-ppo'] as const;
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
  'imitation-play': 'arena imitation-play',
  'imitation-cost': 'arena imitation-cost',
  'validate-imitation': 'arena validate --mode imitation',
  'ppo-rollout': 'arena ppo-rollout',
  'ppo-train': 'arena ppo-train',
  'ppo-select': 'arena ppo-select',
  'validate-ppo': 'arena validate --mode ppo',
};

/**
 * Which command owns which R4 prefix: the only command that accepts it (VEX-001). `r4trn` (training and validation data) is
 * played by the generic `arena run`; `r4sel` (configuration choice) and `r4acc` (acceptance) by `arena validate --mode
 * value`, whose two phases take one each (`assertValuePhasePrefix`).
 */
export const R4_PREFIX_OWNERS: Readonly<Record<string, PrefixCommand>> = Object.freeze({ r4trn: 'run', r4sel: 'validate-value', r4acc: 'validate-value' });

/**
 * Which commands own which R5 prefix (IME-001): `r5trn` (the imitation training games) is played by the data-play command
 * `arena imitation-play` and, like `r4trn`, by the generic `arena run`; `r5acc` (the acceptance run) only by `arena validate
 * --mode imitation`; `r5cost` (the games of the cost pass, IME-003) only by `arena imitation-cost`. `r5trn` and `r5acc` are disjoint from every earlier prefix, the R4 ones included.
 */
export const R5_PREFIX_OWNERS: Readonly<Record<string, readonly PrefixCommand[]>> = Object.freeze({ r5trn: ['run', 'imitation-play'], r5acc: ['validate-imitation'], r5cost: ['imitation-cost'] });

/**
 * The R5b family (IMF-005), kept apart from `R5_PREFIX_OWNERS` (the R5 table is unchanged): `r5bacc` (the acceptance run of the schema 2 student) only by `arena validate
 * --mode imitation`.
 */
export const R5B_PREFIX_OWNERS: Readonly<Record<string, readonly PrefixCommand[]>> = Object.freeze({ r5bacc: ['validate-imitation'] });

/**
 * The R6 (PPO) families (PPO-005): `r6trn` (rollouts and the training loop) is played by `arena ppo-rollout` and the training driver `arena ppo-train`, `r6sel` (the selection evaluation) only by
 * `arena ppo-select`, `r6acc` (the acceptance) only by `arena validate --mode ppo`. The generic `arena run` owns none of them.
 */
export const R6_PREFIX_OWNERS: Readonly<Record<string, readonly PrefixCommand[]>> = Object.freeze({ r6trn: ['ppo-rollout', 'ppo-train'], r6sel: ['ppo-select'], r6acc: ['validate-ppo'] });

/** The one seed family each PPO command takes (PPO-003, PPO-005). */
export const PPO_COMMAND_PREFIX: Readonly<Record<'ppo-rollout' | 'ppo-train' | 'ppo-select' | 'validate-ppo', string>> = Object.freeze({ 'ppo-rollout': 'r6trn', 'ppo-train': 'r6trn', 'ppo-select': 'r6sel', 'validate-ppo': 'r6acc' });

/** The seed families `arena validate --mode imitation` may be configured to take (`acceptSeedPrefix` of the experiment configuration): R5's `r5acc` (the default) and R5b's `r5bacc`. */
export const IMITATION_ACCEPT_PREFIXES = ['r5acc', 'r5bacc'] as const;
export type ImitationAcceptPrefix = (typeof IMITATION_ACCEPT_PREFIXES)[number];
const DEFAULT_ACCEPT_PREFIX: ImitationAcceptPrefix = 'r5acc';

/** The one seed family each imitation command takes (IME-001): the data play `r5trn`, the cost pass `r5cost`, the imitation validation `r5acc` (R5b: or `r5bacc`, see `assertImitationPrefix`). */
export const IMITATION_COMMAND_PREFIX: Readonly<Record<'imitation-play' | 'imitation-cost' | 'validate-imitation', string>> = Object.freeze({ 'imitation-play': 'r5trn', 'imitation-cost': 'r5cost', 'validate-imitation': 'r5acc' });

/**
 * Refuses an R4, R5, R5b or R6 seed prefix (one that starts with `r4trn`, `r4sel`, `r4acc`, `r5trn`, `r5cost`, `r5acc`, `r5bacc`, `r6trn`, `r6sel` or `r6acc`) for every command but
 * its owner(s), and accepts everything else: the prefixes of the other phases are checked by the guards of their own commands.
 */
export function assertPrefixOwnedBy(prefix: string, command: PrefixCommand): void {
  for (const [r4, owner] of Object.entries(R4_PREFIX_OWNERS)) {
    if (!prefix.startsWith(r4) || owner === command) continue;
    throw new Error(`seed prefix "${prefix}" is reserved (${r4}*): it belongs to ${LABELS[owner]}, not to ${LABELS[command]} (VEX-001)`);
  }
  for (const [r5, owners] of [...Object.entries(R5_PREFIX_OWNERS), ...Object.entries(R5B_PREFIX_OWNERS)]) {
    if (!prefix.startsWith(r5) || owners.includes(command)) continue;
    throw new Error(`seed prefix "${prefix}" is reserved (${r5}*): it belongs to ${owners.map((o) => LABELS[o]).join(' and ')}, not to ${LABELS[command]} (IME-001)`);
  }
  for (const [r6, owners] of Object.entries(R6_PREFIX_OWNERS)) {
    if (!prefix.startsWith(r6) || owners.includes(command)) continue;
    throw new Error(`seed prefix "${prefix}" is reserved (${r6}*): it belongs to ${owners.map((o) => LABELS[o]).join(' and ')}, not to ${LABELS[command]} (PPO-005)`);
  }
}

/**
 * The guard of a PPO command (PPO-003, PPO-005): it takes its own family only (`ppo-rollout` and `ppo-train` `r6trn*`, `ppo-select` `r6sel*`, `validate-ppo` `r6acc*`); every other prefix is
 * refused, the other R6 families and every earlier prefix included.
 */
export function assertPpoPrefix(prefix: string, command: keyof typeof PPO_COMMAND_PREFIX): void {
  const own = PPO_COMMAND_PREFIX[command];
  if (prefix.startsWith(own)) return;
  throw new Error(`seed prefix "${prefix}" is not ${LABELS[command]}'s: it takes ${own}* only; the prefixes of the other commands (r6sel*, r6acc*, r5*, r4*, ...) are refused (PPO-003, PPO-005)`);
}

/**
 * The guard of an imitation command (IME-001): it takes its own family only (`imitation-play` `r5trn*`, `imitation-cost` `r5cost*`, `validate-imitation` the acceptance
 * family); every other prefix is refused, the other families, `sval*`, `r4trn`, `r4sel`, `r4acc`, the gate and the tuning prefixes included. The acceptance family is
 * `r5acc` unless the experiment configuration names `r5bacc` (IMF-005, `acceptancePrefix`): then `r5bacc*` is taken and `r5acc*` refused, and the reverse; any other
 * value of `acceptancePrefix` is refused, and the argument is ignored by the commands that have a fixed family.
 */
export function assertImitationPrefix(prefix: string, command: keyof typeof IMITATION_COMMAND_PREFIX, acceptancePrefix: string = DEFAULT_ACCEPT_PREFIX): void {
  let own: string = IMITATION_COMMAND_PREFIX[command];
  if (command === 'validate-imitation') {
    if (!(IMITATION_ACCEPT_PREFIXES as readonly string[]).includes(acceptancePrefix)) {
      throw new Error(`the acceptance prefix ${JSON.stringify(acceptancePrefix)} is not one the acceptance can take: ${IMITATION_ACCEPT_PREFIXES.join(' or ')} (IMF-005)`);
    }
    own = acceptancePrefix;
  }
  if (prefix.startsWith(own)) return;
  throw new Error(`seed prefix "${prefix}" is not ${LABELS[command]}'s: it takes ${own}* only; the prefixes owned by other commands (sval*, r4*, the other imitation families, ...) are refused (IME-001, IMF-005)`);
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

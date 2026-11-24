/**
 * Ratings relative to `pass` and the attack / defence role ratings (pure post-processing of one Bradley-Terry fit).
 *
 * Inside one (scenario, side) group the shift `r_bot - r_pass` removes the scenario's difficulty and side advantage, so the
 * differences of different scenarios can be averaged: a bot's role rating is the equal-weight mean over the scenarios in which
 * both it and `pass` have that role (the attacker of a scenario comes from the caller, the other side defends).
 */
import { toElo, type BtFit } from './rating';

export type Role = 'attack' | 'defence';

export const ROLES: readonly Role[] = ['attack', 'defence'];

/** Fewest contributing scenarios for a role rating. */
export const MIN_ROLE_SCENARIOS = 3;

/** Note of a (scenario, side) group in which `pass` has no rating. */
export const NO_PASS_BASELINE = 'no pass baseline';

export const tooFewScenarios = (min: number): string => `fewer than ${min} scenarios in this role`;

/** Whether a bot actually played a side of a scenario (a bot that did not has only its prior in the fit). */
export type PlayedFn = (scenarioId: string, bot: string, side: string) => boolean;

export interface RelativeGroup {
  scenarioId: string;
  bot: string;
  side: string;
  /** `r_bot - r_pass` in the group; the raw logit when the group has no pass rating. */
  logit: number;
  elo: number;
  /** `no pass baseline` when the group has no pass rating, else null. */
  note: string | null;
}

export interface RoleEntry {
  bot: string;
  /** Mean relative logit; null below the minimum of scenarios. */
  logit: number | null;
  elo: number | null;
  /** Scenarios that contributed. */
  scenarios: number;
  reason: string | null;
}

export interface RoleRatings {
  attack: RoleEntry[];
  defence: RoleEntry[];
  /** Scenarios without a usable attacker side (unknown, or not a side of the fit), in id order. */
  leftOut: string[];
}

export interface RoleOptions {
  minScenarios: number;
  /** Which (scenario, bot, side) triples count as rated; default: every entry of the fit. */
  played?: PlayedFn;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Key of a relative group in the statistic of `roleStatistic`. */
export const groupKey = (scenarioId: string, bot: string, side: string): string => `group|${scenarioId}|${bot}|${side}`;
/** Key of a pooled role value in the statistic of `roleStatistic`. */
export const roleKey = (role: Role, bot: string): string => `${role}|${bot}`;

const rated = (fit: BtFit, played: PlayedFn | undefined, c: string, bot: string, side: string): number | undefined => {
  const r = fit.perScenarioSide[c]?.[bot]?.[side];
  if (r === undefined) return undefined;
  return played === undefined || played(c, bot, side) ? r : undefined;
};

/**
 * Every bot's rating of every (scenario, side) group relative to `pass`: the logit `r_bot - r_pass` (Elo = `toElo` of it, so
 * pass is exactly 1000). A group without a pass rating (or `passKey` null) keeps the raw rating with a note. With `played`, only
 * the groups the bot played are listed, and a pass that did not play in a group has no rating there.
 */
export function relativeToPass(fit: BtFit, passKey: string | null, played?: PlayedFn): RelativeGroup[] {
  const out: RelativeGroup[] = [];
  for (const c of Object.keys(fit.perScenarioSide).sort(cmp)) {
    const byBot = fit.perScenarioSide[c] ?? {};
    for (const bot of Object.keys(byBot).sort(cmp)) {
      for (const side of Object.keys(byBot[bot] ?? {}).sort(cmp)) {
        const r = rated(fit, played, c, bot, side);
        if (r === undefined) continue;
        const p = passKey === null ? undefined : rated(fit, played, c, passKey, side);
        const logit = p === undefined ? r : r - p;
        out.push({ scenarioId: c, bot, side, logit, elo: toElo(logit), note: p === undefined ? NO_PASS_BASELINE : null });
      }
    }
  }
  return out;
}

/** Per bot and role, the per-scenario relative logits, plus the scenarios left out for want of an attacker. */
function roleLogits(
  fit: BtFit,
  passKey: string,
  attackerOf: (scenarioId: string) => string | undefined,
  played?: PlayedFn,
): { byRole: Record<Role, Map<string, number[]>>; leftOut: string[] } {
  const byRole: Record<Role, Map<string, number[]>> = { attack: new Map(), defence: new Map() };
  const leftOut: string[] = [];
  for (const c of Object.keys(fit.perScenarioSide).sort(cmp)) {
    const byBot = fit.perScenarioSide[c] ?? {};
    const sides = [...new Set(Object.values(byBot).flatMap((bySide) => Object.keys(bySide)))].sort(cmp);
    const attacker = attackerOf(c);
    if (attacker === undefined || !sides.includes(attacker)) {
      leftOut.push(c);
      continue;
    }
    const roleSides: Record<Role, string[]> = { attack: [attacker], defence: sides.filter((s) => s !== attacker) };
    for (const bot of Object.keys(byBot)) {
      for (const role of ROLES) {
        const diffs: number[] = [];
        for (const side of roleSides[role]) {
          const r = rated(fit, played, c, bot, side);
          const p = rated(fit, played, c, passKey, side);
          if (r !== undefined && p !== undefined) diffs.push(r - p);
        }
        if (diffs.length === 0) continue;
        let list = byRole[role].get(bot);
        if (!list) byRole[role].set(bot, (list = []));
        // One value per scenario: equal weight (a scenario with several defending sides averages them first).
        list.push(diffs.reduce((a, b) => a + b, 0) / diffs.length);
      }
    }
  }
  return { byRole, leftOut };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Elo descending, dashes last, then bot key. */
const byEloThenBot = (a: RoleEntry, b: RoleEntry): number => {
  if (a.elo === null && b.elo !== null) return 1;
  if (a.elo !== null && b.elo === null) return -1;
  return (b.elo ?? 0) - (a.elo ?? 0) || cmp(a.bot, b.bot);
};

/**
 * Attack and defence rating of every bot of the fit relative to `pass`: the mean over the contributing scenarios of
 * `r_{bot,c,role} - r_{pass,c,role}` (equal weight per scenario), its Elo and the number of scenarios. Fewer than
 * `minScenarios` gives `elo: null` with a reason; pass is exactly 1000.
 */
export function roleRatings(
  fit: BtFit,
  passKey: string,
  attackerOf: (scenarioId: string) => string | undefined,
  opts: RoleOptions,
): RoleRatings {
  const { byRole, leftOut } = roleLogits(fit, passKey, attackerOf, opts.played);
  const bots = new Set(Object.values(fit.perScenarioSide).flatMap((byBot) => Object.keys(byBot)));
  const out: Record<Role, RoleEntry[]> = { attack: [], defence: [] };
  for (const role of ROLES) {
    for (const bot of [...bots].sort(cmp)) {
      const list = byRole[role].get(bot) ?? [];
      if (bot === passKey) {
        out[role].push({ bot, logit: 0, elo: 1000, scenarios: list.length, reason: null });
      } else if (list.length < opts.minScenarios) {
        out[role].push({ bot, logit: null, elo: null, scenarios: list.length, reason: tooFewScenarios(opts.minScenarios) });
      } else {
        const logit = mean(list);
        out[role].push({ bot, logit, elo: toElo(logit), scenarios: list.length, reason: null });
      }
    }
    out[role].sort(byEloThenBot);
  }
  return { attack: out.attack, defence: out.defence, leftOut };
}

/**
 * The statistic of the bootstrap hook: the relative logit of every group with a pass rating (`group|<scenario>|<bot>|<side>`)
 * and the pooled role logit of every non-pass bot with enough scenarios (`attack|<bot>`, `defence|<bot>`). The set of keys
 * depends on the layout only, so it is the same for the point fit, every resample and every refit.
 */
export function roleStatistic(
  passKey: string,
  attackerOf: (scenarioId: string) => string | undefined,
  minScenarios: number,
  played?: PlayedFn,
): (fit: BtFit) => Record<string, number> {
  return (fit) => {
    const out: Record<string, number> = {};
    for (const g of relativeToPass(fit, passKey, played)) {
      if (g.note === null) out[groupKey(g.scenarioId, g.bot, g.side)] = g.logit;
    }
    const { byRole } = roleLogits(fit, passKey, attackerOf, played);
    for (const role of ROLES) {
      for (const [bot, list] of byRole[role]) {
        if (bot !== passKey && list.length >= minScenarios) out[roleKey(role, bot)] = mean(list);
      }
    }
    return out;
  };
}

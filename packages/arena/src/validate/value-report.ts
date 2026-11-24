import type { ChoiceRow } from './value-choice';
import type { ValueArmRow, ValueValidationFile } from './value-run';

/**
 * The markdown report of the value validation: the select phase (the content of `experiments/M1-r4-selection.md`) and the accept
 * phase (`experiments/M1-r4-validation.md`), from `validation.json` alone, so it can be rendered again from the file.
 * Deterministic: no clock, no random numbers.
 */

const f = (x: number | null | undefined, digits = 4): string => (x !== null && x !== undefined && Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
const sign = (x: number, digits = 4): string => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(digits)}` : 'n/a');
const secs = (x: number | null | undefined): string => f(x, 1);
const interval = (lo: number, hi: number): string => `[${f(lo)}, ${f(hi)}]`;
const cell = (text: string): string => text.replace(/\|/g, '/');
const mark = (v: 'pass' | 'fail'): string => (v === 'pass' ? 'PASS' : 'FAIL');

function row(cells: (string | number)[]): string {
  return `| ${cells.map((c) => cell(String(c))).join(' | ')} |`;
}
function table(head: string[], rows: (string | number)[][]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

/** The Wilson score interval (95%) of a proportion `wins / n`: [NaN, NaN] for no games. */
export function wilson(wins: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [Number.NaN, Number.NaN];
  const p = wins / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const GROUP_NAMES: Record<string, string> = { select: 'SELECT', sv1: 'SV1', pass: 'PASS', def: 'DEF' };

function headerSection(v: ValueValidationFile): string[] {
  const out: string[] = [];
  out.push(`Date: ${v.run.startedAt.slice(0, 10)}. Engine at fork \`${v.run.engineGit.commit ?? 'unknown'}\` (the pin of \`${v.config.r3Config.file}\` and of \`${v.config.experimentConfig.file}\`: \`${v.engine.pin}\`); RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`validation.json\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push(`Model: \`${v.config.experimentConfig.modelPath}\`, model hash \`${v.config.experimentConfig.modelHash}\`. Primary budget P = ${v.config.r3Config.primaryBudget} simulations (from \`${v.config.r3Config.file}\`).`);
  out.push('');
  return out;
}

function armsTable(v: ValueValidationFile, withInterval: boolean): string[] {
  const head = ['Group', 'Arm', 'Games', 'Wins', 'Win rate', ...(withInterval ? ['Wilson 95%'] : []), 'Median core-s', 'p90 core-s', 'Total core-s', 'Failed', 'Capped', 'Swallowed'];
  return table(
    head,
    v.arms.map((a: ValueArmRow) => {
      const [lo, hi] = wilson(a.wins, a.games);
      return [GROUP_NAMES[a.group] ?? a.group, a.label, a.games, a.wins, f(a.winRate), ...(withInterval ? [interval(lo, hi)] : []), secs(a.median), secs(a.p90), Math.round(a.totalCoreSeconds), a.failed, a.capped, a.swallowedErrors];
    }),
  );
}

function coreTotals(v: ValueValidationFile): string {
  const groups = [...new Set(v.arms.map((a) => a.group))];
  return groups.map((g) => `${GROUP_NAMES[g] ?? g} ${Math.round(v.arms.filter((a) => a.group === g).reduce((s, a) => s + a.totalCoreSeconds, 0))}`).join(', ');
}

function protocolSection(v: ValueValidationFile): string[] {
  const out: string[] = [];
  out.push('## Protocol');
  out.push('');
  const s = v.config.seeds;
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (the ${v.phase} phase's prefix; disjoint from the prefixes of every earlier phase), each seed played plain and mirrored in the \`${v.config.los}\` line-of-sight mode; every arm of a group plays the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `Step cap ${v.config.maxSteps}, per-game watchdog ${v.config.taskTimeoutMs} ms (a slow game is never censored: a limit of 300000 ms or less is refused), ${v.config.workers} workers, records \`${v.config.record}\`. The comparators are played afresh at this pin.`,
  );
  out.push('');
  out.push(
    ...(v.phase === 'select'
      ? table(['Group', 'Games per arm', 'Seeds per scenario'], [['SELECT: attacker vs the default H2 defender, 14 scenarios', v.plan.perGroup.select ?? 0, s.select]])
      : table(['Group', 'Games per arm', 'Seeds per scenario'], [
          ['SV1: attacker vs the default H2 defender (VC1, VC2, the gain over plain H2)', v.plan.perGroup.sv1 ?? 0, s.sv1],
          ['PASS: attacker vs pass (VC3, VC4)', v.plan.perGroup.pass ?? 0, s.pass],
          ['DEF: defender vs the default H2 attacker (VC5)', v.plan.perGroup.def ?? 0, s.def],
        ])),
  );
  out.push('');
  out.push(`Games: ${v.plan.totalGames} unique games in all${v.phase === 'accept' ? " (the default H2's DEF games are SV1 games of the same seeds, played once)" : ''}.${v.plan.estCoreSeconds !== null ? ` Estimated core-seconds of the calibrated arms from the R3 p90: ${Math.round(v.plan.estCoreSeconds)}${v.plan.uncalibratedArms > 0 ? ` (${v.plan.uncalibratedArms} arm(s) not calibrated and not in it)` : ''}.` : ''}`);
  out.push('');
  out.push(`Load average (1, 5, 15 minutes) before the play: ${v.loadAverage.before.join(', ')}; after: ${v.loadAverage.after.join(', ')}. Core-seconds are the record's wall time in its worker thread, so they depend on the load of the machine.`);
  out.push('');
  return out;
}

function integrityLine(v: ValueValidationFile): string {
  const i = v.integrity;
  return `Swallowed errors over all games of all arms: ${i.total} (searchStats of the search seats: ${i.searchStats}; engine diagnostics: dispatchErrors ${i.dispatchErrors}, outcomeThrows ${i.outcomeThrows}, read from \`diagnostics.jsonl\`).`;
}

function failureSection(v: ValueValidationFile): string[] {
  if (v.failures.length === 0) return [];
  const out: string[] = [];
  out.push('## Games without a record');
  out.push('');
  out.push('Failed, crashed and timed-out games are listed; each counts as a non-win and stays in its denominator. Run the same command with the same --out to play them again.');
  out.push('');
  out.push(...table(['Arm', 'Group', 'Scenario', 'Seed', 'Side', 'Reason', 'Error'], v.failures.map((x) => [x.arm, GROUP_NAMES[x.group] ?? x.group, x.scenario, x.seed, x.mirror ? 'mirrored' : 'plain', x.reason, x.error])));
  out.push('');
  return out;
}

// ---- the select phase

function qualifyText(r: ChoiceRow): string {
  return r.qualifies === null ? 'comparator' : r.qualifies ? 'yes' : 'no';
}

function renderSelect(v: ValueValidationFile): string {
  const choice = v.choice!;
  const out: string[] = [];
  out.push('# Learned state value: configuration choice (VEX-004)');
  out.push('');
  out.push(`**${v.summary}**`);
  out.push('');
  if (choice.kind === 'chosen') {
    out.push(`Chosen configuration: ${choice.table.find((r) => r.config !== null && r.config.sims === choice.chosen.sims && r.config.opponentTurns === choice.chosen.opponentTurns)!.arm} (win rate ${f(choice.winRate)}, median ${choice.medianCoreSeconds} core-seconds per game), spec \`${v.chosen!.spec}\`. It is written into \`${v.config.experimentConfig.file}\` as \`chosen\` after this report, before any acceptance game is played.`);
  } else if (choice.kind === 'none') {
    out.push('No configuration chosen: no candidate has a win rate within 0.03 of A0\'s with complete games. The change stops here after reporting (VEX-004): no acceptance game is played and nothing is written into the config.');
  } else {
    const open = choice.table.filter((r) => r.failedGames > 0 || r.cappedGames > 0 && r.config === null);
    out.push(`The result is open: there are games without a record (failed, crashed or timed out) in an arm, or games that A0 left capped. Nothing is chosen from such data, and nothing is written into the config: run the same command again with the same --out.${open.length > 0 ? ` Arms with incomplete games: ${open.map((r) => `${r.arm} (${r.failedGames} failed, ${r.cappedGames} capped)`).join('; ')}.` : ''}`);
  }
  out.push('');
  out.push(...headerSection(v));
  out.push('## The rule');
  out.push('');
  out.push(`The grid was fixed before the first game: \`sims\` in {P, P/2, P/4} (P = ${v.config.r3Config.primaryBudget}; values below 4 are dropped) crossed with \`opponentTurns\` in {1, 0}. A0 is R3's \`mcts2\` (hand-weighted evaluation) at P. Every arm plays the attacker seat against the default H2 defender on the 14 \`SEARCH_SCENARIOS\`. A candidate qualifies when its win rate is not below A0's by more than ${v.config.thresholds['maxWinRateDrop'] as number} (exactly that much below qualifies) and it has no failed and no capped game; among the qualifiers the lowest median core-seconds per game wins, ties to the smaller \`sims\`, then to \`opponentTurns\` 0. A0 with a failed or capped game is insufficient data; no qualifier is "no configuration chosen".`);
  out.push('');
  out.push('## Arms');
  out.push('');
  out.push('Win rate with the Wilson 95% interval of the proportion (a failed or capped game is a non-win that stays in the denominator), median and p90 core-seconds per game (nearest rank, over the games that have a record), whether the arm qualifies and why.');
  out.push('');
  out.push(
    ...table(
      ['Arm', 'Games', 'Win rate', 'Wilson 95%', 'Median core-s', 'p90 core-s', 'Failed', 'Capped', 'Qualifies', 'Why'],
      choice.table.map((r) => {
        const a = armOf(v, r);
        const [lo, hi] = wilson(a.wins, a.games);
        return [r.arm, a.games, f(r.winRate), interval(lo, hi), secs(a.median), secs(a.p90), r.failedGames, r.cappedGames, qualifyText(r), r.reason];
      }),
    ),
  );
  out.push('');
  out.push(`Core-seconds of all arms: ${coreTotals(v)}. Swallowed errors by arm (searchStats plus engine diagnostics): ${v.arms.map((a) => `${a.arm} ${a.swallowedErrors}`).join(', ')}.`);
  out.push('');
  out.push(integrityLine(v));
  out.push('');
  out.push(...failureSection(v));
  out.push(...protocolSection(v));
  return `${out.join('\n')}\n`;
}

/** The arm row of a choice row (A0, or the candidate with the same configuration: its label is `candidate <arm>`). */
function armOf(v: ValueValidationFile, r: ChoiceRow): ValueArmRow {
  return v.arms.find((a) => (r.config === null ? a.kind === 'a0' : a.label === `candidate ${r.arm}`))!;
}

// ---- the accept phase

function renderAccept(v: ValueValidationFile): string {
  const d = v.decision!;
  const c = v.candidate!;
  const out: string[] = [];
  out.push('# Learned state value: acceptance (VEX-005, VEX-006)');
  out.push('');
  out.push(`**${v.summary}**`);
  out.push('');
  if (v.outcome === 'accepted') {
    out.push(`Accepted: the candidate \`${c.spec}\` (${c.config.sims} simulations, opponentTurns ${c.config.opponentTurns}), model hash \`${c.modelHash}\`, parameter hash \`${c.paramsHash}\` (fingerprint \`${c.fingerprint}\`). All six checks VC1 to VC6 pass: it is as strong as A0 (VC1) at at most half of A0's median cost (VC2), without regressing against pass, on the canaries or as a defender.`);
  } else if (v.outcome === 'rejected') {
    out.push('No accepted improvement: the candidate is not accepted; the numbers are in the tables below. Nothing is registered and the registry is unchanged.');
  } else {
    out.push('No accepted improvement can be stated: the result is open (insufficient data). There are games without a record, or games that a comparator left capped. It is never accepted from such data: run the same command again with the same --out.');
  }
  out.push('');
  out.push(`Delivery (VEX-006): ${d.deliveryEligible ? 'eligible' : 'not eligible'}. ${d.deliveryNote}.`);
  out.push('');
  out.push(...headerSection(v));
  out.push(`Candidate: \`${c.spec}\`. ${c.games.planned} unique games, ${c.games.failed} failed, ${c.games.capped} capped, ${c.games.swallowedErrors} swallowed errors. Search statistics of its games (${c.searchStats.games} with statistics): ${c.searchStats.searches} searches, ${c.searchStats.rollouts} rollouts, ${f(c.searchStats.wallMs / 1000, 1)} s in search, ${c.searchStats.fallbacks} fallback decisions, ${c.searchStats.swallowedErrors} swallowed errors, ${c.searchStats.truncatedRollouts} truncated rollouts.`);
  out.push('');
  out.push('## The six checks');
  out.push('');
  const t = v.config.thresholds as Record<string, Record<string, number>>;
  out.push(
    ...table(
      ['Check', 'Value', 'Interval (paired cluster 95%)', 'Threshold', 'Verdict', 'Reason'],
      [
        ['VC1 strength: candidate - A0, attacker vs the default H2 defender', sign(d.vc1.diff), interval(d.vc1.ciLo, d.vc1.ciHi), `lower bound above ${t['vc1']?.['minLower']}`, mark(d.vc1.verdict), d.vc1.reason],
        ['VC2 cost: median core-seconds, candidate over A0', f(d.vc2.ratio), 'n/a', `at most ${t['vc2']?.['maxRatio']} of A0's`, mark(d.vc2.verdict), d.vc2.reason],
        ['VC3 pass: candidate - default H2 attacker, attacker vs pass', sign(d.vc3.diff), interval(d.vc3.ciLo, d.vc3.ciHi), `lower bound above ${t['vc3']?.['minLower']}`, mark(d.vc3.verdict), d.vc3.reason],
        ['VC4 canaries: first 20 games of PASS', d.vc4.failedScenarios.length === 0 ? 'no canary regresses' : `regresses: ${d.vc4.failedScenarios.join(', ')}`, 'n/a', `at most ${t['vc4']?.['maxLoss']} wins fewer than the default in each of ${d.vc4.rows.length} canary scenarios`, mark(d.vc4.verdict), d.vc4.reason],
        ['VC5 defender: candidate - default H2 defender, defender vs the default H2 attacker', sign(d.vc5.diff), interval(d.vc5.ciLo, d.vc5.ciHi), `lower bound above ${t['vc5']?.['minLower']}`, mark(d.vc5.verdict), d.vc5.reason],
        ['VC6 integrity: all games of all arms', `${d.vc6.failedGames} failed, ${d.vc6.cappedGames} capped, ${d.vc6.swallowedErrors} swallowed`, 'n/a', 'zero failed, capped or swallowed', mark(d.vc6.verdict), d.vc6.reason],
      ],
    ),
  );
  out.push('');
  out.push(`Completeness: ${d.completeness.reason}.`);
  out.push('');
  out.push('Verdict precedence: (1) a capped game of the candidate is "rejected"; (2) otherwise a failed, crashed or timed-out game of any arm, or a capped game of a comparator arm (A0, the default H2), is "insufficient data (rerun the same --out)" even when a check failed; (3) otherwise a swallowed error or a failed check is "rejected"; (4) all six checks passing is "accepted".');
  out.push('');
  out.push('## Gain over plain Heuristic 2 (VEX-006)');
  out.push('');
  const g = d.gainOverH2;
  out.push(`Gain over the default H2 attacker (the same SV1 games, attacker vs the default H2 defender): candidate win rate ${f(g.candRate)}, default H2 attacker ${f(g.h2Rate)}, gain ${sign(g.gain)}, paired cluster 95% interval ${interval(g.ciLo, g.ciHi)} (${g.games} games in ${g.clusters} clusters). Delivery needs a verdict "accepted" and a gain of at least ${t['gain']?.['minGain']} with the interval above 0: ${d.deliveryNote}.`);
  out.push('');
  out.push('## Win rate and core-seconds per game');
  out.push('');
  out.push('Win rate (wins over the games of the arm; a failed or capped game is a non-win that stays in the denominator) with the core-seconds per game of every arm: median and p90 (nearest rank, over the games that have a record), and the total of the arm. Core-seconds are the record\'s wall time in its worker thread.');
  out.push('');
  out.push(...armsTable(v, false));
  out.push('');
  out.push(`Core-seconds per group, all arms: ${coreTotals(v)}.`);
  out.push('');
  out.push('**SV1 per scenario** (attacker vs the default H2 defender, wins on the same games):');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'A0 wins', 'Default H2 wins', 'Candidate - A0'], v.sv1Scenarios.map((r) => [r.scenario, r.games, r.candidateWins, r.a0Wins, r.h2Wins, sign(r.candidateWins - r.a0Wins, 0)])));
  out.push('');
  out.push(`Canary scenarios among the 14: ${v.canaries.scenarios.join(', ')}. Derived from ${v.canaries.source}.`);
  out.push('');
  out.push(`**VC4 canaries** (attacker vs pass, wins on the first ${t['vc4']?.['games']} games of each scenario: the same games for the candidate and the default H2 attacker):`);
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Default H2 wins', 'Fewer wins', 'Verdict'], d.vc4.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, r.loss, mark(r.verdict)])));
  out.push('');
  out.push(`Failed games: ${d.vc6.failedGames}; capped games: ${d.vc6.cappedGames}; swallowed errors: ${d.vc6.swallowedErrors}.`);
  out.push('');
  out.push(integrityLine(v));
  out.push('');
  out.push(...failureSection(v));
  out.push(...protocolSection(v));
  out.push('Confidence intervals: the paired bootstrap is over (scenario, seed) clusters (the plain and the mirrored game of a seed in a scenario are one cluster; both arms of a comparison are resampled with the same cluster draw), seeded, 95% percentile intervals, ' + `${v.config.resamples} resamples.`);
  out.push('');
  return `${out.join('\n')}\n`;
}

/** The report of a value validation file (either phase) as markdown. */
export function renderValueReport(v: ValueValidationFile): string {
  return v.phase === 'select' ? renderSelect(v) : renderAccept(v);
}

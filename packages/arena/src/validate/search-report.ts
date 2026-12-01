import type { SearchValidationFile } from './search-run';
import type { Verdict } from './verdicts';

/**
 * The markdown report of the search validation (the content of `experiments/M1-r3-validation.md`), from `validation.json`
 * alone, so it can be rendered again from the file. Deterministic: no clock, no random numbers.
 */

const f = (x: number, digits = 4): string => (Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
const sign = (x: number, digits = 4): string => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(digits)}` : 'n/a');
const secs = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : 'n/a');
const mark = (v: Verdict | null): string => (v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : v === 'insufficient data' ? 'INSUFFICIENT DATA' : 'n/a');
const interval = (lo: number, hi: number): string => `[${f(lo)}, ${f(hi)}]`;
const cell = (text: string): string => text.replace(/\|/g, '/');

function row(cells: (string | number)[]): string {
  return `| ${cells.map((c) => cell(String(c))).join(' | ')} |`;
}
function table(head: string[], rows: (string | number)[][]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

function checksSection(v: SearchValidationFile): string[] {
  const c = v.candidate!;
  const s = c.verdicts;
  const t = v.config.thresholds;
  const out: string[] = [];
  const t1 = s.sv1.t1;
  out.push(
    ...table(
      ['Check', 'Result', 'Threshold', 'Games', 'Verdict'],
      [
        [
          'SV1 attacker vs the default H2 defender',
          `win rate ${f(s.sv1.candRate)} against the default attacker's ${f(s.sv1.defRate)}: gain ${sign(s.sv1.gain)}, paired 95% interval ${interval(s.sv1.ciLo, s.sv1.ciHi)}; ` + (t1.available ? `over heuristic2-t1: gain ${sign(t1.gain ?? Number.NaN)}, interval ${interval(t1.ciLo ?? Number.NaN, t1.ciHi ?? Number.NaN)}` : t1.note),
          `gain at least ${t.sv1.minGain} with the paired interval above 0` + (t1.available ? '; interval above 0 over heuristic2-t1' : ''),
          s.sv1.games,
          mark(s.sv1.verdict),
        ],
        ['SV2 attacker vs pass', `difference ${sign(s.sv2.diff)}, paired 95% interval ${interval(s.sv2.ciLo, s.sv2.ciHi)}`, `lower bound above ${t.sv2.minLower}`, s.sv2.games, mark(s.sv2.verdict)],
        [
          'SV3 canaries, first 20 games of SV2',
          s.sv3.failedScenarios.length > 0 ? `regresses: ${s.sv3.failedScenarios.join(', ')}` : s.sv3.reason,
          `at most ${t.sv3.maxLoss} wins fewer than the default in each of ${s.sv3.rows.length} canary scenarios (${t.sv3.games} games each)`,
          s.sv3.rows.reduce((n, r) => n + r.games, 0),
          mark(s.sv3.verdict),
        ],
        ['SV4 defender vs the default H2 attacker', `difference ${sign(s.sv4.diff)}, paired 95% interval ${interval(s.sv4.ciLo, s.sv4.ciHi)}`, `lower bound above ${t.sv4.minLower}`, s.sv4.games, mark(s.sv4.verdict)],
        ['SV5 integrity, all games of SV1-SV4', s.sv5.reason, 'zero failed, crashed or timed-out games, zero swallowed errors', c.games.planned, mark(s.sv5.verdict)],
      ],
    ),
  );
  out.push('');
  out.push(`Reasons: SV1 ${s.sv1.reason}. SV2 ${s.sv2.reason}. SV3 ${s.sv3.reason}. SV4 ${s.sv4.reason}. SV5 ${s.sv5.reason}.`);
  out.push('');
  return out;
}

function armsSection(v: SearchValidationFile): string[] {
  const out: string[] = [];
  out.push('Win rate (wins over the games of the arm; a failed or capped game is a non-win that stays in the denominator) with the core-seconds per game of every arm: median and p90 (nearest-rank, over the games that have a record), and the total of the arm. Core-seconds are the record\'s wall time in its worker thread.');
  out.push('');
  out.push(...table(['Arm', 'Bot', 'Games', 'Wins', 'Win rate', 'Median core-s', 'p90 core-s', 'Total core-s'], v.arms.map((a) => [a.arm, a.bot, a.games, a.wins, f(a.winRate), secs(a.median), secs(a.p90), Math.round(a.totalCoreSeconds)])));
  out.push('');
  const totals = ['SV1', 'SV2', 'SV4'].map((arm) => `${arm} ${Math.round(v.arms.filter((a) => a.arm === arm).reduce((s, a) => s + a.totalCoreSeconds, 0))}`);
  out.push(`Core-seconds per check, all bots: ${totals.join(', ')}.`);
  out.push('');
  return out;
}

function scenarioSection(v: SearchValidationFile): string[] {
  const hasT1 = v.sv1Scenarios.some((r) => r.t1Wins !== null);
  const out: string[] = [];
  out.push(`**SV1 per scenario** (attacker vs the default H2 defender, wins on the same games):`);
  out.push('');
  const head = ['Scenario', 'Games', 'Search wins', 'Default wins', 'Difference', ...(hasT1 ? ['heuristic2-t1 wins'] : [])];
  out.push(...table(head, v.sv1Scenarios.map((r) => [r.scenario, r.games, r.candWins, r.defWins, sign(r.candWins - r.defWins, 0), ...(hasT1 ? [r.t1Wins ?? 'n/a'] : [])])));
  out.push('');
  return out;
}

function canarySection(v: SearchValidationFile): string[] {
  const s = v.candidate!.verdicts;
  const out: string[] = [];
  out.push(`Canary scenarios among the 14: ${v.canaries.scenarios.join(', ')}. Derived from ${v.canaries.source}.`);
  out.push('');
  out.push(`**SV3 canaries** (attacker vs pass, wins on the first ${v.config.thresholds.sv3.games} games of each scenario: ten seeds, plain and mirrored, the same games for both bots):`);
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Search wins', 'Default wins', 'Fewer wins', 'Verdict'], s.sv3.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, r.loss, mark(r.verdict)])));
  out.push('');
  out.push(s.sv3.failedScenarios.length > 0 ? `Canary scenarios that regress (more than ${v.config.thresholds.sv3.maxLoss} wins fewer than the default): ${s.sv3.failedScenarios.map((x) => `\`${x}\``).join(', ')}.` : `No canary scenario regresses (none has more than ${v.config.thresholds.sv3.maxLoss} wins fewer than the default).`);
  out.push('');
  return out;
}

function curveSection(v: SearchValidationFile): string[] {
  const out: string[] = [];
  out.push('## Exploratory curve');
  out.push('');
  if (v.curve === null) {
    out.push('The exploratory curve is not played yet (pending): run the same command again with the same --out to play it.');
    out.push('');
    return out;
  }
  const games = v.curve.rows[0]?.games ?? 0;
  out.push(`Win rate against core-seconds per game, attacker vs the default H2 defender, the first ${v.curve.seeds} seeds of SV1 in each of the 14 scenarios, plain and mirrored: ${games} games per bot, the same games for every row (the default's and the primary bot's rows are SV1's own first games). Reported only: it is never part of the acceptance and no row here grants it. The gain is the win rate minus the default's on the same games, with a paired 95% interval (an exploratory number).`);
  out.push('');
  out.push(
    ...table(
      ['Bot', 'Spec', 'Games', 'Win rate', 'Gain over the default', 'Median core-s', 'p90 core-s', 'Total core-s', 'Failed', 'Capped'],
      v.curve.rows.map((r) => [r.label, `\`${r.spec}\``, r.games, f(r.winRate), `${sign(r.gain)} ${interval(r.ciLo, r.ciHi)}`, secs(r.median), secs(r.p90), Math.round(r.totalCoreSeconds), r.failed, r.capped]),
    ),
  );
  out.push('');
  const lost = v.curve.rows.filter((r) => r.failed > 0);
  if (lost.length > 0) out.push(`Games without a record on the curve (non-wins, listed below; run the same command again to play them): ${lost.map((r) => `${r.label} ${r.failed}`).join(', ')}.`, '');
  return out;
}

/** The report of a search validation file as markdown. */
export function renderSearchReport(v: SearchValidationFile): string {
  const t = v.config.thresholds;
  const out: string[] = [];
  out.push('# Search bot (mcts2): validation (SEA-004)');
  out.push('');
  out.push(`Date: ${v.run.startedAt.slice(0, 10)}. Engine at fork \`${v.run.engineGit.commit ?? 'unknown'}\` (the pin of the calibration, \`${v.engine.pin}\`); RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`${v.exploratoryOnly ? 'validation-exploratory.json' : 'validation.json'}\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push('');
  out.push(`**Scope of every claim below:** \`mcts2\` at the primary budget of the calibration (${v.config.experimentConfig.primaryBudget} simulations, from \`${v.config.experimentConfig.file}\`), against the default \`heuristic2\`${v.bots.some((b) => b.kind === 'comparator') ? ' and `heuristic2-t1`' : ''}, in the 14 perfect-information scenarios on fresh seeds, as SEA-004 states the checks SV1 to SV5. Other budgets are exploratory and never grant acceptance.`);
  out.push('');

  if (v.exploratoryOnly) {
    out.push('## Result');
    out.push('');
    out.push(`**${v.summary}**`);
    out.push('');
    out.push('This report is the exploratory curve only: the primary validation was not part of this run, so nothing is accepted or rejected here.');
    out.push('');
    out.push(...curveSection(v));
    out.push(...protocolSection(v));
    out.push(...failureSection(v));
    return `${out.join('\n')}\n`;
  }

  const c = v.candidate!;
  out.push('## Result');
  out.push('');
  out.push(`**${v.summary}**`);
  out.push('');
  if (c.verdict === 'accepted') {
    out.push(`Accepted by the checks SV1 to SV5: \`mcts2\` at ${c.budget} simulations, configuration \`${c.spec}\`, parameter hash \`${c.paramsHash}\` (fingerprint \`${c.fingerprint}\`).`, '');
  } else if (c.verdict === 'rejected') {
    out.push(`The primary budget did not pass: the numbers are in the tables below. Nothing is registered and the registry is unchanged.`, '');
  } else {
    out.push('The result is open: there are games without a record, or games that a comparator left capped, or fewer games than the requirement names. It is never accepted from such data.', '');
  }
  out.push(`Comparison with tuned Heuristic 2 (\`heuristic2-t1\`): ${c.verdicts.sv1.t1.note}.`);
  out.push('');
  out.push(`Search bot: ${c.games.planned} unique games, ${c.games.failed} failed, ${c.games.capped} capped, ${c.games.swallowedErrors} swallowed errors. Search statistics of its games (${c.searchStats.games} with statistics): ${c.searchStats.searches} searches, ${c.searchStats.rollouts} rollouts, ${f(c.searchStats.wallMs / 1000, 1)} s in search, ${c.searchStats.fallbacks} fallback decisions, ${c.searchStats.swallowedErrors} swallowed errors, ${c.searchStats.truncatedRollouts} truncated rollouts.`);
  out.push('');
  if (c.searchStats.fallbacks > 0) out.push(`Warning: ${c.searchStats.fallbacks} decisions were played as plain Heuristic 2 (no search) in scenarios where the bot should search.`, '');
  out.push(...checksSection(v));
  out.push('### Win rate and core-seconds per game');
  out.push('');
  out.push(...armsSection(v));
  out.push(...scenarioSection(v));
  out.push(...canarySection(v));
  if (!c.verdicts.completeness.complete) out.push(`Completeness: ${c.verdicts.completeness.reason}.`, '');
  out.push(...failureSection(v));
  out.push(...curveSection(v));
  out.push(...protocolSection(v));
  out.push('## Interpretations');
  out.push('');
  out.push('The points where SEA-004 leaves a choice, and how this validation decided them:');
  out.push('');
  out.push(`- SV1: "exceeds the default attacker by at least 0.05 with a paired 95% interval above 0" is the point estimate of the paired win-rate difference at least ${t.sv1.minGain} and the lower bound of the paired interval above 0, over at least ${t.sv1.minGames} games per arm. With \`heuristic2-t1\` an arm, the lower bound of the paired interval of the difference to it must be above 0 as well (no minimum gain over it).`);
  out.push(`- SV2 and SV4: "not lower than the default by more than 0.02" and "at most 0.03 lower" are judged as non-inferiority, as F2 and F3 of the fixes validation: the lower bound of the paired 95% interval of (search - default) must be above ${t.sv2.minLower} and ${t.sv4.minLower}.`);
  out.push(`- SV3: the first ${t.sv3.games} games of SV2 in each canary scenario (seeds 0 to 9 of the 14, plain and mirrored; no extra play); a loss of ${t.sv3.maxLoss} wins is allowed, ${t.sv3.maxLoss + 1} fails the scenario. The canaries are the pre-registered survey list restricted to the 14 scenarios, never derived again from a new sample.`);
  out.push('- SV5: failed, crashed and timed-out games count over every arm of SV1-SV4; swallowed errors are those of the search bot (its `searchStats`) and the Heuristic 2 diagnostics of any game; a capped game of the search bot also fails SV5.');
  out.push('- Precedence: (1) a capped game of the search bot is "rejected"; (2) otherwise a failed, crashed or timed-out game of any arm, or a capped game of a comparator arm, is "insufficient data (rerun the same --out)" even when a check failed (a missing or capped comparator game can turn a check either way); (3) otherwise a failed check rejects, fewer games than the requirement names is "insufficient data", and "accepted" needs all five checks to pass.');
  out.push('- A mirrored game is what the arena plays for `mirror: true` in the fixes plan: the seed\'s antithesis, in the same scenario and seats.');
  out.push('');
  return `${out.join('\n')}\n`;
}

function protocolSection(v: SearchValidationFile): string[] {
  const t = v.config.thresholds;
  const out: string[] = [];
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (disjoint from \`tune-g\`, \`tune-d\`, \`cal\`, \`scal\`, \`gate\`, \`val\`, \`valb\`, \`fixv\`, \`arena\`, \`d<digits>\`), each seed played plain and mirrored in the \`${v.config.los}\` line-of-sight mode; every arm plays the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `Step cap ${v.config.maxSteps}, per-game watchdog ${v.config.taskTimeoutMs} ms (a slow game is never censored: a limit of 300000 ms or less is refused), ${v.config.workers} workers, records \`${v.config.record}\`. The comparators are played afresh at this pin. ` +
      `Confidence intervals: pooled paired percentile bootstrap over the matched game pairs (not over (scenario, seed) clusters: \`stats.ts\` offers none), ${v.config.resamples} resamples, seeded, 95%.`,
  );
  out.push('');
  out.push(...table(['Arm', 'Games per bot', 'Seeds per scenario', 'Judged by'], [
    ['SV1: attacker vs the default H2 defender', v.plan.perArm.sv1, v.config.armSeeds.sv1, `SV1: at least ${t.sv1.minGames} games`],
    ['SV2: attacker vs pass (also SV3)', v.plan.perArm.sv2, v.config.armSeeds.sv2, `SV2: at least ${t.sv2.minGames} games; SV3: ${t.sv3.games} per canary`],
    ['SV4: defender vs the default H2 attacker', v.plan.perArm.sv4, v.config.armSeeds.sv4, `SV4: at least ${t.sv4.minGames} games`],
  ]));
  out.push('');
  out.push(`Games: ${v.plan.primaryGames} for SV1-SV4 (the default's SV4 games are the games of its SV1, played once), ${v.plan.exploratoryGames} more for the exploratory curve, ${v.plan.totalGames} in all.${v.plan.estCoreSeconds !== null ? ` Estimated core-seconds from the calibration p90: ${Math.round(v.plan.estCoreSeconds)}.` : ''}`);
  out.push('');
  out.push(`The design names 200 games per exploratory arm; ${v.config.curveSeeds} seeds in each of the 14 scenarios, plain and mirrored, give ${v.config.curveSeeds * 14 * 2} (the nearest balanced design), on the first seeds of SV1.`);
  out.push('');
  return out;
}

function failureSection(v: SearchValidationFile): string[] {
  if (v.failures.length === 0) return [];
  const out: string[] = [];
  out.push('## Games without a record');
  out.push('');
  out.push('Failed, crashed and timed-out games are listed; each counts as a non-win and stays in its denominator. Run the same command with the same --out to play them again.');
  out.push('');
  out.push(...table(['Bot', 'Stage', 'Scenario', 'Seed', 'Side', 'Reason', 'Error'], v.failures.map((x) => [x.bot, x.stage, x.scenario, x.seed, x.mirror ? 'mirrored' : 'plain', x.reason, x.error])));
  out.push('');
  return out;
}

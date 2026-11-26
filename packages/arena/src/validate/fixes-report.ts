import { FIX_ARM_IDS, type FixArmId } from './fixes-plan';
import type { FixesCandidateReport, FixesValidationFile } from './fixes-run';
import type { Verdict } from './verdicts';

/**
 * The markdown report of the fixes validation (the content of `experiments/M1-h2-fixes-validation.md`), from
 * `validation.json` alone, so it can be rendered again from the file. Deterministic: no clock, no random numbers.
 */

const f = (x: number, digits = 4): string => x.toFixed(digits);
const sign = (x: number, digits = 4): string => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;
const mark = (v: Verdict): string => (v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : 'INSUFFICIENT DATA');
const interval = (lo: number, hi: number): string => `[${f(lo)}, ${f(hi)}]`;

function row(cells: (string | number)[]): string {
  return `| ${cells.join(' | ')} |`;
}
function table(head: string[], rows: (string | number)[][]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

function candidateSection(c: FixesCandidateReport, thresholds: FixesValidationFile['config']['thresholds']): string[] {
  const v = c.verdicts;
  const t = thresholds;
  const out: string[] = [];
  out.push(`### Candidate \`${c.label}\` (${c.message})`);
  out.push('');
  out.push(`Flags at 1: ${c.flags.join(', ')}. Bot spec \`${c.spec}\`.`);
  out.push('');
  out.push(
    ...table(
      ['Check', 'Result', 'Threshold', 'Games', 'Verdict'],
      [
        ['F1 attacker vs pass', `pooled gain ${sign(v.f1.pooled.gain)}, interval ${interval(v.f1.pooled.ciLo, v.f1.pooled.ciHi)}; ` + (v.f1.trio.applicable ? `${v.f1.trio.scenarios.join(', ')} pooled: gain ${sign(v.f1.trio.gain)}, paired 95% interval ${interval(v.f1.trio.lo, v.f1.trio.hi)}` : 'target clause: not applicable for this flag'), `pooled win rate not lower than the default's; ` + (v.f1.trio.applicable ? `the paired interval pooled over ${v.f1.trio.scenarios.join(', ')} above 0` : 'the target clause is not required'), v.f1.games, mark(v.f1.verdict)],
        ['F2 attacker vs the default H2 defender', `gain ${sign(v.f2.gain)}, paired 95% interval ${interval(v.f2.ciLo, v.f2.ciHi)}`, `lower bound above ${t.f2.minLower}`, v.f2.games, mark(v.f2.verdict)],
        ['F3 defender vs the default H2 attacker and vs R1', v.f3.arms.map((a) => `${a.opponent}: the attacker's win rate falls by ${sign(a.reduction)}, paired 95% interval ${interval(a.ciLo, a.ciHi)}`).join('; ') + `; ` + (v.f3.lma6.applicable ? `${t.f3.scenario}: ${v.f3.lma6.candAttackerWins} attacker wins against the candidate, ${v.f3.lma6.defAttackerWins} against the default (${v.f3.lma6.games} games)` : `${t.f3.scenario} clause: not applicable for this flag`), `the attacker's win rate against the candidate not higher (lower bound of the reduction above ${t.f3.minLower})` + (v.f3.lma6.applicable ? `; lower in ${t.f3.scenario}` : `; the ${t.f3.scenario} clause is not required`), v.f3.arms.reduce((s, a) => s + a.games, 0), mark(v.f3.verdict)],
        ['F4 vs random, both seats', v.f4.seats.map((s) => `${s.seat} seat: difference ${sign(s.diff)}, interval ${interval(s.ciLo, s.ciHi)}`).join('; ') + `; ${v.f4.swallowedErrors} swallowed errors, ${v.f4.capped} capped games`, `no drop larger than ${t.f4.maxDrop}; zero errors, no capped game`, v.f4.seats.reduce((s, a) => s + a.games, 0), mark(v.f4.verdict)],
        ['F5 canaries, per scenario', v.f5.failedScenarios.length > 0 ? `regresses: ${v.f5.failedScenarios.join(', ')}` : v.f5.reason, `not lower than the default by more than ${t.f5.maxLoss} of ${t.f5.games} in each of ${v.f5.rows.length} scenarios`, v.f5.rows.reduce((s, r) => s + r.games, 0), mark(v.f5.verdict)],
      ],
    ),
  );
  out.push('');
  out.push(`Reasons: F1 ${v.f1.reason}. F2 ${v.f2.reason}. F3 ${v.f3.reason}. F4 ${v.f4.reason}. F5 ${v.f5.reason}.`);
  out.push('');
  const notApplicable = [v.f1.trio.note, v.f3.lma6.note].filter((x): x is string => x !== undefined);
  if (c.label !== 'full') {
    out.push(`**Target clauses** (this flag alone, FIX-008): F1 gain ${v.f1.trio.applicable ? `judged on ${v.f1.trio.scenarios.join(', ')}` : 'not applicable for this flag'}; F3 ${t.f3.scenario} ${v.f3.lma6.applicable ? 'judged' : 'not applicable for this flag'}.${notApplicable.length > 0 ? ` ${notApplicable.join('. ')}.` : ''}`);
    out.push('');
  }
  if (v.f1.trio.applicable) {
    out.push(`**F1: ${v.f1.trio.scenarios.join(', ')}** (wins on the same 40 games each, candidate against default):`);
    out.push('');
    out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Default wins', 'Difference'], v.f1.trio.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, sign(r.candWins - r.defWins, 0)])));
    out.push('');
  }
  out.push('**F5 canaries** (attacker vs pass, wins on the same 40 games of each scenario):');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Default wins', 'Fewer wins', 'Verdict'], v.f5.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, r.loss, mark(r.verdict)])));
  out.push('');
  out.push(v.f5.failedScenarios.length > 0 ? `Scenarios that regress (more than ${t.f5.maxLoss} wins fewer than the default): ${v.f5.failedScenarios.map((s) => `\`${s}\``).join(', ')}.` : `No scenario regresses (none has more than ${t.f5.maxLoss} wins fewer than the default).`);
  out.push('');
  if (!v.completeness.complete) out.push(`Completeness: ${v.completeness.reason}.`, '');
  out.push(`Games of this candidate: ${c.games.planned} unique, ${c.games.failed} failed (counted as non-wins), ${c.games.capped} capped (non-wins), ${c.games.swallowedErrors} swallowed errors.`);
  out.push('');
  return out;
}

const ARM_LABEL: Record<FixArmId, string> = {
  f1: 'F1, F5: attacker vs pass',
  f2: 'F2: attacker vs the default H2 defender',
  f3h2: 'F3a: defender vs the default H2 attacker',
  f3r1: 'F3b: defender vs the R1 attacker (heuristic)',
  f4att: 'F4a: attacker vs random',
  f4def: 'F4b: defender vs random',
};

/** The report of a fixes validation file as markdown. */
export function renderFixesReport(v: FixesValidationFile): string {
  const t = v.config.thresholds;
  const out: string[] = [];
  out.push('# Heuristic 2 play fixes: validation (FIX-008)');
  out.push('');
  out.push(`Date: ${v.run.startedAt.slice(0, 10)}. Engine at fork \`${v.run.engineGit.commit ?? 'unknown'}\`${v.engine.pin !== null ? ` (pinned to ${v.engine.pin})` : ''}; RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`validation.json\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push('');
  out.push('**Scope of every claim below:** the candidate (the defaults with the six flags at 1) and, when it was rejected, each flag alone, against the default `heuristic2` on fresh seeds, as FIX-008 states the checks F1 to F5. No other bot and no other seed set is judged here.');
  out.push('');
  out.push('## Result');
  out.push('');
  out.push(`**${v.summary}**`);
  out.push('');
  if (v.accepted.length > 0 && v.decision.outcome === 'accepted') out.push(`Accepted by the checks F1 to F5: the full candidate, all six flags (${v.accepted.join(', ')}); it becomes \`heuristic2-f1\`.`, '');
  if (v.accepted.length > 0 && v.decision.outcome === 'accepted subset') out.push(`Accepted subset (each flag passed alone): ${v.accepted.join(', ')}; the defaults with these flags at 1 become \`heuristic2-f1\`. The union itself was not played: only the flags alone were validated.`, '');
  if (v.decision.outcome === 'insufficient data' && v.accepted.length > 0) out.push(`Accepted alone so far: ${v.accepted.join(', ')}; the result is open until the rerun.`, '');
  if (v.decision.outcome === 'no accepted improvement') out.push('No flag alone passed the checks, and neither did the full candidate: no bot is registered and the registry is unchanged.', '');
  const dg = v.default.games;
  out.push(`Default (\`heuristic2\`): ${dg.planned} unique games, ${dg.failed} failed, ${dg.capped} capped, ${dg.swallowedErrors} swallowed errors. Precedence of the verdict: a capped game of the candidate is "rejected"; otherwise any failed game of the candidate or of the default, or a capped game of the default, is "insufficient data (rerun the same --out)" whatever the checks say, never accepted, and does not start the flag-by-flag stage; otherwise the checks decide.`);
  out.push('');
  out.push(...table(['Candidate', 'F1', 'F2', 'F3', 'F4', 'F5', 'Overall'], v.candidates.map((c) => [c.label, mark(c.verdicts.f1.verdict), mark(c.verdicts.f2.verdict), mark(c.verdicts.f3.verdict), mark(c.verdicts.f4.verdict), mark(c.verdicts.f5.verdict), c.verdict])));
  out.push('');
  if (v.fallback) out.push('The full candidate was rejected, so each flag was validated alone with the same checks (rows after `full`), the two target clauses only in the target scenarios of each flag.', '');
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (disjoint from \`tune-g\`, \`tune-d\`, \`cal\`, \`scal\`, \`gate\`, \`val\`, \`valb\`, \`sval\`, \`arena\`, \`d<digits>\`), each seed played plain and mirrored; the default and every candidate play the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `Step cap ${v.config.maxSteps}, per-game limit ${v.config.taskTimeoutMs} ms, ${v.config.workers} workers, records \`${v.config.record}\`. A failed or capped game is a non-win and stays in the denominator. ` +
      `Confidence intervals: paired percentile bootstrap over the matched game pairs, ${v.config.resamples} resamples, seeded, 95%.`,
  );
  out.push('');
  out.push(...table(['Arm', 'Games per bot', 'Seeds per scenario', 'Judged by'], FIX_ARM_IDS.map((id) => [ARM_LABEL[id], v.plan.full.perArm[id], v.config.armSeeds[id], id === 'f1' ? `F1: at least ${t.f1.minGames} games; F5: ${t.f5.games} per scenario` : id === 'f2' ? `at least ${t.f2.minGames} games` : id.startsWith('f3') ? `at least ${t.f3.minGames} games` : `at least ${t.f4.minGames} games`])));
  out.push('');
  out.push(`Total games: ${v.plan.full.totalGames} for the default and the full candidate${v.plan.flags !== undefined ? `; flag-by-flag stage: ${v.plan.flags.totalGames} games for the default and the six single-flag variants (the default's games are the same ones)` : '; the flag-by-flag stage was not needed or not reached'}.`);
  out.push('');
  out.push('## Candidates');
  out.push('');
  for (const c of v.candidates) out.push(...candidateSection(c, t));
  out.push('## Interpretations');
  out.push('');
  out.push('The points where FIX-008 leaves a choice, and how this validation decided them:');
  out.push('');
  out.push(`- F1: "the pooled win rate is not lower than the default's" is the point estimate over the 1000 games with no tolerance; "in each of ${t.f1.trio.join(', ')} the wins are higher (a paired interval above 0 pooled over the three)" is judged by the paired interval pooled over the scenarios of the clause only (lower bound above 0), as the parenthesis of FIX-008 says, not scenario by scenario; the per-scenario wins are listed for information.`);
  out.push('- Flag by flag (FIX-008, fixed before any game): the F1 target clause applies to a flag alone only in its target scenarios (`fixLosFp`: sk-s31; `fixVehicleInTarget`: lma-4 and sk-s33, pooled) and the F3 lma-6 clause only to `fixClearPosture` and `fixCcAttack`; `fixOwnMeleeFire` and `fixSmallArmsVsVehicles` have no target clause. A clause that does not apply is reported as "not applicable for this flag", never as a pass. Every other check (pooled F1 and F2 non-inferiority, the rest of F3, F4, F5, the data rules) applies to every flag unchanged, and the full six-flag candidate keeps every clause as written.');
  out.push(`- F3: each arm (the default H2 attacker, R1) is judged on its own paired reduction of the attacker's win rate (lower bound above ${t.f3.minLower}); "lower in ${t.f3.scenario}" is the attacker's wins in the 40 ${t.f3.scenario} games of both arms together, strictly fewer against the candidate than against the default.`);
  out.push(`- F4: the win-rate drop is judged on each seat separately (point estimate, at most ${t.f4.maxDrop}); "zero errors" are the swallowed planner and fire-outcome errors and "no capped game" the capped games, both over all games of the candidate.`);
  out.push(`- F5: the 40 games per scenario are the F1 games; a loss of ${t.f5.maxLoss} wins is allowed, ${t.f5.maxLoss + 1} fails the scenario.`);
  out.push('- Precedence: (1) a capped game of the candidate is "rejected"; (2) otherwise a failed game of the candidate or of the default, or a capped game of the default, is "insufficient data (rerun the same --out)" even when a check failed (a missing or capped game can turn a check either way, for example a capped default game lowers the attacker\'s wins against the default in F3); (3) otherwise a failed check rejects, fewer games than the requirement names is "insufficient data", never a pass, and "accepted" needs all five checks to pass.');
  out.push('- The accepted subset is the flags that passed alone (the union is not played).');
  out.push('');
  out.push('## Default');
  out.push('');
  out.push(`Games of the default: ${dg.planned} unique, ${dg.failed} failed, ${dg.capped} capped, ${dg.swallowedErrors} swallowed errors.`);
  out.push('');
  return `${out.join('\n')}\n`;
}

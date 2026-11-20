import type { CandidateReport, DefenderCandidateReport, DefenderValidationFile, ValidationFile } from './run';
import type { Verdict } from './verdicts';

/**
 * The markdown report of a validation (the content of `experiments/M1-r2b-validation.md`), from `validation.json` alone, so
 * it can be rendered again from the file. Deterministic: no clock, no random numbers.
 */

const f = (x: number, digits = 4): string => x.toFixed(digits);
const sign = (x: number, digits = 4): string => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;
const short = (hash: string): string => hash.slice(0, 16);
const mark = (v: Verdict): string => (v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : 'INSUFFICIENT DATA');

function row(cells: (string | number)[]): string {
  return `| ${cells.join(' | ')} |`;
}
function table(head: string[], rows: (string | number)[][]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

function candidateSection(c: CandidateReport, thresholds: ValidationFile['config']['thresholds']): string[] {
  const v = c.verdicts;
  const t = thresholds;
  const out: string[] = [];
  out.push(`### Candidate ${c.rank}: \`${short(c.hash)}\` (${c.verdict})`);
  out.push('');
  out.push(`Full hash \`${c.hash}\`. Campaign position: generation ${c.source.generation ?? '?'}, index ${c.source.index ?? '?'}, training objective ${c.source.objective === null ? '?' : f(c.source.objective)}. Bot spec \`${c.spec}\`.`);
  out.push('');
  out.push(
    ...table(
      ['Check', 'Result', 'Threshold', 'Games', 'Verdict'],
      [
        ['V1 attacker vs default H2 defender', `gain ${sign(v.v1.gain)}, paired 95% interval [${f(v.v1.ciLo)}, ${f(v.v1.ciHi)}]`, `gain >= ${t.v1.minGain}, interval lower bound > 0`, v.v1.games, mark(v.v1.verdict)],
        ['V2 attacker vs pass', `difference ${sign(v.v2.diff)}, interval [${f(v.v2.ciLo)}, ${f(v.v2.ciHi)}]`, `not lower than ${t.v2.maxDrop}`, v.v2.games, mark(v.v2.verdict)],
        ['V3 canary scenarios', v.v3.reason, `at most ${t.v3.maxLoss} wins fewer than the default per canary, ${t.v3.games} games each`, v.v3.games, mark(v.v3.verdict)],
        ['V4 held-out scenarios', `difference ${sign(v.v4.diff)}, interval [${f(v.v4.ciLo)}, ${f(v.v4.ciHi)}]`, 'not worse than the default', v.v4.games, mark(v.v4.verdict)],
        ['V5 tuned defender vs default H2 attacker', v.v5.reason, `win rate not lower than ${t.v5.maxDrop}; casualty VP and enemy broken units within ${100 * t.v5.maxWorsen}%`, v.v5.games, mark(v.v5.verdict)],
        ['V6 attacker vs random', `difference ${sign(v.v6.diff)}, interval [${f(v.v6.ciLo)}, ${f(v.v6.ciHi)}]; ${v.v6.swallowedErrors} swallowed errors, ${v.v6.capped} capped games`, `not lower than ${t.v6.maxDrop}; zero swallowed errors, no capped game`, v.v6.games, mark(v.v6.verdict)],
      ],
    ),
  );
  out.push('');
  out.push(`Reasons: V1 ${v.v1.reason}. V2 ${v.v2.reason}. V3 ${v.v3.reason}. V4 ${v.v4.reason}. V5 ${v.v5.reason}. V6 ${v.v6.reason}.`);
  out.push('');
  out.push('**V3 canary scenarios** (wins on the same 20 games, candidate against default):');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Default wins', 'Fewer wins', 'Verdict'], v.v3.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, r.loss, mark(r.verdict)])));
  out.push('');
  out.push('**V4 held-out scenarios:**');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Default wins'], v.v4.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins])));
  out.push('');
  out.push(
    `**V5 measures** (per game, the tuned defender against the default defender; measured games ${v.v5.ownCvp.measuredCand} and ${v.v5.ownCvp.measuredDef}): ` +
      `casualty VP lost ${f(v.v5.ownCvp.cand, 3)} against ${f(v.v5.ownCvp.def, 3)}; enemy units broken at the end ${f(v.v5.enemyBroken.cand, 3)} against ${f(v.v5.enemyBroken.def, 3)}; defender win-rate difference ${sign(v.v5.diff)}, interval [${f(v.v5.ciLo)}, ${f(v.v5.ciHi)}].`,
  );
  out.push('');
  if (!v.completeness.complete) out.push(`Completeness: ${v.completeness.reason}.`, '');
  out.push(`Games of this vector: ${c.games.planned} unique, ${c.games.failed} failed (counted as non-wins), ${c.games.capped} capped (non-wins), ${c.games.swallowedErrors} swallowed errors.`);
  out.push('');
  if (c.genes.length > 0) {
    out.push('Genes that differ from the default (move is in units of the gene range):');
    out.push('');
    out.push(...table(['Gene', 'Default', 'Value', 'Move'], c.genes.map((g) => [g.name, g.default, g.value, sign(g.move, 2)])));
    out.push('');
  }
  return out;
}

function defenderCandidateSection(c: DefenderCandidateReport, t: DefenderValidationFile['config']['thresholds']): string[] {
  const v = c.verdicts;
  const out: string[] = [];
  out.push(`### Candidate ${c.rank}: \`${short(c.hash)}\` (${c.verdict})`);
  out.push('');
  out.push(`Full hash \`${c.hash}\`. Campaign position: generation ${c.source.generation ?? '?'}, index ${c.source.index ?? '?'}, training objective ${c.source.objective === null ? '?' : f(c.source.objective)}. Bot spec \`${c.spec}\`.`);
  out.push('');
  out.push(
    ...table(
      ['Check', 'Result', 'Threshold', 'Games', 'Verdict'],
      [
        ['W1 defender vs default H2 attacker', `gain ${sign(v.w1.gain)}, paired 95% interval [${f(v.w1.ciLo)}, ${f(v.w1.ciHi)}]; casualty VP ${f(v.w1.ownCvp.cand, 3)} vs ${f(v.w1.ownCvp.def, 3)}`, `gain >= ${t.w1.minGain}, interval lower bound > 0, own casualty VP at most ${100 * t.w1.maxCvpWorsen}% higher`, v.w1.games, mark(v.w1.verdict)],
        ['W2 defender vs the stronger attacker', `difference ${sign(v.w2.diff)}, interval [${f(v.w2.ciLo)}, ${f(v.w2.ciHi)}]`, `not lower than ${t.w2.maxDrop}`, v.w2.games, mark(v.w2.verdict)],
        ['W3 defender canary scenarios', v.w3.reason, `at most ${t.w3.maxLoss} wins fewer than the base per canary, ${t.w3.games} games each`, v.w3.games, mark(v.w3.verdict)],
        ['W4 held-out scenarios', `difference ${sign(v.w4.diff)}, interval [${f(v.w4.ciLo)}, ${f(v.w4.ciHi)}]`, 'not worse than the base', v.w4.games, mark(v.w4.verdict)],
        ['W5 attacker-seat neutrality', v.w5.reason, 'every game with the base\'s winner and action count', v.w5.games, mark(v.w5.verdict)],
        ['W6 defender vs random', `difference ${sign(v.w6.diff)}, interval [${f(v.w6.ciLo)}, ${f(v.w6.ciHi)}]; ${v.w6.swallowedErrors} swallowed errors, ${v.w6.capped} capped games`, `not lower than ${t.w6.maxDrop}; zero swallowed errors, no capped game`, v.w6.games, mark(v.w6.verdict)],
      ],
    ),
  );
  out.push('');
  out.push(`Reasons: W1 ${v.w1.reason}. W2 ${v.w2.reason}. W3 ${v.w3.reason}. W4 ${v.w4.reason}. W5 ${v.w5.reason}. W6 ${v.w6.reason}.`);
  out.push('');
  out.push('**W3 defender canary scenarios** (wins on the same 20 games, candidate against base):');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Base wins', 'Fewer wins', 'Verdict'], v.w3.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins, r.loss, mark(r.verdict)])));
  out.push('');
  out.push('**W4 held-out scenarios:**');
  out.push('');
  out.push(...table(['Scenario', 'Games', 'Candidate wins', 'Base wins'], v.w4.rows.map((r) => [r.scenario, r.games, r.candWins, r.defWins])));
  out.push('');
  out.push(
    `**W1 casualty VP** (per game, the defender's own, candidate against base; measured games ${v.w1.ownCvp.measuredCand} and ${v.w1.ownCvp.measuredDef}): ${f(v.w1.ownCvp.cand, 3)} against ${f(v.w1.ownCvp.def, 3)}; the limit is ${100 * t.w1.maxCvpWorsen}% above the base.`,
  );
  out.push('');
  if (v.w5.differences.length > 0) {
    out.push('**W5 games that differ from the base** (attacker seat, scenario, seed, what differs):');
    out.push('');
    out.push(...table(['Scenario', 'Seed', 'Differs in', 'Vector (winner, actions)', 'Base (winner, actions)'], v.w5.differences.map((d) => [d.scenarioId, d.seed, d.fields.join(', '), d.vector === null ? 'no game' : `${d.vector.winner ?? 'none'}, ${d.vector.actions}`, d.base === null ? 'no game' : `${d.base.winner ?? 'none'}, ${d.base.actions}`])));
    out.push('');
  }
  if (!v.completeness.complete) out.push(`Completeness: ${v.completeness.reason}.`, '');
  out.push(`Games of this vector: ${c.games.planned} unique, ${c.games.failed} failed (counted as non-wins), ${c.games.capped} capped (non-wins), ${c.games.swallowedErrors} swallowed errors.`);
  out.push('');
  if (c.genes.length > 0) {
    out.push('Genes that differ from the base (move is in units of the gene range):');
    out.push('');
    out.push(...table(['Gene', 'Base', 'Value', 'Move'], c.genes.map((g) => [g.name, g.default, g.value, sign(g.move, 2)])));
    out.push('');
  }
  return out;
}

/** The report of the defender validation (DEF-005, DEF-006) as markdown. */
function renderDefenderReport(v: DefenderValidationFile): string {
  const t = v.config.thresholds;
  const date = v.run.startedAt.slice(0, 10);
  const out: string[] = [];
  out.push('# R2b Stage B validation: acceptance of the tuned defender vectors (DEF-005)');
  out.push('');
  out.push(`Date: ${date}. Engine pinned at fork \`${v.run.engineGit.commit ?? 'unknown'}\` (the campaign pin ${v.campaign.engineCommit ?? 'unknown'}); RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`validation.json\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push('');
  out.push('**Scope of every claim below:** the candidate defender vectors against the base vector (the default heuristic2 vector) on fresh seeds, as DEF-005 states the checks W1 to W6. The training objective of the campaign is not repeated here.');
  out.push('');
  out.push('## Result');
  out.push('');
  const accepted = v.candidates.filter((c) => c.accepted);
  if (accepted.length > 0) {
    out.push('Accepted by the checks W1 to W6:');
    out.push('');
    for (const c of accepted) out.push(`- Vector \`${c.hash}\` (candidate ${c.rank}, bot spec \`${c.spec}\`).`);
  } else {
    out.push('**no accepted improvement.** The numbers of every candidate are below.');
  }
  out.push('');
  const dg = v.default.games;
  out.push(`Base vector: ${dg.planned} unique games, ${dg.failed} failed, ${dg.capped} capped, ${dg.swallowedErrors} swallowed errors. A candidate is accepted only when the games of the base and of the candidate all ended with a record and no cap; otherwise it is "insufficient data (rerun the same --out)".`);
  out.push('');
  out.push(...table(['Candidate', 'Hash', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'Overall'], v.candidates.map((c) => [c.rank, `\`${short(c.hash)}\``, mark(c.verdicts.w1.verdict), mark(c.verdicts.w2.verdict), mark(c.verdicts.w3.verdict), mark(c.verdicts.w4.verdict), mark(c.verdicts.w5.verdict), mark(c.verdicts.w6.verdict), c.verdict])));
  out.push('');
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (disjoint from \`tune-g*\`, \`tune-d*\`, \`cal*\`, \`gate*\`, \`scal*\`, \`sval*\`, \`arena-*\` and Stage A's \`val-*\`), each seed played plain and mirrored (W5: plain only); the base vector (\`heuristic2\`, hash \`${short(v.default.hash)}\`) and every candidate play the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `The candidate is the defender against an attacker opponent in W1-W4 and W6 and the attacker against the default \`heuristic2\` defender in W5. The stronger attacker of W2 is \`${v.config.strongAttacker}\`. ` +
      `Step cap ${v.config.maxSteps}, per-game limit ${v.config.taskTimeoutMs} ms, ${v.config.workers} workers, records \`${v.config.record}\`. A failed or capped game is a non-win and stays in the denominator. ` +
      `Confidence intervals: paired percentile bootstrap over the matched game pairs, ${v.config.resamples} resamples, seeded, 95%.`,
  );
  out.push('');
  out.push(
    ...table(
      ['Check', 'Games per bot', 'Seeds per scenario', 'Requirement'],
      [
        ['W1', v.plan.perArm.v1, v.config.armSeeds.v1, `at least ${t.w1.minGames} games, gain >= ${t.w1.minGain}, interval above 0, casualty VP within ${100 * t.w1.maxCvpWorsen}%`],
        ['W2', v.plan.perArm.v2, v.config.armSeeds.v2, `at least ${t.w2.minGames} games, drop <= ${t.w2.maxDrop}`],
        ['W3', v.plan.perArm.v3, v.config.armSeeds.v3, `${t.w3.games} games per canary, at most ${t.w3.maxLoss} fewer wins`],
        ['W4', v.plan.perArm.v4, v.config.armSeeds.v4, `at least ${t.w4.minGames} games, not worse`],
        ['W5', v.plan.perArm.v5, v.config.armSeeds.v5, `at least ${t.w5.minGames} games, winner and action count equal to the base's`],
        ['W6', v.plan.perArm.v6, v.config.armSeeds.v6, `at least ${t.w6.minGames} games, drop <= ${t.w6.maxDrop}, zero swallowed errors, no capped game`],
      ],
    ),
  );
  out.push('');
  out.push(`Canary scenarios (${v.canaries.length}; source: ${v.canarySource}): ${v.canaries.map((c) => `\`${c}\``).join(', ')}.`);
  out.push('');
  out.push('## Candidates');
  out.push('');
  for (const c of v.candidates) out.push(...defenderCandidateSection(c, t));
  out.push('## Interpretations');
  out.push('');
  out.push('The points where DEF-005 leaves a choice, and how this validation decided them:');
  out.push('');
  out.push('- W1, W3 and W4 face the default H2 attacker, W2 the frozen stronger attacker, W6 `random`; W5 seats the candidate as the attacker against the default H2 defender. W4 has no tolerance (not worse than the base) and its 200 games are noisy (a standard error of the paired difference of 0.03 to 0.05), so a vector with a true effect of zero fails it about half the time; the rule was pre-registered.');
  out.push('- The defender canaries are those rated scenarios in which the default H2 defender won every game against the default H2 attacker in the 6x6 matrix records (`experiments/tune/stageB.canaries.json`), fixed before any candidate game. W3 plays them on `valb-0` to `valb-9`, plain and mirrored: 20 games each, shared with W1.');
  out.push('- W1: "casualty VP" is the VP the defender lost per game, read from the replayed final state; it may be at most 10% higher than the base. The base is the default heuristic2 vector.');
  out.push('- W5: the games of the candidate and of the base in the attacker seat are compared by winner and action count (DEF-004); a game without a record leaves the check unproven (insufficient data) unless a difference was already found.');
  out.push(`- W6: ${t.w6.minGames} games. "Zero swallowed errors" and "no capped game" are judged over all games of the candidate, not only the W6 games; swallowed errors are counted per game, so an error of the opponent in the same game is counted too.`);
  out.push('- A verdict on fewer games than the requirement names is "insufficient data", never a pass; any failed check rejects; "accepted" needs all six to pass.');
  out.push('');
  out.push('## Base vector');
  out.push('');
  out.push(`Games of the base: ${v.default.games.planned} unique, ${v.default.games.failed} failed, ${v.default.games.capped} capped, ${v.default.games.swallowedErrors} swallowed errors.`);
  out.push('');
  return `${out.join('\n')}\n`;
}

/** The report of a validation file as markdown. */
export function renderValidationReport(v: ValidationFile | DefenderValidationFile): string {
  if ('mode' in v && v.mode === 'defender') return renderDefenderReport(v);
  return renderAttackerReport(v as ValidationFile);
}

function renderAttackerReport(v: ValidationFile): string {
  const t = v.config.thresholds;
  const date = v.run.startedAt.slice(0, 10);
  const out: string[] = [];
  out.push('# R2b validation: acceptance of the tuned vectors (TUN-007)');
  out.push('');
  out.push(`Date: ${date}. Engine pinned at fork \`${v.run.engineGit.commit ?? 'unknown'}\` (the campaign pin ${v.campaign.engineCommit ?? 'unknown'}); RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`validation.json\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push('');
  out.push('**Scope of every claim below:** the candidate vectors against the default vector on fresh seeds, as TUN-007 states the checks V1 to V6. The training objective of the campaign is not repeated here.');
  out.push('');
  out.push('## Result');
  out.push('');
  const accepted = v.candidates.filter((c) => c.accepted);
  if (accepted.length > 0) {
    out.push('Accepted by the checks V1 to V6:');
    out.push('');
    for (const c of accepted) out.push(`- Vector \`${c.hash}\` (candidate ${c.rank}, bot spec \`${c.spec}\`).`);
  } else {
    out.push('**no accepted improvement.** The numbers of every candidate are below.');
  }
  out.push('');
  const dg = v.default.games;
  out.push(`Default vector: ${dg.planned} unique games, ${dg.failed} failed, ${dg.capped} capped, ${dg.swallowedErrors} swallowed errors. A candidate is accepted only when the games of the default and of the candidate all ended with a record and no cap; otherwise it is "insufficient data (rerun the same --out)".`);
  out.push('');
  out.push(...table(['Candidate', 'Hash', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'Overall'], v.candidates.map((c) => [c.rank, `\`${short(c.hash)}\``, mark(c.verdicts.v1.verdict), mark(c.verdicts.v2.verdict), mark(c.verdicts.v3.verdict), mark(c.verdicts.v4.verdict), mark(c.verdicts.v5.verdict), mark(c.verdicts.v6.verdict), c.verdict])));
  out.push('');
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (disjoint from \`tune-g*\`, \`cal*\`, \`gate*\`, \`scal*\`, \`sval*\`, \`arena-*\`), each seed played plain and mirrored; the default vector (\`heuristic2\`, hash \`${short(v.default.hash)}\`) and every candidate play the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `Step cap ${v.config.maxSteps}, per-game limit ${v.config.taskTimeoutMs} ms, ${v.config.workers} workers, records \`${v.config.record}\`. A failed or capped game is a non-win and stays in the denominator. ` +
      `Confidence intervals: paired percentile bootstrap over the matched game pairs, ${v.config.resamples} resamples, seeded, 95%.`,
  );
  out.push('');
  out.push(
    ...table(
      ['Check', 'Games per bot', 'Seeds per scenario', 'Requirement'],
      [
        ['V1', v.plan.perArm.v1, v.config.armSeeds.v1, `at least ${t.v1.minGames} games, gain >= ${t.v1.minGain}, interval above 0`],
        ['V2', v.plan.perArm.v2, v.config.armSeeds.v2, `at least ${t.v2.minGames} games, drop <= ${t.v2.maxDrop}`],
        ['V3', v.plan.perArm.v3, v.config.armSeeds.v3, `${t.v3.games} games per canary, at most ${t.v3.maxLoss} fewer wins`],
        ['V4', v.plan.perArm.v4, v.config.armSeeds.v4, `at least ${t.v4.minGames} games, not worse`],
        ['V5', v.plan.perArm.v5, v.config.armSeeds.v5, `at least ${t.v5.minGames} games, drop <= ${t.v5.maxDrop}, casualty VP and broken units within ${100 * t.v5.maxWorsen}%`],
        ['V6', v.plan.perArm.v6, v.config.armSeeds.v6, `drop <= ${t.v6.maxDrop}, zero swallowed errors, no capped game`],
      ],
    ),
  );
  out.push('');
  out.push(`Canary scenarios (${v.canaries.length}; source: ${v.canarySource}): ${v.canaries.map((c) => `\`${c}\``).join(', ')}.`);
  if (v.canaryAdvisory !== undefined) {
    const a = v.canaryAdvisory;
    out.push('');
    out.push(`Advisory only (never gates acceptance): a list derived from the default's games in \`${a.source}\` has ${a.derived.length} scenarios (${a.derived.join(', ') || 'none'}); only in the derived list: ${a.onlyDerived.join(', ') || 'none'}; only in the list in use: ${a.onlyUsed.join(', ') || 'none'}.`);
  }
  out.push('');
  out.push('## Candidates');
  out.push('');
  for (const c of v.candidates) out.push(...candidateSection(c, t));
  out.push('## Interpretations');
  out.push('');
  out.push('The points where TUN-007 leaves a choice, and how this validation decided them:');
  out.push('');
  out.push('- V1 and V4 face the frozen default H2 defender; V2 and V3 face `pass`; V6 faces `random`. V4 uses the win rate of the attacker against the default H2 defender with no tolerance (not worse than the default). Noise of V4: at 200 games the standard error of a paired win-rate difference is about 0.03 to 0.05, so a candidate whose true V4 effect is zero fails V4 about half the time; the rule was pre-registered and is not relaxed after seeing data.');
  out.push('- The canary scenarios are the 16 of the survey, fixed before any candidate result; a list derived from 10 games is not stable and only for comparison.');
  out.push(`- V3: the canaries are played against \`pass\` with the same seeds as V2 (10 seeds, plain and mirrored: 20 games each).`);
  out.push(`- V5: the tuned bot is the defender against the default H2 attacker; "casualty VP" is the VP the defender lost per game (lower is better), "enemy broken-unit count" the attacker units broken at the end of the game (higher is better for the defender); both are read from the replayed final state.`);
  out.push(`- V6: the requirement names no game count: ${t.v6.minGames} games. "Zero swallowed errors" and "no capped game" are judged over all games of the candidate, not only the V6 games; swallowed errors are counted per game, so an error of the opponent in the same game is counted too.`);
  out.push('- A verdict on fewer games than the requirement names is "insufficient data", never a pass; any failed check rejects; "accepted" needs all six to pass.');
  out.push('');
  out.push('## Default vector');
  out.push('');
  out.push(`Games of the default: ${v.default.games.planned} unique, ${v.default.games.failed} failed, ${v.default.games.capped} capped, ${v.default.games.swallowedErrors} swallowed errors.`);
  out.push('');
  return `${out.join('\n')}\n`;
}

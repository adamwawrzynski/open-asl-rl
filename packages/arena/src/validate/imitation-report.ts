import type { ImitationArmRow, ImitationValidationFile, LeaderRow } from './imitation-run';

/**
 * The markdown report of the imitation acceptance (`experiments/M1-r5-validation.md`, IME-004, IME-005, IME-006), from `validation.json` alone,
 * so it can be rendered again from the file. Deterministic: no clock, no random numbers. English.
 */

const f = (x: number | null | undefined, digits = 4): string => (x !== null && x !== undefined && Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
const sign = (x: number, digits = 4): string => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(digits)}` : 'n/a');
const secs = (x: number | null | undefined): string => f(x, 1);
const interval = (lo: number, hi: number): string => `[${f(lo)}, ${f(hi)}]`;
const cell = (text: string): string => text.replace(/\|/g, '/');
const mark = (v: 'pass' | 'fail' | 'not applicable'): string => (v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : 'NOT APPLICABLE');

function row(cells: (string | number)[]): string {
  return `| ${cells.map((c) => cell(String(c))).join(' | ')} |`;
}
function table(head: string[], rows: (string | number)[][]): string[] {
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}

const GROUP_NAMES: Record<string, string> = { att: 'ATT', pass: 'PASS', def: 'DEF' };
const GROUP_TITLES: Record<string, string> = {
  att: 'ATT: attacker vs the default Heuristic 2 defender',
  pass: 'PASS: attacker vs pass',
  def: 'DEF: defender vs the default Heuristic 2 attacker',
};
const ARM_NAMES: Record<string, string> = { student: 'student', h2: 'default H2', teacher: 'teacher' };

function headerSection(v: ImitationValidationFile): string[] {
  const out: string[] = [];
  out.push(`Date: ${v.run.startedAt.slice(0, 10)}. Engine at fork \`${v.run.engineGit.commit ?? 'unknown'}\` (the pin of \`${v.config.r3Config.file}\`${v.config.r4Config !== null ? `, of \`${v.config.r4Config.file}\`` : ''} and of \`${v.config.experimentConfig.file}\`: \`${v.engine.pin}\`); RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`, stored as \`${v.run.diffFile ?? '?'}\` next to the games)` : ' (clean tree)'}.`);
  out.push(`Command: \`${v.run.command}\`. Raw data: \`validation.json\`, \`games-*.jsonl.gz\`, \`run.json\` in the output directory.`);
  out.push(`Student: \`${v.student.spec}\`. Model \`${v.student.modelPath}\`, model hash \`${v.student.modelHash}\`, parameter hash \`${v.student.paramsHash}\` (fingerprint \`${v.student.fingerprint}\`), trained on the dataset with hash \`${v.student.datasetHash}\`.`);
  out.push(`Teacher: \`${v.teacher.id}\` (${v.teacher.kind === 'search' ? 'a search bot' : 'a Heuristic 2 variant'}), spec \`${v.teacher.spec}\`; ${v.teacher.reason}. Source: ${v.teacher.source}.`);
  out.push(`Gate record: \`${v.config.gateRecord.file}\`, decision "${v.config.gateRecord.decision}" (model hash \`${v.config.gateRecord.modelHash}\`, dataset hash \`${v.config.gateRecord.datasetHash}\`). Primary budget of R3: ${v.config.r3Config.primaryBudget} simulations.`);
  out.push('');
  return out;
}

function protocolSection(v: ImitationValidationFile): string[] {
  const out: string[] = [];
  const s = v.config.seeds;
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${v.config.seedPrefix}-0\`, \`${v.config.seedPrefix}-1\`, ... (the acceptance family; disjoint from the training, cost and every earlier family), each seed played plain and mirrored in the \`${v.config.los}\` line-of-sight mode; every arm of a group plays the same games, so every comparison is paired by (scenario, seed, mirror). ` +
      `Step cap ${v.config.maxSteps}, per-game watchdog ${v.config.taskTimeoutMs} ms (a slow game is never censored: a limit of 300000 ms or less is refused), ${v.config.workers} workers, records \`${v.config.record}\`. The comparators are played afresh at this pin.`,
  );
  out.push('');
  out.push(
    ...table(['Group', 'Games per arm', 'Seeds per scenario', 'Arms'], [
      [`${GROUP_TITLES['att']} (PC1, PC2, PC3, PC7, the gain over plain H2)`, v.plan.perGroup.att, s.att, 'student, default H2, teacher'],
      [`${GROUP_TITLES['pass']} (PC4)`, v.plan.perGroup.pass, s.pass, 'student, default H2'],
      [`${GROUP_TITLES['def']} (PC5)`, v.plan.perGroup.def, s.def, 'student, default H2'],
    ]),
  );
  out.push('');
  out.push(`Games: ${v.plan.totalGames} unique games in all (the default H2's DEF games are its ATT games on the same seeds, played once).${v.plan.estCoreSeconds !== null ? ` Estimated core-seconds of the calibrated arms from the R3 p90: ${Math.round(v.plan.estCoreSeconds)}${v.plan.uncalibratedArms > 0 ? ` (${v.plan.uncalibratedArms} arm(s) not calibrated and not in it)` : ''}.` : ''}`);
  out.push('');
  out.push(`Load average (1, 5, 15 minutes) before the play: ${v.loadAverage.before.join(', ')}; after: ${v.loadAverage.after.join(', ')}. Core-seconds are the record's wall time in its worker thread, so they depend on the load of the machine.`);
  out.push('');
  return out;
}

function failureSection(v: ImitationValidationFile): string[] {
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

function armsTable(v: ImitationValidationFile): string[] {
  const head = ['Group', 'Arm', 'Games', 'Wins', 'Win rate', 'Median core-s', 'p90 core-s', 'Total core-s', 'Failed', 'Capped', 'Fall-backs', 'Swallowed', 'Rejected'];
  return table(
    head,
    v.arms.map((a: ImitationArmRow) => [GROUP_NAMES[a.group] ?? a.group, a.label, a.games, a.wins, f(a.winRate), secs(a.median), secs(a.p90), Math.round(a.totalCoreSeconds), a.failed, a.capped, a.fallbacks, a.swallowedErrors, a.engineRejections]),
  );
}

function leaderCell(r: LeaderRow | undefined): string {
  return r === undefined ? 'n/a' : `${r.wins}/${r.games} ${f(r.winRate, 3)} [${f(r.wilsonLo, 3)}, ${f(r.wilsonHi, 3)}]`;
}

function leaderboardSection(v: ImitationValidationFile): string[] {
  const out: string[] = [];
  out.push('## Leaderboard');
  out.push('');
  out.push('Win rate of every arm with the Wilson 95% interval of the proportion (a failed or capped game is a non-win that stays in the denominator). The side is the one the arm plays; the opponent is the bot on the other side.');
  out.push('');
  out.push('**Overall** (all 14 scenarios):');
  out.push('');
  out.push(
    ...table(
      ['Group', 'Side', 'Opponent', 'Arm', 'Games', 'Wins', 'Win rate', 'Wilson 95%'],
      v.leaderboard.overall.map((r) => [GROUP_NAMES[r.group] ?? r.group, r.side, r.opponent, ARM_NAMES[r.arm] ?? r.arm, r.games, r.wins, f(r.winRate), interval(r.wilsonLo, r.wilsonHi)]),
    ),
  );
  out.push('');
  const scenarios = [...new Set(v.leaderboard.perScenario.map((r) => r.scenario!))];
  for (const group of ['att', 'pass', 'def'] as const) {
    const rows = v.leaderboard.perScenario.filter((r) => r.group === group);
    if (rows.length === 0) continue;
    const arms = [...new Set(rows.map((r) => r.arm))];
    const first = rows[0]!;
    out.push(`**Per scenario, ${GROUP_TITLES[group]}** (the ${first.side} side; each cell: wins/games, win rate, Wilson 95%):`);
    out.push('');
    out.push(...table(['Scenario', ...arms.map((a) => ARM_NAMES[a] ?? a)], scenarios.map((s) => [s, ...arms.map((a) => leaderCell(rows.find((r) => r.scenario === s && r.arm === a)))])));
    out.push('');
  }
  return out;
}

function deliverySentence(v: ImitationValidationFile): string {
  const d = v.decision;
  if (v.outcome === 'accepted' && d.deliveryEligible) return `Delivery (IME-005): eligible. ${d.deliveryNote}. The bot \`imit\` may be registered in the BOTS registry with the model embedded, and the model, the config and the verdict record are committed.`;
  if (v.outcome === 'accepted') return `Delivery (IME-005): not eligible. ${d.deliveryNote}. Nothing is registered: only the model, the config and the verdict record are committed.`;
  if (v.outcome === 'rejected') return 'Delivery (IME-005): not eligible. The verdict is rejected: no accepted improvement; nothing is registered, only the model, the config and the verdict record are committed.';
  return 'Delivery (IME-005): not eligible. The result is open (insufficient data): nothing is registered until the same --out is rerun and a verdict is reached.';
}

/** The report of an imitation acceptance file as markdown. */
export function renderImitationReport(v: ImitationValidationFile): string {
  const d = v.decision;
  const t = v.config.thresholds as { pc1: { minLower: number }; pc2: { minTeacherGain: number; minShare: number }; pc3: { search: { maxRatio: number }; heuristic2: { maxRatio: number } }; pc4: { minLower: number }; pc5: { minLower: number }; pc7: { games: number; maxLoss: number }; gain: { minGain: number } };
  const out: string[] = [];
  out.push('# Imitation student: acceptance (IME-004, IME-005, IME-006)');
  out.push('');
  out.push(`**${v.summary}**`);
  out.push('');
  if (v.outcome === 'accepted') {
    out.push(`Accepted: the student \`${v.student.spec}\`, model hash \`${v.student.modelHash}\`, parameter hash \`${v.student.paramsHash}\` (fingerprint \`${v.student.fingerprint}\`). All seven checks PC1 to PC7 pass (PC2 ${d.pc2.verdict === 'not applicable' ? 'is not applicable' : 'passes'}): it keeps up with default Heuristic 2 as an attacker (PC1), ${d.pc2.verdict === 'not applicable' ? 'the teacher leaves no gap to close (PC2), ' : 'it closes the required share of the teacher\'s gain (PC2), '}at the required fraction of the cost (PC3), without regressing against pass (PC4), as a defender (PC5) or on the canaries (PC7), with a clean integrity record (PC6).`);
  } else if (v.outcome === 'rejected') {
    out.push('No accepted improvement: the student is not accepted; the numbers are in the tables below. Nothing is registered and the registry is unchanged.');
  } else {
    out.push('No accepted improvement can be stated: the result is open (insufficient data). There are games without a record, or games that a comparator left capped. It is never accepted from such data: run the same command again with the same --out.');
  }
  out.push('');
  out.push(deliverySentence(v));
  out.push('');
  out.push(...headerSection(v));
  out.push('## The seven checks');
  out.push('');
  out.push(
    ...table(
      ['Check', 'Value', 'Interval (paired cluster 95%)', 'Threshold', 'Verdict', 'Reason'],
      [
        ['PC1 strength: student - default H2 attacker, attacker vs the default H2 defender', sign(d.pc1.diff), interval(d.pc1.ciLo, d.pc1.ciHi), `lower bound above ${t.pc1.minLower}`, mark(d.pc1.verdict), d.pc1.reason],
        [
          'PC2 teacher gap: (student - H2) / (teacher - H2)',
          d.pc2.share === null ? 'n/a' : f(d.pc2.share),
          `teacher gain ${interval(d.teacherGain.ciLo, d.teacherGain.ciHi)}`,
          `at least ${t.pc2.minShare} when the teacher's gain is at least ${t.pc2.minTeacherGain} with its interval above 0`,
          mark(d.pc2.verdict),
          d.pc2.reason,
        ],
        ['PC3 cost: median core-seconds, student over the ' + d.pc3.reference, f(d.pc3.ratio), 'n/a', `at most ${d.pc3.maxRatio} (${v.teacher.kind === 'search' ? `${t.pc3.search.maxRatio} of a search teacher's median` : `${t.pc3.heuristic2.maxRatio} times the default H2's median for a Heuristic 2 teacher`})`, mark(d.pc3.verdict), d.pc3.reason],
        ['PC4 pass guard: student - default H2 attacker, attacker vs pass', sign(d.pc4.diff), interval(d.pc4.ciLo, d.pc4.ciHi), `lower bound above ${t.pc4.minLower}`, mark(d.pc4.verdict), d.pc4.reason],
        ['PC5 defender guard: student - default H2 defender, defender vs the default H2 attacker', sign(d.pc5.diff), interval(d.pc5.ciLo, d.pc5.ciHi), `lower bound above ${t.pc5.minLower}`, mark(d.pc5.verdict), d.pc5.reason],
        ['PC6 integrity: the student arm', `${d.pc6.failedGames} failed, ${d.pc6.cappedGames} capped, ${d.pc6.engineRejections} rejected, ${d.pc6.fallbacks} fall-backs, ${d.pc6.swallowedErrors} swallowed`, 'n/a', 'all zero', mark(d.pc6.verdict), d.pc6.reason],
        ['PC7 canaries: the first 20 canary games of ATT, pooled', `${d.pc7.studentWins} wins against ${d.pc7.defaultWins} of the default H2 (${d.pc7.loss} fewer)`, 'n/a', `at most ${t.pc7.maxLoss} wins fewer than the default in ${t.pc7.games} games`, mark(d.pc7.verdict), d.pc7.reason],
      ],
    ),
  );
  out.push('');
  out.push(`Completeness: ${d.completeness.reason}.`);
  out.push('');
  out.push('Verdict precedence: (1) a capped game of the student is "rejected"; (2) otherwise a failed, crashed or timed-out game of any arm, or a capped game of a comparator arm (the default H2, the teacher), is "insufficient data (rerun the same --out)" even when a check failed; (3) otherwise a failed check is "rejected"; (4) all seven checks passing (PC2 passing or not applicable) is "accepted".');
  out.push('');
  out.push('## Gain over plain Heuristic 2 and the teacher gap');
  out.push('');
  const g = d.gainOverH2;
  const tg = d.teacherGain;
  out.push(`Gain of the student over the default H2 attacker (the same ATT games, attacker vs the default H2 defender): student win rate ${f(g.armRate)}, default H2 attacker ${f(g.h2Rate)}, gain ${sign(g.gain)}, paired cluster 95% interval ${interval(g.ciLo, g.ciHi)} (${g.games} games in ${g.clusters} clusters). Delivery needs a verdict "accepted" and a gain of at least ${t.gain.minGain} with the interval above 0: ${d.deliveryNote}.`);
  out.push('');
  out.push(`Gain of the teacher over the default H2 attacker on the same games: teacher win rate ${f(tg.armRate)}, default H2 attacker ${f(tg.h2Rate)}, gain ${sign(tg.gain)}, paired cluster 95% interval ${interval(tg.ciLo, tg.ciHi)}. PC2: ${d.pc2.reason}.`);
  out.push('');
  out.push(...leaderboardSection(v));
  out.push('## Win rate and core-seconds per game');
  out.push('');
  out.push('Win rate (wins over the games of the arm) with the core-seconds per game of every arm: median and p90 (nearest rank, over the games that have a record), and the total of the arm. Core-seconds are the record\'s wall time in its worker thread. Fall-backs, swallowed errors and engine rejections are counted per arm (the student\'s are PC6).');
  out.push('');
  out.push(...armsTable(v));
  out.push('');
  out.push('## Canary games (PC7)');
  out.push('');
  out.push(`Canary scenarios among the 14: ${v.canaries.scenarios.join(', ')}. Derived from ${v.canaries.source}. The first ${t.pc7.games} canary games of ATT (by seed number, plain before mirrored, then by scenario: the rule of VC4 of the value validation) are the games of the check, pooled over the games.`);
  out.push('');
  out.push(...table(['Scenario', 'Selected games', 'Student wins', 'Default H2 wins'], d.pc7.rows.map((r) => [r.scenario, r.games, r.studentWins, r.defaultWins])));
  out.push('');
  out.push(`Selected: ${d.pc7.games} games; the student wins ${d.pc7.studentWins}, the default H2 ${d.pc7.defaultWins} (${d.pc7.loss} fewer).`);
  out.push('');
  out.push('## Integrity (PC6)');
  out.push('');
  const i = v.integrity.student;
  out.push(`Student arm, over its ${v.student.games.planned} unique games: ${i.engineRejections} action(s) rejected by the engine (\`dispatchErrors\`), ${i.fallbacks} fall-back decision(s) to Heuristic 2 (\`searchStats.fallbacks\`), ${i.swallowedErrors} swallowed error(s) (\`searchStats.swallowedErrors\` and the engine's \`outcomeThrows\`; a scorer failure is counted here and not as a fall-back), ${v.student.games.failed} failed game(s), ${v.student.games.capped} capped game(s). Swallowed errors in the games of the other arms (informational): ${v.integrity.comparatorSwallowedErrors}. The engine diagnostics (\`dispatchErrors\`, \`outcomeThrows\`) are counted per game, not per seat: a rejection by the Heuristic 2 opponent inside a student game is charged to the student (the conservative reading, as in the value validation).`);
  out.push('');
  out.push(...failureSection(v));
  out.push(...protocolSection(v));
  out.push('## Limits');
  out.push('');
  out.push(
    'The student is trained on teacher states only (no correction of its own distribution shift: the states its own mistakes lead to are not in the data). The 13 scenarios outside the 14 `SEARCH_SCENARIOS` (the hidden-information and unrated ones) are not played by the student and the bot plays plain Heuristic 2 there. The results hold only for the 14 `SEARCH_SCENARIOS` and for the default Heuristic 2 opponent.',
  );
  out.push('');
  out.push(`Confidence intervals: the paired bootstrap is over (scenario, seed) clusters (the plain and the mirrored game of a seed in a scenario are one cluster; both arms of a comparison are resampled with the same cluster draw), seeded, 95% percentile intervals, ${v.config.resamples} resamples.`);
  out.push('');
  return `${out.join('\n')}\n`;
}

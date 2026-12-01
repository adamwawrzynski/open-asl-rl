import type { PpoValidationFile } from './ppo-run';

/** The markdown report of the PPO acceptance (`<out>/validation.md`, PPO-007), from `validation.json` alone. Deterministic: no clock, no random numbers. */

const f = (x: number | null | undefined, digits = 4): string => (x !== null && x !== undefined && Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
const sign = (x: number): string => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(4)}` : 'n/a');
const cell = (text: string): string => text.replace(/\|/g, '/');
const row = (cells: (string | number)[]): string => `| ${cells.map((c) => cell(String(c))).join(' | ')} |`;
const table = (head: string[], rows: (string | number)[][]): string[] => [row(head), row(head.map(() => '---')), ...rows.map(row)];
const mark = (s: string): string => s.toUpperCase();

export function renderPpoReport(v: PpoValidationFile): string {
  const out: string[] = [];
  const d = v.decision;
  const c = v.config;
  out.push(`# PPO acceptance: ${c.scenarioId} / ${c.side} (PPO-007)`);
  out.push('');
  out.push(`Outcome: **${mark(v.outcome)}**. ${v.summary}`);
  out.push('');
  out.push('## Provenance');
  out.push('');
  out.push(`Date: ${v.run.startedAt.slice(0, 10)}. Command: \`${v.run.command}\`. RL repository at \`${v.run.git.commit ?? 'unknown'}\`${v.run.git.dirty ? ` with a local diff (\`${v.run.git.diffHash ?? '?'}\`)` : ' (clean tree)'}; engine at \`${v.engine.commit ?? 'unknown'}\` (pin \`${v.engine.pin}\`).`);
  out.push(`Chosen checkpoint: \`${v.chosen.file}\` (sha256 \`${v.chosen.sha256}\`): run \`${v.chosen.runDir}\`, arm ${v.chosen.arm}, iteration ${v.chosen.iteration}, model \`${v.chosen.modelPath}\` (file sha256 \`${v.chosen.modelSha256}\`), config hash \`${v.chosen.configHash}\`.`);
  out.push(`Training run: id \`${String(v.trainingRun.id)}\`, status ${String(v.trainingRun.status)}, command \`${String(v.trainingRun.command)}\`.`);
  out.push(`Raw data: \`validation.json\`, \`games-*.jsonl.gz\` (full records with provenance), \`run.json\` in the output directory.`);
  out.push('');
  out.push('## Protocol');
  out.push('');
  out.push(
    `Seeds \`${c.seeds[0]}\` .. \`${c.seeds.at(-1)}\` (the acceptance family \`${c.seedPrefix}\`, disjoint from the training \`r6trn\` and selection \`r6sel\` seeds): ${c.clusters} seed clusters, each seed played plain and mirrored (one cluster), ` +
      `acceptGames ${c.acceptGames} games per cell. The learner plays side ${c.side} with the greedy \`imit\` bot of the chosen model; training opponent of the run: \`${c.trainingOpponent}\`, cell A (PA1) opponent: \`${c.cellAOpponent}\`${c.trainingOpponent === c.cellAOpponent ? '' : ' (they differ: reported, not refused)'}. ` +
      `Step cap ${c.maxSteps}, records \`${c.record}\`, ${c.workers} workers. Intervals: cluster bootstrap over the seed clusters, ${c.resamples} resamples, generator seed from \`${c.bootstrapSeed}\`; a draw or a capped game is not a win and stays in the denominator.`,
  );
  out.push('');
  out.push(`Thresholds (pre-registered): PA1 the lower bound of the learner's win rate against R1 \`heuristic\` is above ${c.thresholds.pa1.minLower}; PA2 (stretch) the same against \`mcts2@16\` above ${c.thresholds.pa2.minLower}; PA3 the win rate against \`pass\` (no threshold); the gains over default Heuristic 2 (no threshold).`);
  out.push('');
  out.push('## Cells');
  out.push('');
  out.push(
    ...table(
      ['Cell', 'Learner', 'Opponent', 'Games', 'Wins', 'Losses', 'Draws', 'Capped', 'No record', 'Swallowed errors / fall-backs', 'Win rate', 'Cluster 95% CI', 'Wilson 95%'],
      v.cells.map((x) => [`${x.id}: ${x.label}`, `\`${x.learner}\``, `\`${x.opponent}\``, x.games, x.wins, x.losses, x.draws, x.capped, x.failed, x.swallowedErrors, f(x.winRate), `[${f(x.ciLo)}, ${f(x.ciHi)}]`, `[${f(x.wilsonLo)}, ${f(x.wilsonHi)}]`]),
    ),
  );
  out.push('');
  out.push('## Criteria');
  out.push('');
  out.push(
    ...table(
      ['Criterion', 'Status', 'Threshold', 'Win rate', 'Lower bound', 'Upper bound', 'Reason'],
      [
        ['PA1 (criterion): vs R1', mark(d.pa1.status), `lower bound > ${d.pa1.threshold}`, f(d.pa1.rate), f(d.pa1.lo), f(d.pa1.hi), d.pa1.reason],
        ['PA2 (stretch): vs mcts2@16', mark(d.pa2.status), `lower bound > ${d.pa2.threshold}`, f(d.pa2.rate), f(d.pa2.lo), f(d.pa2.hi), d.pa2.reason],
        ['PA3: vs pass', mark(d.pa3.status), 'none', f(d.pa3.rate), f(d.pa3.lo), f(d.pa3.hi), d.pa3.reason],
      ],
    ),
  );
  out.push('');
  out.push('## Gain over the reference (default heuristic2 on the same seeds and cells)');
  out.push('');
  out.push(
    ...table(
      ['Against', 'Learner', 'heuristic2', 'Gain', 'Paired cluster 95% CI', 'Clusters'],
      [
        ['R1 heuristic (A - D1)', f(d.gains.r1.learnerRate), f(d.gains.r1.referenceRate), sign(d.gains.r1.gain), `[${f(d.gains.r1.lo)}, ${f(d.gains.r1.hi)}]`, d.gains.r1.clusters],
        ['mcts2@16 (B - D2)', f(d.gains.mcts2.learnerRate), f(d.gains.mcts2.referenceRate), sign(d.gains.mcts2.gain), `[${f(d.gains.mcts2.lo)}, ${f(d.gains.mcts2.hi)}]`, d.gains.mcts2.clusters],
      ],
    ),
  );
  out.push('');
  out.push(`Completeness: ${d.completeness.reason}.`);
  if (v.failures.length > 0) {
    out.push('');
    out.push(...table(['Cell', 'Seed', 'Mirror', 'Reason', 'Error'], v.failures.map((x) => [x.cell, x.seed, x.mirror ? 'yes' : 'no', x.reason, x.error])));
  }
  out.push('');
  out.push(
    'Once per cell: the verdict is recorded here and the choice in the run directory; another --out or another choice for the same run is refused. While the verdict is open (PA1 insufficient: a game of cell A without a record; or another cell incomplete) the same --out may be run again: it plays the games without a record on the same seeds (no seed cluster is ever added), and a decided PA1 is final and carried over unchanged. A decided and complete verdict is never run again.',
  );
  return `${out.join('\n')}\n`;
}

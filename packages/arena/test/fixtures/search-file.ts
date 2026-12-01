import { SEARCH_ARM_SEEDS, SEARCH_SCENARIOS, searchCanaries } from '../../src/validate/search-plan';
import type { SearchValidationFile } from '../../src/validate/search-run';
import { SEARCH_THRESHOLDS, armRow, decideSearch, evaluateSearchCandidate, type SearchEvidence, type SearchGame, type StatsFn } from '../../src/validate/search-verdicts';

/** A hand-made validation file of the search validation, with the verdicts of `evaluateSearchCandidate` on stub numbers. */

export function gamesOf(seeds: number, win: (scenario: string, k: number, mirror: boolean) => boolean, cost = 1): SearchGame[] {
  const out: SearchGame[] = [];
  for (const scenario of SEARCH_SCENARIOS) {
    for (let k = 0; k < seeds; k++) for (const mirror of [false, true]) out.push({ scenario, seed: `sval-${k}`, mirror, win: win(scenario, k, mirror), capped: false, failed: false, coreSeconds: cost + k / 10 });
  }
  return out;
}

export function evidenceOf(over: Partial<SearchEvidence> = {}): SearchEvidence {
  const same = (seeds: number, p: number): { cand: SearchGame[]; def: SearchGame[] } => ({ cand: gamesOf(seeds, (_, k) => k % 10 < p * 10, 40), def: gamesOf(seeds, (_, k) => k % 10 < p * 10, 3) });
  return { sv1: same(22, 0.5), sv2: same(14, 0.8), sv4: same(14, 0.4), t1: null, canaries: searchCanaries(), swallowedErrors: 0, candidateCapped: 0, defaultFailed: 0, defaultCapped: 0, candidateFailed: 0, comparatorFailed: 0, comparatorCapped: 0, ...over };
}

export const stubStats = (table: Record<string, { diff: number; lo: number }> = {}): StatsFn => (pairs, name) => {
  const row = { SV1: { diff: 0.07, lo: 0.02 }, 'SV1-t1': { diff: 0.03, lo: 0.01 }, SV2: { diff: 0, lo: -0.01 }, SV4: { diff: 0, lo: -0.02 }, ...table }[name] ?? { diff: 0, lo: 0 };
  return { n: pairs.length, diff: row.diff, lo: row.lo, hi: row.lo + 0.1 };
};

const SPEC = 'mcts2+eyJzaW1zIjozMn0';
const HASH = 'a1b2c3d4e5f6';

export function searchFileOf(o: { evidence?: SearchEvidence; table?: Record<string, { diff: number; lo: number }>; curve?: boolean; exploratoryOnly?: boolean; failures?: SearchValidationFile['failures'] } = {}): SearchValidationFile {
  const e = o.evidence ?? evidenceOf();
  const verdicts = evaluateSearchCandidate(e, { seed: 'sval|mcts2', stats: stubStats(o.table) });
  const decision = decideSearch(verdicts, { spec: SPEC, paramsHash: HASH, budget: 32 });
  const arms: SearchValidationFile['arms'] = [
    { arm: 'SV1', bot: 'default', spec: 'heuristic2', ...armRow(e.sv1.def) },
    { arm: 'SV1', bot: 'mcts2', spec: SPEC, ...armRow(e.sv1.cand) },
    ...(e.t1 !== null ? [{ arm: 'SV1' as const, bot: 't1', spec: 'heuristic2-t1', ...armRow(e.t1) }] : []),
    { arm: 'SV2', bot: 'default', spec: 'heuristic2', ...armRow(e.sv2.def) },
    { arm: 'SV2', bot: 'mcts2', spec: SPEC, ...armRow(e.sv2.cand) },
    { arm: 'SV4', bot: 'default', spec: 'heuristic2', ...armRow(e.sv4.def) },
    { arm: 'SV4', bot: 'mcts2', spec: SPEC, ...armRow(e.sv4.cand) },
  ];
  const sv1Scenarios = SEARCH_SCENARIOS.map((scenario) => {
    const own = (list: SearchGame[]) => list.filter((g) => g.scenario === scenario);
    return { scenario, games: own(e.sv1.cand).length, candWins: own(e.sv1.cand).filter((g) => g.win).length, defWins: own(e.sv1.def).filter((g) => g.win).length, t1Wins: e.t1 === null ? null : own(e.t1).filter((g) => g.win).length };
  });
  const curveRow = (label: string, spec: string, kind: string, sims: number | null, games: SearchGame[], gain: number) => ({ label, spec, kind, sims, ...armRow(games), gain, ciLo: gain - 0.05, ciHi: gain + 0.05 });
  const seven = (list: SearchGame[]) => list.filter((g) => Number(g.seed.split('-')[1]) < 7);
  const curve: SearchValidationFile['curve'] =
    o.curve === false
      ? null
      : {
          seeds: 7,
          rows: [
            curveRow('default', 'heuristic2', 'default', null, seven(e.sv1.def), 0),
            curveRow('greedy2', 'greedy2+eyJrIjozfQ', 'exploratory', null, gamesOf(7, (_, k) => k % 10 < 6, 5), 0.01),
            curveRow('mcts2@8', 'mcts2+eyJzaW1zIjo4fQ', 'exploratory', 8, gamesOf(7, (_, k) => k % 10 < 6, 10), 0.04),
            curveRow('mcts2', SPEC, 'candidate', 32, seven(e.sv1.cand), 0.07),
            curveRow('mcts2@128', 'mcts2+eyJzaW1zIjoxMjh9', 'exploratory', 128, gamesOf(7, (_, k) => k % 10 < 7, 160), 0.09),
          ],
        };
  return {
    version: 1,
    mode: 'search',
    exploratoryOnly: o.exploratoryOnly ?? false,
    run: { id: 'r1', command: 'pnpm arena validate --mode search --out out', argv: [], cwd: '/w', params: {}, startedAt: '2026-11-25T08:00:00.000Z', env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null }, git: { commit: 'cafe123', branch: 'feat/r3-search', dirty: true, diffHash: 'dddd' }, engineGit: { commit: '078a6ff674d93cf7109f9d547703fc45845ba19d', branch: null, dirty: false, diffHash: null }, diffFile: 'diffs/dddd.patch' },
    engine: { commit: '078a6ff674d93cf7109f9d547703fc45845ba19d', pin: '078a6ff674d93cf7109f9d547703fc45845ba19d' },
    config: {
      seedPrefix: 'sval',
      record: 'actions',
      los: 'grid',
      maxSteps: 3000,
      taskTimeoutMs: 1_800_000,
      workers: 5,
      resamples: 10000,
      thresholds: SEARCH_THRESHOLDS,
      armSeeds: { ...SEARCH_ARM_SEEDS },
      curveSeeds: 7,
      experimentConfig: { file: 'experiments/r3-search.json', primaryBudget: 32, grid: [8, 32, 128], enginePin: '078a6ff674d93cf7109f9d547703fc45845ba19d' },
    },
    plan: { primaryGames: 2408, exploratoryGames: 588, totalGames: 2996, perArm: { sv1: 616, sv2: 392, sv4: 392 }, uniquePerBot: { default: 1008, mcts2: 1400 }, estCoreSeconds: 90000 },
    canaries: { source: 'pre-registered survey list restricted to the 14 SEARCH_SCENARIOS', scenarios: searchCanaries() },
    bots: [
      { label: 'default', spec: 'heuristic2', fingerprint: 'heuristic2@2.1#default', kind: 'default' },
      { label: 'mcts2', spec: SPEC, fingerprint: `mcts2@1#${HASH}`, kind: 'candidate' },
    ],
    candidate: o.exploratoryOnly
      ? null
      : {
          spec: SPEC,
          fingerprint: `mcts2@1#${HASH}`,
          paramsHash: HASH,
          budget: 32,
          games: { planned: 1400, failed: e.candidateFailed, capped: e.candidateCapped, swallowedErrors: e.swallowedErrors },
          searchStats: { games: 1400, searches: 5000, rollouts: 160000, wallMs: 3_000_000, fallbacks: 0, swallowedErrors: e.swallowedErrors, truncatedRollouts: 12 },
          verdicts,
          verdict: verdicts.verdict,
          accepted: verdicts.accepted,
          message: verdicts.message,
          provenance: { engineCommit: '078a6ff674d9', gitCommit: 'cafe123', gitBranch: 'feat/r3-search', gitDirty: true, gitDiffHash: 'dddd', diffFile: 'diffs/dddd.patch', command: 'pnpm arena validate --mode search --out out', runId: 'r1' },
        },
    arms: o.exploratoryOnly ? [] : arms,
    sv1Scenarios: o.exploratoryOnly ? [] : sv1Scenarios,
    failures: o.failures ?? [],
    decision: o.exploratoryOnly ? null : decision,
    curve,
    summary: o.exploratoryOnly ? 'exploratory curve only: no acceptance is judged' : decision.summary,
  };
}

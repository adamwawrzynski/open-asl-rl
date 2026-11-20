import type { CandidateReport, ValidationFile } from '../../src/validate/run';
import { THRESHOLDS, type CandidateVerdict } from '../../src/validate/verdicts';
import { CANARIES } from './validation-evidence';

export const games = { planned: 2540, failed: 0, capped: 0, swallowedErrors: 0 };

export function report(rank: number, hash: string, verdicts: CandidateVerdict): CandidateReport {
  return {
    rank,
    hash,
    spec: `heuristic2+spec${rank}`,
    source: { generation: 10, index: rank, objective: 0.6 },
    overrides: { wKill: 2.5 },
    params: {} as CandidateReport['params'],
    genes: [{ name: 'wKill', default: 1.2, value: 2.5, lo: 0, hi: 4, move: 0.325 }],
    games,
    verdicts,
    verdict: verdicts.verdict,
    accepted: verdicts.accepted,
    provenance: { engineCommit: '53dda1f', gitCommit: 'cafe123', gitBranch: 'b', gitDirty: true, gitDiffHash: 'dddd', diffFile: 'diffs/dddd.patch', command: 'pnpm arena validate x', runId: 'r1' },
  };
}

export function fileOf(candidates: CandidateReport[]): ValidationFile {
  const accepted = candidates.filter((c) => c.accepted).map((c) => c.hash);
  return {
    version: 1,
    run: { id: 'r1', command: 'pnpm arena validate x', argv: [], cwd: '/w', params: {}, startedAt: '2026-11-21T08:00:00.000Z', env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null }, git: { commit: 'cafe123', branch: 'b', dirty: true, diffHash: 'dddd' }, engineGit: { commit: '53dda1f', branch: null, dirty: false, diffHash: null }, diffFile: 'diffs/dddd.patch' },
    campaign: { file: '/c/history.jsonl', runJson: '/c/run.json', engineCommit: '53dda1f', top: 3 },
    config: { seedPrefix: 'val', record: 'actions', maxSteps: 3000, taskTimeoutMs: 120000, workers: 6, resamples: 2000, thresholds: THRESHOLDS, armSeeds: { v1: 20, v2: 10, v3: 10, v4: 25, v5: 10, v6: 10 } },
    canaries: CANARIES,
    canarySource: '--canaries',
    plan: { perArm: { v1: 1000, v2: 500, v3: 60, v4: 200, v5: 500, v6: 500 }, uniquePerBot: { default: 2040 }, totalGames: 7120, estCoreSeconds: 10500 },
    default: { hash: 'defhash', spec: 'heuristic2', games },
    candidates,
    accepted,
    summary: accepted.length > 0 ? `accepted: ${accepted.join(', ')}` : 'no accepted improvement',
  };
}


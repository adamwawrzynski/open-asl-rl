import { FIX_ARM_SEEDS, FIX_FLAGS, fullCandidate, singleFlagCandidates, type FixFlag } from '../../src/validate/fixes-plan';
import type { FixesCandidateReport, FixesValidationFile } from '../../src/validate/fixes-run';
import { FIX_THRESHOLDS, decideFixes, evaluateFixesCandidate, type FixesEvidence } from '../../src/validate/fixes-verdicts';
import { passingEvidence } from './fixes-evidence';

export const games = { planned: 4000, failed: 0, capped: 0, swallowedErrors: 0 };

const provenance = { engineCommit: '0123456789ab', gitCommit: 'cafe123', gitBranch: 'feat/h2-fixes', gitDirty: true, gitDiffHash: 'dddd', diffFile: 'diffs/dddd.patch', command: 'pnpm arena validate --mode fixes --out out', runId: 'r1' };

/** One candidate report from evidence (`full`, or a flag name). */
export function reportOf(label: string, evidence: FixesEvidence = passingEvidence(), over: Partial<FixesCandidateReport> = {}): FixesCandidateReport {
  const verdicts = evaluateFixesCandidate(evidence, { seed: `fixv|${label}`, resamples: 300, ...(label === 'full' ? {} : { flag: label as FixFlag }) });
  const c = label === 'full' ? fullCandidate() : singleFlagCandidates().find((x) => x.label === label)!;
  return { label, flags: c.flags, spec: c.spec, overrides: c.overrides, games, verdicts, verdict: verdicts.verdict, accepted: verdicts.accepted, message: verdicts.message, provenance, ...over };
}

/** A validation file of the given candidates (the first is the full one); the decision follows `decideFixes`. */
export function fixesFileOf(candidates: FixesCandidateReport[]): FixesValidationFile {
  const full = candidates[0]!;
  const singles = candidates.slice(1);
  const decision = decideFixes(full.verdicts, singles.length === 6 ? (Object.fromEntries(singles.map((s) => [s.label, s.verdicts])) as Record<FixFlag, FixesCandidateReport['verdicts']>) : undefined);
  const plan = { totalGames: 7500, perArm: { f1: 1000, f2: 1000, f3h2: 500, f3r1: 500, f4att: 500, f4def: 500 }, uniquePerBot: { default: 3500, full: 4000 }, estCoreSeconds: 11000 };
  return {
    version: 1,
    mode: 'fixes',
    run: { id: 'r1', command: 'pnpm arena validate --mode fixes --out out', argv: [], cwd: '/w', params: {}, startedAt: '2026-11-24T08:00:00.000Z', env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null }, git: { commit: 'cafe123', branch: 'feat/h2-fixes', dirty: true, diffHash: 'dddd' }, engineGit: { commit: '0123456789ab', branch: null, dirty: false, diffHash: null }, diffFile: 'diffs/dddd.patch' },
    engine: { commit: '0123456789ab', pin: null },
    config: { seedPrefix: 'fixv', record: 'actions', maxSteps: 3000, taskTimeoutMs: 120000, workers: 5, resamples: 10000, thresholds: FIX_THRESHOLDS, armSeeds: { ...FIX_ARM_SEEDS } },
    plan: { full: plan, ...(singles.length > 0 ? { flags: { ...plan, totalGames: 27500, uniquePerBot: { default: 3500, ...Object.fromEntries(FIX_FLAGS.map((f) => [f, 4000])) } } } : {}) },
    default: { spec: 'heuristic2', games: { ...games, planned: 3500 } },
    candidates,
    fallback: singles.length > 0,
    decision,
    accepted: decision.acceptedFlags,
    summary: decision.summary,
  };
}

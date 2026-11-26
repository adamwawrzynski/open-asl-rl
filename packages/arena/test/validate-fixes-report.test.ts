import { describe, expect, it } from 'vitest';
import { FIX_FLAGS } from '../src/validate/fixes-plan';
import { renderFixesReport } from '../src/validate/fixes-report';
import { TRIO, fixArm, passingEvidence, tie, type Rule } from './fixtures/fixes-evidence';
import { fixesFileOf, reportOf } from './fixtures/fixes-file';

const regress: Rule = (s, i) => (TRIO.includes(s) && i < 8 ? [true, false] : s === 'lma-2' && i < 4 ? [false, true] : tie(s, i));
const rejectedEvidence = () => passingEvidence({ f1: fixArm({ seeds: 20, rule: regress }) });

describe('the fixes report', () => {
  it('[FIX-008] an accepted full candidate: the result, the verdict table, the numbers with their intervals and the exact command', () => {
    const md = renderFixesReport(fixesFileOf([reportOf('full')]));
    expect(md).toContain('FIX-008');
    expect(md).toMatch(/accepted/i);
    expect(md).toContain('heuristic2-f1');
    for (const id of ['F1', 'F2', 'F3', 'F4', 'F5']) expect(md).toContain(id);
    expect(md).toMatch(/\| full \|/);
    expect(md).toMatch(/\| full \| PASS \| PASS \| PASS \| PASS \| PASS \| accepted \|/);
    expect(md).toMatch(/paired 95% interval \[/);
    expect(md).toContain('sk-s31');
    expect(md).toContain('lma-6');
    expect(md).toContain('pnpm arena validate --mode fixes --out out');
    expect(md).toContain('fixv-0');
    expect(md).not.toContain('single-flag variants');
  });

  it('[FIX-008] the F5 table has the 25 rated scenarios and names the scenario that regresses', () => {
    const md = renderFixesReport(fixesFileOf([reportOf('full', rejectedEvidence())]));
    expect(md).toMatch(/\| lma-2 \| 40 \| .* \| FAIL \|/);
    expect(md).toMatch(/regress[^\n]*lma-2/i);
    expect(md).toContain('rejected');
    expect(md.match(/\| (demo-armor|sk-s7|sk-s28|lma-10) \| 40 \|/g)).toHaveLength(4);
    expect(md).toMatch(/no accepted improvement|each flag/); // a rejected full candidate leads to the flag-by-flag stage
  });

  it('[FIX-008] the failed and capped games of the default and of the candidate are reported, with the rerun wording for insufficient data', () => {
    const c = reportOf('full', passingEvidence({ candidateFailed: 2, defaultCapped: 1 }), { games: { planned: 4000, failed: 2, capped: 0, swallowedErrors: 0 } });
    const file = fixesFileOf([c]);
    file.default.games = { planned: 3500, failed: 0, capped: 1, swallowedErrors: 0 };
    const md = renderFixesReport(file);
    expect(md).toContain('insufficient data (rerun the same --out)');
    expect(md).toMatch(/2 failed/);
    expect(md).toMatch(/1 capped/);
  });

  it('[FIX-008] with the flag-by-flag stage: one row per flag after the full candidate, the accepted subset and the heuristic2-f1 it becomes', () => {
    const rejected = reportOf('full', rejectedEvidence());
    const singles = FIX_FLAGS.map((f) => reportOf(f, f === 'fixLosFp' || f === 'fixClearPosture' ? passingEvidence() : passingEvidence({ swallowedErrors: 1 })));
    const md = renderFixesReport(fixesFileOf([rejected, ...singles]));
    expect(md).toMatch(/accepted subset/);
    expect(md).toContain('fixLosFp, fixClearPosture');
    expect(md).toContain('heuristic2-f1');
    for (const f of FIX_FLAGS) expect(md).toMatch(new RegExp(`\\| ${f} \\|`));
    expect(md).toMatch(/\| fixVehicleInTarget \| .*rejected \|/);
  });

  it('[FIX-008] says "no accepted improvement" when no flag passes alone', () => {
    const rejected = reportOf('full', rejectedEvidence());
    const singles = FIX_FLAGS.map((f) => reportOf(f, passingEvidence({ swallowedErrors: 1 })));
    const md = renderFixesReport(fixesFileOf([rejected, ...singles]));
    expect(md).toContain('no accepted improvement');
    expect(md).not.toContain('accepted subset:');
  });

  it('[FIX-008] is deterministic: the same file gives the same report', () => {
    const file = fixesFileOf([reportOf('full')]);
    expect(renderFixesReport(file)).toBe(renderFixesReport(file));
  });

  it('[FIX-008] names the target clauses that are not applicable to a flag alone, with the reason, and does not call them a pass', () => {
    const rejected = reportOf('full', rejectedEvidence());
    const singles = FIX_FLAGS.map((f) => reportOf(f, passingEvidence()));
    const md = renderFixesReport(fixesFileOf([rejected, ...singles]));
    expect(md).toMatch(/fixOwnMeleeFire[^\n]*not applicable/i);
    expect(md).toMatch(/the target clause \(gain in sk-s31, lma-4, sk-s33\) is not applicable for fixClearPosture: its fix targets none of them/);
    expect(md).toMatch(/lma-6: the clause is not applicable for fixLosFp: its fix does not target lma-6/);
    expect(md).toMatch(/not applicable for this flag/);
    expect(md).toMatch(/fixes at which clause|Target clauses/i);
  });

  it('[FIX-008] the full candidate\'s report has no not-applicable clause', () => {
    const md = renderFixesReport(fixesFileOf([reportOf('full')]));
    expect(md).not.toContain('Target clauses');
    expect(md).not.toMatch(/not applicable for fix/);
    expect(md).not.toContain('target clause: not applicable');
  });

  it('[FIX-008] states the verdict precedence and the pooled reading of F1 in the report', () => {
    const md = renderFixesReport(fixesFileOf([reportOf('full')]));
    expect(md).toMatch(/a capped game of the candidate is "rejected"; otherwise any failed game of the candidate or of the default, or a capped game of the default, is "insufficient data \(rerun the same --out\)" whatever the checks say/);
    expect(md).toMatch(/Precedence: \(1\)/);
    expect(md).not.toMatch(/any failed check rejects;/);
    expect(md).toMatch(/not scenario by scenario/);
  });
});

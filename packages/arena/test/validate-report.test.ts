import { describe, expect, it } from 'vitest';
import { HELD_OUT_SCENARIOS } from '../src/tune/config';
import { renderValidationReport } from '../src/validate/report';
import { evaluateCandidate } from '../src/validate/verdicts';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import { CANARIES, arm, evidence } from './fixtures/validation-evidence';
import { fileOf, report } from './fixtures/validation-file';

const passing = evaluateCandidate(evidence(), { seed: 'a', resamples: 300 });
const canaryReject = evaluateCandidate(evidence({ v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-2': 4 } }) }), { seed: 'b', resamples: 300 });
const insufficient = evaluateCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 40, down: 10 }) }), { seed: 'c', resamples: 300 });

describe('the validation report', () => {
  it('[TUN-007] Accept: names the accepted vector and its hash', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    expect(md).toMatch(/accepted/i);
    expect(md).toContain('aaaa1111bbbb2222');
    expect(md).not.toMatch(/no accepted improvement/);
    expect(md).toContain('wKill');
  });

  it('[TUN-007] no candidate passes: reports "no accepted improvement" with the numbers', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', canaryReject), report(2, 'cccc3333dddd4444', insufficient)]));
    expect(md).toMatch(/no accepted improvement/);
    expect(md).toContain('lma-2'); // the canary that failed
    expect(md).toMatch(/16 wins/);
    expect(md).toMatch(/insufficient data/);
    expect(md).toContain('aaaa1111bbbb2222');
    expect(md).toContain('cccc3333dddd4444');
  });

  it('[TUN-007] states the scope, the seed prefix, the engine pin and the git state', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    expect(md).toContain('val-');
    expect(md).toContain('53dda1f');
    expect(md).toContain('cafe123');
    expect(md).toMatch(/dirty|local diff/i);
    expect(md).toContain('2000');
  });

  it('[TUN-007] shows every verdict V1 to V6 and the thresholds', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    for (const id of ['V1', 'V2', 'V3', 'V4', 'V5', 'V6']) expect(md).toContain(id);
    expect(md).toContain('0.05');
    expect(md).toContain('0.03');
  });

  it('[TUN-007] lists every held-out scenario of V4 and the canary table of V3', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    for (const id of HELD_OUT_SCENARIOS) expect(md).toContain(id);
    for (const id of CANARIES) expect(md).toContain(id);
  });

  it('[TUN-007] says what the interpretations are (the points the requirement leaves open)', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    expect(md).toMatch(/interpretation/i);
    expect(md).toMatch(/V6/);
  });

  it('[TUN-007] is deterministic: the same file gives the same text', () => {
    const f = fileOf([report(1, 'aaaa1111bbbb2222', passing)]);
    expect(renderValidationReport(f)).toBe(renderValidationReport(f));
  });

  it('[TUN-007] states the noise of V4 (no tolerance, 200 games)', () => {
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', passing)]));
    expect(md).toMatch(/V4[^\n]*standard error|standard error[^\n]*V4/i);
    expect(md).toMatch(/about half/i);
  });

  it('[TUN-007] shows the failed, capped and error counts of the default in the result section', () => {
    const f = fileOf([report(1, 'aaaa1111bbbb2222', passing)]);
    f.default.games = { planned: 2040, failed: 2, capped: 1, swallowedErrors: 0 };
    const md = renderValidationReport(f);
    const result = md.slice(md.indexOf('## Result'), md.indexOf('## Protocol'));
    expect(result).toMatch(/default[^\n]*2 failed[^\n]*1 capped/i);
  });

  it('[TUN-007] an incomplete candidate says "insufficient data (rerun the same --out)"', () => {
    const v = evaluateCandidate(evidence({ defaultFailed: 1 }), { seed: 'd', resamples: 300 });
    const md = renderValidationReport(fileOf([report(1, 'aaaa1111bbbb2222', v)]));
    expect(md).toMatch(/rerun the same --out/);
    expect(md).toMatch(/no accepted improvement/);
  });

  it('[TUN-007] prints the advisory canary comparison and says it does not gate acceptance', () => {
    const f = fileOf([report(1, 'aaaa1111bbbb2222', passing)]);
    f.canaryAdvisory = { source: '/runs/vspass', derived: ['sk-s7', 'lma-2'], onlyDerived: ['sk-s7'], onlyUsed: ['demo-armor'] };
    const md = renderValidationReport(f);
    expect(md).toMatch(/advisory/i);
    expect(md).toContain('/runs/vspass');
    expect(md).toContain('sk-s7');
    expect(md).toContain('demo-armor');
  });
});

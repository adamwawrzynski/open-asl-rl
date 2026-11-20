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
});

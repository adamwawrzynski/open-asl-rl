import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_H2_LEADERBOARD, loadH2Leaderboard, resolveTeacher, type H2Leaderboard } from '../src/imitation/teacher';
import { encodeVariant } from '../src/variant';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-teacher-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const R3_CONFIG = { primaryBudget: 16, grid: [8, 16, 128], p90CoreSecondsPerGame: { 4: 73, 8: 164, 16: 281, 32: 485, 128: 1963 }, maxP90CoreSeconds: 300, enginePin: PIN, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };
const SPEC16 = encodeVariant('mcts2', { sims: 16 });
const HASH = 'ddbffe80797bb7831780c906b99a7b9c8a7d06167e1c247ce11d5604da260d89';

function write(name: string, data: unknown): string {
  const p = join(dir, name);
  writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
  return p;
}

/** The part of the R3 `validation.json` (SearchValidationFile) that the teacher rule reads. */
function verdict(over: { accepted?: boolean; verdict?: string; budget?: number; spec?: string; mode?: string; candidate?: null } = {}): unknown {
  const accepted = over.accepted ?? true;
  return {
    version: 1,
    mode: over.mode ?? 'search',
    exploratoryOnly: false,
    run: { id: '20261120-101500-abcd' },
    candidate:
      over.candidate === null
        ? null
        : { spec: over.spec ?? SPEC16, paramsHash: HASH, budget: over.budget ?? 16, verdict: over.verdict ?? (accepted ? 'accepted' : 'rejected'), accepted, message: accepted ? 'accepted' : 'rejected' },
  };
}

describe('[IME-001] teacher resolution: accepted R3 verdict', () => {
  it('gives mcts2 at the primary budget of the R3 config, with the validation record as its source', () => {
    const r3 = write('r3-search.json', R3_CONFIG);
    const val = write('validation.json', verdict());
    const t = resolveTeacher({ r3Config: r3, r3Validation: val });
    expect(t.id).toBe('mcts2');
    expect(t.spec).toBe(SPEC16);
    expect(t.spec).toBe('mcts2+eyJzaW1zIjoxNn0');
    expect(t.source).toContain('R3 accepted verdict');
    expect(t.source).toContain(val);
    expect(t.source).toContain('20261120-101500-abcd');
    expect(t.reason).toMatch(/primary budget 16/);
    expect(Object.keys(t).sort()).toEqual(['id', 'reason', 'source', 'spec']);
  });

  it('follows the primary budget of the config, not a fixed 16', () => {
    const r3 = write('r3-search.json', { ...R3_CONFIG, primaryBudget: 32, grid: [8, 32, 128] });
    const val = write('validation.json', verdict({ budget: 32, spec: encodeVariant('mcts2', { sims: 32 }) }));
    expect(resolveTeacher({ r3Config: r3, r3Validation: val }).spec).toBe(encodeVariant('mcts2', { sims: 32 }));
  });

  it('refuses a verdict that was reached at another budget than the config names (the records would not describe the teacher)', () => {
    const r3 = write('r3-search.json', R3_CONFIG);
    const val = write('validation.json', verdict({ budget: 32, spec: encodeVariant('mcts2', { sims: 32 }) }));
    expect(() => resolveTeacher({ r3Config: r3, r3Validation: val })).toThrow(/32.*16|16.*32/);
  });

  it('refuses an accepted verdict whose R3 config is unusable (partial), instead of falling back silently', () => {
    const r3 = write('r3-search.json', { ...R3_CONFIG, partial: true });
    const val = write('validation.json', verdict());
    expect(() => resolveTeacher({ r3Config: r3, r3Validation: val })).toThrow(/partial/);
  });
});

describe('[IME-001] teacher resolution: not accepted, missing or unreadable R3 verdict', () => {
  const r3 = (): string => write('r3-search.json', R3_CONFIG);

  it('a rejected verdict gives the best registered Heuristic 2 variant, with a source that names the leaderboard and the verdict', () => {
    const val = write('validation.json', verdict({ accepted: false }));
    const t = resolveTeacher({ r3Config: r3(), r3Validation: val });
    expect(t.id).toBe('heuristic2-t0');
    expect(t.spec).toBe('heuristic2-t0');
    expect(t.source).toContain(DEFAULT_H2_LEADERBOARD.source);
    expect(t.reason).toMatch(/not accepted|rejected/);
    expect(t.reason).toContain('rejected');
  });

  it('insufficient data is not an acceptance either', () => {
    const val = write('validation.json', verdict({ accepted: false, verdict: 'insufficient data' }));
    expect(resolveTeacher({ r3Config: r3(), r3Validation: val }).id).toBe('heuristic2-t0');
  });

  it('a missing verdict file (or none given) gives the Heuristic 2 variant and says there is no R3 verdict', () => {
    for (const val of [join(dir, 'nowhere.json'), undefined]) {
      const t = resolveTeacher({ r3Config: r3(), fallback: 'h2', ...(val !== undefined ? { r3Validation: val } : {}) });
      expect(t.id).toBe('heuristic2-t0');
      expect(t.reason).toMatch(/no R3 verdict/);
    }
  });

  it('an exploratory-only file (no candidate verdict) is no verdict', () => {
    const val = write('validation-exploratory.json', verdict({ candidate: null }));
    const t = resolveTeacher({ r3Config: r3(), r3Validation: val, fallback: 'h2' });
    expect(t.id).toBe('heuristic2-t0');
    expect(t.reason).toMatch(/no R3 verdict/);
  });

  it('a verdict file that exists but is not a search validation, or is not JSON, is refused, never read as "not accepted"', () => {
    expect(() => resolveTeacher({ r3Config: r3(), r3Validation: write('v.json', verdict({ mode: 'value' })) })).toThrow(/v\.json.*search/);
    expect(() => resolveTeacher({ r3Config: r3(), r3Validation: write('bad.json', '{ nope') })).toThrow(/bad\.json.*JSON/);
  });

  it('the R3 config is not read when the verdict is not accepted (a missing config is fine for the fall-back)', () => {
    const val = write('validation.json', verdict({ accepted: false }));
    expect(resolveTeacher({ r3Config: join(dir, 'absent.json'), r3Validation: val }).id).toBe('heuristic2-t0');
  });
});

describe('[IME-001] the best Heuristic 2 variant of the leaderboard', () => {
  const lb = (variants: H2Leaderboard['variants']): H2Leaderboard => ({ source: 'the committed R2 leaderboard (test)', variants });

  it('is the registered variant with the highest attacker win rate; a variant that is not registered is skipped', () => {
    const t = resolveTeacher({
      fallback: 'h2',
      r3Config: join(dir, 'absent.json'),
      h2Leaderboard: lb([
        { id: 'heuristic2-zz', attackerWinRate: 0.9 },
        { id: 'heuristic2-d1', attackerWinRate: 0.4 },
        { id: 'heuristic2-t0', attackerWinRate: 0.6 },
        { id: 'heuristic2-f1', attackerWinRate: 0.5 },
      ]),
    });
    expect(t.id).toBe('heuristic2-t0');
    expect(t.source).toContain('the committed R2 leaderboard (test)');
    expect(t.source).toContain('0.6');
  });

  it('a tie goes to the earlier entry', () => {
    const t = resolveTeacher({ r3Config: join(dir, 'absent.json'), fallback: 'h2', h2Leaderboard: lb([{ id: 'heuristic2-f1', attackerWinRate: 0.5 }, { id: 'heuristic2-t0', attackerWinRate: 0.5 }]) });
    expect(t.id).toBe('heuristic2-f1');
  });

  it('refuses a leaderboard without a registered variant: there is no teacher', () => {
    expect(() => resolveTeacher({ r3Config: join(dir, 'absent.json'), fallback: 'h2', h2Leaderboard: lb([{ id: 'heuristic2-zz', attackerWinRate: 0.9 }]) })).toThrow(/no registered Heuristic 2 variant/);
  });

  it('only a plain id of Heuristic 2 can be the fall-back teacher (not the default: it is the opponent of the data play)', () => {
    expect(() => resolveTeacher({ r3Config: join(dir, 'absent.json'), fallback: 'h2', h2Leaderboard: lb([{ id: 'heuristic2', attackerWinRate: 0.9 }]) })).toThrow(/no registered Heuristic 2 variant/);
  });
});

describe('[IME-001] the leaderboard file of the fall-back', () => {
  it('reads { source, variants: [{ id, attackerWinRate }] }, a null rate included', () => {
    const p = write('lb.json', { source: 'the R2 leaderboard', variants: [{ id: 'heuristic2-t0', attackerWinRate: 0.61 }, { id: 'heuristic2-f1', attackerWinRate: null }] });
    expect(loadH2Leaderboard(p)).toEqual({ source: 'the R2 leaderboard', variants: [{ id: 'heuristic2-t0', attackerWinRate: 0.61 }, { id: 'heuristic2-f1', attackerWinRate: null }] });
  });

  it('refuses a missing file, a file that is not JSON, a missing source and a variant of the wrong shape, naming the file', () => {
    expect(() => loadH2Leaderboard(join(dir, 'absent.json'))).toThrow(/absent\.json/);
    expect(() => loadH2Leaderboard(write('bad.json', '{ nope'))).toThrow(/bad\.json.*JSON/);
    expect(() => loadH2Leaderboard(write('nosource.json', { variants: [] }))).toThrow(/nosource\.json.*source/);
    expect(() => loadH2Leaderboard(write('shape.json', { source: 's', variants: [{ id: 'heuristic2-t0', attackerWinRate: 'high' }] }))).toThrow(/shape\.json.*variants\[0\]/);
  });
});

describe('[IME-001] no verdict is not a rejected verdict: the fall-back must be asked for', () => {
  const r3 = (): string => write('r3-search.json', R3_CONFIG);

  it('no verdict given, a missing verdict file and an exploratory-only file are refused without fallback "h2", saying why', () => {
    const expl = write('validation-exploratory.json', verdict({ candidate: null }));
    for (const val of [undefined, join(dir, 'nowhere.json'), expl]) {
      expect(() => resolveTeacher({ r3Config: r3(), ...(val !== undefined ? { r3Validation: val } : {}) }), String(val)).toThrow(/no R3 verdict.*fallback/);
    }
  });

  it('a verdict that is explicitly not accepted gives the Heuristic 2 variant without the flag (that is the rule of IME-001)', () => {
    expect(resolveTeacher({ r3Config: r3(), r3Validation: write('validation.json', verdict({ accepted: false })) }).id).toBe('heuristic2-t0');
  });

  it('an accepted verdict does not need the flag', () => {
    expect(resolveTeacher({ r3Config: r3(), r3Validation: write('validation.json', verdict()) }).id).toBe('mcts2');
  });

  it('a fall-back with an unknown attacker win rate does not claim a ranking: the reason and the source say it was not checked', () => {
    const t = resolveTeacher({ r3Config: r3(), fallback: 'h2' });
    expect(t.id).toBe('heuristic2-t0');
    expect(t.reason).toMatch(/not ranked|not checked/);
    expect(t.source).toMatch(/not checked/);
    expect(t.source).not.toMatch(/best attacker/);
    expect(t.reason).not.toMatch(/the best registered/);
  });

  it('a fall-back with a listed rate says "best" and names the rate', () => {
    const t = resolveTeacher({ r3Config: r3(), fallback: 'h2', h2Leaderboard: { source: 'lb', variants: [{ id: 'heuristic2-t0', attackerWinRate: 0.6 }] } });
    expect(t.reason).toMatch(/the best registered/);
    expect(t.source).toContain('0.6');
  });
});

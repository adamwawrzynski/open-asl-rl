import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2, mergeParams2, resolveBot } from '@asl/bots';
import { decode, encode, loadSpace, vectorHash, type SearchSpace } from '../src/tune/space';

const SPACE_FILE = new URL('../../../experiments/tune/stageA.space.json', import.meta.url);
const stageA = (): SearchSpace => loadSpace(JSON.parse(readFileSync(SPACE_FILE, 'utf8')));

/**
 * The six play-fix flags of fix-heuristic2-play-defects (FIX-007), absent from the 41-field vector. They are never genes
 * and the Stage A/B space files (data of finished runs, never edited) do not list them: a key a space does not list comes
 * from the base vector, so the merged vector of every decoded point carries them at 0.
 */
const FIX_FLAGS = ['fixVehicleInTarget', 'fixLosFp', 'fixOwnMeleeFire', 'fixSmallArmsVsVehicles', 'fixCcAttack', 'fixClearPosture'];

const STAGE_A_GENES = [
  'wPathExposure', 'wPathCover', 'pStopThreat', 'wUrgency', 'pAllInTurns', 'pManeuverSurplus', 'pMinSupportShare',
  'pBlockerRangeFactor', 'pSpareTargets', 'pSwitchMargin', 'fireEndBelow', 'wBreak', 'wPin', 'wKill', 'wBlocker', 'wHolder',
  'wOtherTarget', 'pAlreadySuppressed', 'wKillVp', 'wFireOpportunity', 'wVetoRisk', 'wLossRatio',
];

const miniSpace = (): SearchSpace =>
  loadSpace({
    genes: [
      { name: 'pStopThreat', lo: 0.5, hi: 16, scale: 'log' },
      { name: 'wKill', lo: 0, hi: 4, scale: 'linear' },
      { name: 'pSpareTargets', lo: 0, hi: 3, scale: 'linear', integer: true },
    ],
    fixed: { pDefKeepAchieved: 1, maxActionsPerPhase: 150 },
  });

describe('search space decoding', () => {
  it('[TUN-001] a log gene with bounds [0.5, 16] decodes to exactly 0.5 at 0 and 16 at 1, and geometrically in between', () => {
    const space = miniSpace();
    expect(decode(space, [0, 0, 0]).pStopThreat).toBe(0.5);
    expect(decode(space, [1, 0, 0]).pStopThreat).toBe(16);
    expect(decode(space, [0.5, 0, 0]).pStopThreat).toBeCloseTo(Math.sqrt(0.5 * 16), 9);
  });

  it('[TUN-001] a linear gene maps 0, 0.25 and 1 linearly; coordinates outside the cube are clamped to the bounds', () => {
    const space = miniSpace();
    expect(decode(space, [0, 0, 0]).wKill).toBe(0);
    expect(decode(space, [0, 0.25, 0]).wKill).toBe(1);
    expect(decode(space, [0, 1, 0]).wKill).toBe(4);
    expect(decode(space, [-0.3, 1.7, 0]).pStopThreat).toBe(0.5);
    expect(decode(space, [-0.3, 1.7, 0]).wKill).toBe(4);
    expect(decode(space, [1.2, 0, 0]).pStopThreat).toBe(16);
  });

  it('[TUN-001] decode rejects a point of the wrong length or with a non-finite coordinate', () => {
    const space = miniSpace();
    expect(() => decode(space, [0.5, 0.5])).toThrow(/3/);
    expect(() => decode(space, [0.5, NaN, 0.5])).toThrow(/finite/);
  });

  it('[TUN-001] an integer gene is rounded: 0..3 are all reachable and the result is an integer', () => {
    const space = miniSpace();
    const seen = new Set<unknown>();
    for (let i = 0; i <= 100; i++) seen.add(decode(space, [0.5, 0.5, i / 100]).pSpareTargets);
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
    expect(decode(space, [0.5, 0.5, 1]).pSpareTargets).toBe(3);
    expect(decode(space, [0.5, 0.5, 0]).pSpareTargets).toBe(0);
  });

  it('[TUN-001] two points that differ only below the integer rounding decode to one vector and one hash, evaluated once', () => {
    const space = miniSpace();
    const a = decode(space, [0.3, 0.4, 0.34]);
    const b = decode(space, [0.3, 0.4, 0.36]); // both round to 1
    expect(a).toEqual(b);
    expect(vectorHash(a)).toBe(vectorHash(b));
    const c = decode(space, [0.3, 0.4, 0.6]); // rounds to 2
    expect(vectorHash(c)).not.toBe(vectorHash(a));
    // a continuous gene still tells two points apart
    expect(vectorHash(decode(space, [0.3, 0.41, 0.34]))).not.toBe(vectorHash(a));
  });

  it('[TUN-001] fixed fields are never searched: pDefKeepAchieved, maxActionsPerPhase and every other non-gene field of the merged vector equal the defaults (the play-fix flags at 0)', () => {
    const space = stageA();
    const searched = new Set(space.genes.map((g) => g.name));
    for (const x of [0, 1, 0.5, 0.123]) {
      const decoded = decode(space, space.genes.map(() => x));
      expect(decoded.pDefKeepAchieved).toBe(1);
      expect(decoded.maxActionsPerPhase).toBe(150);
      // The merged vector (what the bot runs with), not the override vector: the Stage A file lists the 41 fields of its
      // time, so a key added to the engine since (FIX-007's six flags) is not in `decoded` and comes from the defaults.
      const merged = mergeParams2(decoded as never) as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(DEFAULT_PARAMS2)) {
        if (!searched.has(key)) expect(merged[key], key).toBe(value);
      }
      for (const flag of FIX_FLAGS) if (Object.hasOwn(DEFAULT_PARAMS2, flag)) expect(merged[flag], flag).toBe(0);
    }
  });

  it('[TUN-001] every decoded vector is validated (ARN-001) before it is returned: a fixed value of the wrong type never passes', () => {
    // A space whose fixed field has the wrong type is rejected when it is loaded, naming the key.
    expect(() => loadSpace({ genes: [{ name: 'wKill', lo: 0, hi: 4, scale: 'linear' }], fixed: { useCcAdvance: 'yes' } })).toThrow(/useCcAdvance/);
    expect(() => loadSpace({ genes: [{ name: 'wKill', lo: 0, hi: 4, scale: 'linear' }], fixed: { pDefKeepAchieved: Infinity } })).toThrow(/pDefKeepAchieved/);
  });
});

describe('default Stage A space', () => {
  it('[TUN-001] has exactly the 22 listed genes, in order, with the survey bounds and scales', () => {
    const space = stageA();
    expect(space.genes.map((g) => g.name)).toEqual(STAGE_A_GENES);
    const bounds = Object.fromEntries(space.genes.map((g) => [g.name, `${g.scale}[${g.lo},${g.hi}]${g.integer ? 'int' : ''}`]));
    expect(bounds).toEqual({
      wPathExposure: 'linear[0,4]', wPathCover: 'linear[0,2]', pStopThreat: 'log[0.5,16]', wUrgency: 'linear[0,6]',
      pAllInTurns: 'linear[0,4]', pManeuverSurplus: 'log[1,4]', pMinSupportShare: 'linear[0,0.6]', pBlockerRangeFactor: 'linear[1,4]',
      pSpareTargets: 'linear[0,3]int', pSwitchMargin: 'linear[0,0.6]', fireEndBelow: 'log[0.03,1.5]', wBreak: 'linear[0,3]',
      wPin: 'linear[0,2]', wKill: 'linear[0,4]', wBlocker: 'linear[0,3]', wHolder: 'linear[0,3]', wOtherTarget: 'linear[0,2]',
      pAlreadySuppressed: 'linear[0,1]', wKillVp: 'linear[0,1.5]', wFireOpportunity: 'linear[0,2]', wVetoRisk: 'linear[0,3]',
      wLossRatio: 'linear[0,3]',
    });
  });

  it('[TUN-001] genes and fixed fields together cover each of the 41 parameters of the file exactly once (the six play-fix flags of FIX-007 are not listed: the file is data of the finished Stage A run), the fixed ones at their defaults', () => {
    const space = stageA();
    const names = [...space.genes.map((g) => g.name), ...Object.keys(space.fixed)];
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(41);
    for (const flag of FIX_FLAGS) expect(names).not.toContain(flag);
    // every field of the engine's default vector is covered once, except the flags a newer engine added to it
    const engineKeys = Object.keys(DEFAULT_PARAMS2).filter((k) => !FIX_FLAGS.includes(k));
    expect(names.sort()).toEqual(engineKeys.sort());
    for (const [key, value] of Object.entries(space.fixed)) expect(value, key).toBe((DEFAULT_PARAMS2 as unknown as Record<string, unknown>)[key]);
    // the defender-only genes stay fixed in Stage A
    for (const key of ['pCounterattackRatio', 'wPreserve', 'pDefFireEndBelow', 'pDefKeepAchieved']) expect(Object.keys(space.fixed)).toContain(key);
  });

  it('[TUN-001] under the engine of FIX-007 the merged vector of a Stage A point has 47 fields: the file\'s 41 plus the six play-fix flags at 0 (the 41-field count and hashes of the Stage A/B runs refer to pin 53dda1f)', () => {
    const space = stageA();
    const merged = mergeParams2(decode(space, encode(space, {})) as never) as unknown as Record<string, unknown>;
    expect(Object.keys(merged)).toHaveLength(47);
    expect(Object.keys(DEFAULT_PARAMS2)).toHaveLength(47);
    expect(Object.keys(space.fixed).length + space.genes.length).toBe(41);
    for (const flag of FIX_FLAGS) expect(merged[flag], flag).toBe(0);
    // flags at 0 are the bot of the base vector: the default point hashes as the plain heuristic2 of the live engine
    expect(vectorHash(decode(space, encode(space, {})))).toBe(resolveBot('heuristic2').describe().paramsHash);
  });

  it('[TUN-001] decoding the encoded default vector reproduces the default values (integers exactly) and the plain heuristic2 hash', () => {
    const space = stageA();
    const x = encode(space, {});
    expect(x).toHaveLength(22);
    for (const v of x) expect(v >= 0 && v <= 1).toBe(true);
    const decoded = decode(space, x);
    const defaults = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;
    for (const gene of space.genes) {
      if (gene.integer) expect(decoded[gene.name], gene.name).toBe(defaults[gene.name]);
      else expect(decoded[gene.name] as number, gene.name).toBe(defaults[gene.name]); // exact: decode keeps 12 significant digits
    }
    expect(decoded.pSpareTargets).toBe(1);
  });

  it('[TUN-001] encode maps explicit overrides back and clamps a value outside the bounds into the cube', () => {
    const space = stageA();
    const x = encode(space, { wKill: 4, pStopThreat: 1e9, wLossRatio: 0, pSpareTargets: 3 });
    const at = (name: string): number => x[space.genes.findIndex((g) => g.name === name)]!;
    expect(at('wKill')).toBe(1);
    expect(at('pStopThreat')).toBe(1); // ALL_IN's 1e9 is clamped to the upper bound
    expect(at('wLossRatio')).toBe(0);
    expect(at('pSpareTargets')).toBe(1);
    expect(decode(space, x).pStopThreat).toBe(16);
  });
});

describe('vector hash', () => {
  it('[TUN-001] the hash of no overrides, and of the encoded default vector, equals the hash of plain heuristic2', () => {
    const plain = resolveBot('heuristic2').describe().paramsHash;
    expect(vectorHash({})).toBe(plain);
    const space = stageA();
    expect(vectorHash(decode(space, encode(space, {})))).toBe(plain);
    expect(vectorHash({ wKill: 2 })).not.toBe(plain);
  });

  it('[TUN-001] the hash does not depend on key order and an override equal to its default changes nothing', () => {
    expect(vectorHash({ wKill: 2, wPin: 1 })).toBe(vectorHash({ wPin: 1, wKill: 2 }));
    expect(vectorHash({ wKill: DEFAULT_PARAMS2.wKill })).toBe(vectorHash({}));
  });

  it('[TUN-001] invalid overrides are refused with the offending key instead of hashing as the default', () => {
    expect(() => vectorHash({ wKil: 2 })).toThrow(/wKil/);
    expect(() => vectorHash({ wKill: NaN })).toThrow(/wKill/);
  });
});

describe('loadSpace', () => {
  it('[TUN-001] rejects a gene whose name is not in the default vector', () => {
    expect(() => loadSpace({ genes: [{ name: 'wKil', lo: 0, hi: 4, scale: 'linear' }], fixed: {} })).toThrow(/wKil/);
  });

  it('[TUN-001] rejects an unknown fixed key, a gene that is also fixed, and a duplicated gene', () => {
    const gene = { name: 'wKill', lo: 0, hi: 4, scale: 'linear' };
    expect(() => loadSpace({ genes: [gene], fixed: { nope: 1 } })).toThrow(/nope/);
    expect(() => loadSpace({ genes: [gene], fixed: { wKill: 1 } })).toThrow(/wKill/);
    expect(() => loadSpace({ genes: [gene, gene], fixed: {} })).toThrow(/wKill/);
  });

  it('[TUN-001] rejects empty or inverted bounds, a log scale with a non-positive bound, an unknown scale and a non-numeric gene', () => {
    const bad = (g: Record<string, unknown>) => () => loadSpace({ genes: [{ name: 'wKill', lo: 0, hi: 4, scale: 'linear', ...g }], fixed: {} });
    expect(bad({ lo: 4, hi: 4 })).toThrow(/bounds/);
    expect(bad({ lo: 5, hi: 4 })).toThrow(/bounds/);
    expect(bad({ scale: 'log' })).toThrow(/log/);
    expect(bad({ scale: 'exp' })).toThrow(/scale/);
    expect(bad({ hi: Infinity })).toThrow(/bounds/);
    expect(bad({ integer: 1 })).toThrow(/integer/);
    expect(bad({ name: 'useCcAdvance' })).toThrow(/useCcAdvance/); // a boolean parameter cannot be a gene
  });

  it('[TUN-001] rejects a space with no genes and one that is not an object; accepts the JSON text too', () => {
    expect(() => loadSpace({ genes: [], fixed: {} })).toThrow(/gene/);
    expect(() => loadSpace('[]')).toThrow(/object/);
    expect(loadSpace(readFileSync(SPACE_FILE, 'utf8')).genes).toHaveLength(22);
  });
});

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadImitationModel } from '@asl/bots';
import { encodeVariant } from '../../src/variant';
import { imitationModelJson } from '../imitationModelFile';
import type { Game, Play, Script } from './search-world';

/** The files of an acceptance run of the imitation student: the experiment config, the model, the gate record, R3's config and, optionally, R4's. */

export const PIN = '35a3629d0f1e4c8a9b7d6e5f4a3b2c1d0e9f8a7b';
export const DATASET_HASH = 'd'.repeat(64);
export const MCTS16 = encodeVariant('mcts2', { sims: 16 });
export const TEACHER = { id: 'mcts2', spec: MCTS16, reason: 'mcts2 at the primary budget 16: the R3 verdict is accepted', source: 'R3 accepted verdict: validation.json' };
export const R3_CONFIG = { primaryBudget: 16, grid: [8, 16, 32], p90CoreSecondsPerGame: { 4: 40, 8: 80, 16: 160, 32: 210 }, maxP90CoreSeconds: 300, enginePin: PIN, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const write = (path: string, data: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};

export interface AcceptWorld {
  root: string;
  configPath: string;
  r3Path: string;
  r4Path: string;
  modelFile: string;
  modelHash: string;
  gatePath: string;
  config: Record<string, unknown>;
}

export interface AcceptWorldOptions {
  /** Replaces or (`undefined`) removes keys of the experiment config. */
  config?: Record<string, unknown>;
  /** Replaces or removes keys of the student section. */
  student?: Record<string, unknown>;
  /** Replaces or removes keys of the gate record; `null`: no gate record is written. */
  gate?: Record<string, unknown> | null;
  /** Replaces keys of the model document's provenance. */
  provenance?: Record<string, unknown>;
  /** R3's config: replaces keys, or the whole file when a string (written as it is). */
  r3?: Record<string, unknown> | string;
  /** R4's config: absent = the file is not written. */
  r4?: Record<string, unknown> | string;
  /** The model file is not written. */
  noModel?: boolean;
  /** `student.modelPath` and `student.gateRecord` are absolute (the CLI resolves relative ones against the RL repo root, not the temporary directory). */
  absolute?: boolean;
}

const apply = (doc: Record<string, unknown>, over: Record<string, unknown> | undefined): Record<string, unknown> => {
  const out = { ...doc, ...over };
  for (const [k, v] of Object.entries(out)) if (v === undefined) delete out[k];
  return out;
};

/** Writes a complete, valid experiment under `root` (a model, a passing gate record, the three configs) with the named defects. */
export function acceptWorld(root: string, o: AcceptWorldOptions = {}): AcceptWorld {
  const doc = imitationModelJson({ seed: 3 }, o.provenance === undefined ? {} : { provenance: { ...(imitationModelJson().provenance as object), ...o.provenance } });
  const modelFile = join(root, 'models', 'model.json');
  const modelText = JSON.stringify(doc);
  if (o.noModel !== true) write(modelFile, modelText);
  const modelHash = loadImitationModel(doc).hash;
  const gatePath = join(root, 'experiments', 'r5-gate', 'gate.json');
  if (o.gate !== null) {
    write(
      gatePath,
      apply(
        {
          schema: 1,
          decision: 'pass',
          pass: true,
          reason: 'the student beats every baseline',
          dataset: { path: '/data/r5', hash: DATASET_HASH, engineCommit: PIN, counts: { train: 10, validation: 2, test: 3 } },
          model: { path: modelFile, hash: modelHash, fileSha256: sha256(modelText), datasetHash: DATASET_HASH },
        },
        o.gate,
      ),
    );
  }
  const config = apply(
    {
      schema: 1,
      teacher: TEACHER,
      seedsPerScenario: 2,
      budgetCoreSeconds: 100000,
      enginePin: PIN,
      student: apply(o.absolute === true ? { modelPath: modelFile, modelHash, datasetHash: DATASET_HASH, gateRecord: gatePath } : { modelPath: 'models/model.json', modelHash, datasetHash: DATASET_HASH, gateRecord: 'experiments/r5-gate/gate.json' }, o.student),
    },
    o.config,
  );
  const configPath = join(root, 'experiments', 'r5-imitation.json');
  write(configPath, config);
  const r3Path = join(root, 'experiments', 'r3-search.json');
  write(r3Path, typeof o.r3 === 'string' ? o.r3 : { ...R3_CONFIG, ...o.r3 });
  const r4Path = join(root, 'experiments', 'r4-value.json');
  if (o.r4 !== undefined) write(r4Path, typeof o.r4 === 'string' ? o.r4 : { schema: 1, enginePin: PIN, ...o.r4 });
  return { root, configPath, r3Path, r4Path, modelFile, modelHash, gatePath, config };
}

/** The spec the student plays under: the imit variant of the absolute model path. */
export const studentSpec = (modelFile: string): string => encodeVariant('imit', { model: modelFile });

const isStudent = (spec: string): boolean => spec.startsWith('imit+');
const isTeacher = (spec: string): boolean => spec.startsWith('mcts2+');

export interface Rates {
  /** The attacker win probability against the default H2 defender. */
  student: number;
  teacher: number;
  h2: number;
  /** The attacker win probability against pass. */
  studentPass: number;
  h2Pass: number;
  /** The defender student's win probability against the default H2 attacker (the default H2 defender wins `1 - h2`). */
  studentDef: number;
  /** Wall milliseconds by the bot of the game. */
  ms: (spec: string) => number;
}
export const SAME: Rates = { student: 0.4, teacher: 0.45, h2: 0.3, studentPass: 0.8, h2Pass: 0.8, studentDef: 0.7, ms: (s) => (isStudent(s) ? 500 : isTeacher(s) ? 40_000 : 1000) };

/** Common random numbers: every arm sees the same u on the same (scenario, seed, mirror), so a bot with the higher rate wins a superset of the games. */
export function script(r: Rates, over: (g: Game) => Play | undefined = () => undefined): Script {
  return (g) => {
    const special = over(g);
    let pAttacker: number;
    let bot: string;
    if (g.defender !== 'heuristic2' && g.defender !== 'pass') {
      bot = g.defender; // the student defends (DEF)
      pAttacker = 1 - r.studentDef;
    } else if (g.attacker === 'heuristic2') {
      bot = 'heuristic2';
      pAttacker = g.defender === 'pass' ? r.h2Pass : r.h2;
    } else {
      bot = g.attacker;
      pAttacker = g.defender === 'pass' ? r.studentPass : isStudent(bot) ? r.student : r.teacher;
    }
    return { winner: g.u < pAttacker ? 'attacker' : 'defender', ms: r.ms(bot), ...special };
  };
}

export const isStudentSpec = isStudent;

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { VALUE_FEATURE_NAMES } from '@asl/bots';
import { ValueTrainInputError } from './rows';
import type { Fit } from './train';

/** The provenance of a model (VAL-003). */
export interface ModelProvenance {
  /** sha256 (hex) of the concatenation of the bytes of the training rows files, in the order given. */
  dataHash: string;
  /** Seed prefix of the training games. */
  seedPrefix: string;
  /** Distinct games among all rows read (train and validation). */
  games: number;
  /** Rows read (train and validation). */
  rows: number;
  /** The regularisation strength chosen on validation. */
  lambda: number;
  /** The RL repo HEAD commit, with `-dirty` appended when tracked files have local modifications. */
  trainerCommit: string;
  /** The fork commit the `vendor/open-asl` submodule points at. */
  enginePin: string;
}

/** The model document of VAL-003, keys in the order they are written. */
export interface ModelDoc {
  schema: 1;
  featureNames: string[];
  mean: number[];
  scale: number[];
  weights: number[];
  bias: number;
  provenance: ModelProvenance;
}

function numbers(name: 'mean' | 'scale' | 'weights', xs: readonly number[]): number[] {
  if (xs.length !== VALUE_FEATURE_NAMES.length) throw new ValueTrainInputError(`model: ${name} has ${xs.length} entries, expected ${VALUE_FEATURE_NAMES.length}`);
  xs.forEach((x, i) => {
    if (!Number.isFinite(x)) throw new ValueTrainInputError(`model: ${name}[${i}] is not a finite number`);
    if (name === 'scale' && x === 0) throw new ValueTrainInputError(`model: scale[${i}] is 0`);
  });
  return xs.map((x) => (x === 0 ? 0 : x)); // never -0
}

/** Builds the model document of a fit with its provenance (the training diagnostics are not part of the model). */
export function buildModelDoc(fit: Pick<Fit, 'mean' | 'scale' | 'weights' | 'bias'>, provenance: ModelProvenance): ModelDoc {
  if (!Number.isFinite(fit.bias)) throw new ValueTrainInputError('model: bias is not a finite number');
  return {
    schema: 1,
    featureNames: [...VALUE_FEATURE_NAMES],
    mean: numbers('mean', fit.mean),
    scale: numbers('scale', fit.scale),
    weights: numbers('weights', fit.weights),
    bias: fit.bias === 0 ? 0 : fit.bias,
    provenance: {
      dataHash: provenance.dataHash,
      seedPrefix: provenance.seedPrefix,
      games: provenance.games,
      rows: provenance.rows,
      lambda: provenance.lambda,
      trainerCommit: provenance.trainerCommit,
      enginePin: provenance.enginePin,
    },
  };
}

/** Stable serialisation: the key order of the document, 2-space indent, a trailing newline, numbers by `JSON.stringify` (round-trip exact). */
export function serialiseModel(doc: ModelDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Writes the model to `path` (creating its folder); an existing file is refused unless `force`. */
export function writeModelFile(path: string, doc: ModelDoc, opts: { force: boolean }): void {
  if (!opts.force && existsSync(path)) throw new ValueTrainInputError(`${path} already exists; pass --force to overwrite it`);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, serialiseModel(doc));
  renameSync(tmp, path);
}

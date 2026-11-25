// Runs the REAL loader of the fork on a model JSON: `tsx load_model.mts <fork dir> <model.json>`; prints the model hash and weight count.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [forkDir, modelPath] = process.argv.slice(2);
const { loadImitationModel } = await import(pathToFileURL(join(forkDir, 'packages/bots/src/imitation/model.ts')).href);
const model = loadImitationModel(JSON.parse(readFileSync(modelPath, 'utf8')));
console.log(JSON.stringify({ hash: model.hash, weightCount: model.weightCount }));

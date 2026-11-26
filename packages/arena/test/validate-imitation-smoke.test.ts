import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadImitationModel } from '@asl/bots';
import { afterAll, describe, expect, it } from 'vitest';
import { playGame } from '../src/play';
import { newRunId, toRunRef, type RunManifest } from '../src/provenance';
import { buildImitationAcceptPlan } from '../src/validate/imitation-plan';
import { studentSpecOf } from '../src/imitation/costRun';
import { imitationModelJson, writeModelFile } from './imitationModelFile';

const dir = mkdtempSync(join(tmpdir(), 'ime-accept-smoke-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('IME-006 one real student game: the record carries its provenance', () => {
  it('[IME-006] a student game of the acceptance plan names the bot imit with its parameters (the model hash), the scenario, the seed, the commits, the command and the search statistics PC6 reads', async () => {
    const doc = imitationModelJson({ seed: 3 });
    const modelFile = writeModelFile(dir, 'model.json', doc);
    const modelHash = loadImitationModel(doc).hash;
    const teacher = { id: 'heuristic2-t0', spec: 'heuristic2-t0' };
    const plan = buildImitationAcceptPlan({ prefix: 'r5acc', studentSpec: studentSpecOf(modelFile), teacher, seeds: { att: 1, pass: 1, def: 1 } });
    const task = plan.armTasks('student', 'att').find((t) => t.scenarioId === 'sk-s7' && !t.mirror)!;
    const manifest: RunManifest = {
      id: newRunId(),
      command: 'pnpm arena validate --mode imitation --out out (test)',
      argv: [],
      cwd: dir,
      params: { mode: 'imitation' },
      startedAt: '2026-11-26T09:00:00.000Z',
      env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 1, node: 'v24', gpu: null },
      git: { commit: 'a'.repeat(40), branch: 'b', dirty: true, diffHash: 'd1ff' },
      engineGit: { commit: 'e'.repeat(40), branch: null, dirty: false, diffHash: null },
      diffFile: 'diffs/d1ff.patch',
    };
    const record = await playGame(task, { run: toRunRef(manifest), record: 'actions', maxSteps: 3000 });
    const student = record.bots[task.candidateSide]!;
    expect(student).toMatchObject({ id: 'imit' });
    expect(student.paramsHash).toMatch(/^[0-9a-f]{64}$/);
    // the model enters the parameters by its hash (the path is not part of the parameter hash: a copy of the file is the same bot); the path is in run.json, which the record's run reference names
    expect(student.params).toMatchObject({ model: { hash: modelHash } });
    expect(record.run.id).toBe(manifest.id);
    expect(record.scenarioId).toBe('sk-s7');
    expect(record.seed).toBe('r5acc-0');
    expect(record.run.command).toBe(manifest.command);
    expect(record.run.git).toMatchObject({ commit: 'a'.repeat(40), dirty: true });
    expect(record.actions.length).toBeGreaterThan(50);
    // the integrity counters PC6 reads exist for the student seat, as numbers
    const stats = record.searchStats?.[task.candidateSide];
    expect(stats).toBeDefined();
    expect(Number.isInteger(stats!.fallbacks)).toBe(true);
    expect(Number.isInteger(stats!.swallowedErrors)).toBe(true);
    expect(record.ms).toBeGreaterThan(0);
  }, 120_000);
});

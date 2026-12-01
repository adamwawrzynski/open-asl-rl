import { describe, expect, it } from 'vitest';
import { evaluateFit, logLoss, MAX_ITERATIONS, predictFit, selectLambda, trainLogistic } from '../src/value/train';
import type { Row } from '../src/value/rows';
import { N_FEATURES, ONE_HOT_START, syntheticRows } from './valueFixtures';

const planted = syntheticRows({ clusters: 150, rngSeed: 7 });

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

describe('[VAL-005] trainLogistic', () => {
  it('gives byte-identical models on two runs (and does not depend on anything but the rows and lambda)', () => {
    const a = trainLogistic(planted, 10);
    const b = trainLogistic(planted.map((r) => ({ ...r, features: [...r.features] })), 10);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.weights.length).toBe(N_FEATURES);
  });

  it('standardises on the train rows: mean and population standard deviation, a scale of 0 stored as 1', () => {
    const fit = trainLogistic(planted, 10);
    const col = planted.map((r) => r.features[0]!);
    const mean = col.reduce((s, x) => s + x, 0) / col.length;
    const sd = Math.sqrt(col.reduce((s, x) => s + (x - mean) ** 2, 0) / col.length);
    expect(fit.mean[0]).toBeCloseTo(mean, 12);
    expect(fit.scale[0]).toBeCloseTo(sd, 12);
    // the one-hot columns of the 11 scenarios that never occur are constant 0
    const constant = ONE_HOT_START + 5;
    expect(planted.every((r) => r.features[constant] === 0)).toBe(true);
    expect(fit.scale[constant]).toBe(1);
    expect(fit.mean[constant]).toBe(0);
    expect(fit.weights[constant]).toBe(0);
  });

  it('recovers a planted signal: the two planted weights have the planted signs and the largest magnitudes', () => {
    const fit = trainLogistic(planted, 1);
    expect(fit.converged).toBe(true);
    expect(fit.iterations).toBeLessThanOrEqual(MAX_ITERATIONS);
    expect(fit.weights[0]!).toBeGreaterThan(0);
    expect(fit.weights[1]!).toBeLessThan(0);
    const others = fit.weights.filter((_, i) => i > 1).map(Math.abs);
    expect(Math.abs(fit.weights[0]!)).toBeGreaterThan(Math.max(...others));
    expect(Math.abs(fit.weights[1]!)).toBeGreaterThan(Math.max(...others));
  });

  it('shrinks every weight towards 0 with a huge lambda, the bias unpenalised', () => {
    const small = trainLogistic(planted, 1);
    const huge = trainLogistic(planted, 1e9);
    expect(Math.max(...huge.weights.map(Math.abs))).toBeLessThan(1e-4);
    expect(Math.max(...huge.weights.map(Math.abs))).toBeLessThan(Math.max(...small.weights.map(Math.abs)) / 100);
    // with the weights ~ 0 the bias is the log-odds of the base rate
    const p = planted.filter((r) => r.attackerWon).length / planted.length;
    expect(huge.bias).toBeCloseTo(Math.log(p / (1 - p)), 4);
  });

  it('is a minimum of the penalised loss: the gradient at the solution is ~ 0', () => {
    const lambda = 3;
    const fit = trainLogistic(planted, lambda);
    expect(fit.converged).toBe(true);
    const grad = new Array<number>(N_FEATURES + 1).fill(0);
    for (const r of planted) {
      let z = fit.bias;
      const x = r.features.map((v, i) => (v - fit.mean[i]!) / fit.scale[i]!);
      for (let i = 0; i < N_FEATURES; i++) z += fit.weights[i]! * x[i]!;
      const d = sigmoid(z) - (r.attackerWon ? 1 : 0);
      for (let i = 0; i < N_FEATURES; i++) grad[i]! += d * x[i]!;
      grad[N_FEATURES]! += d;
    }
    for (let i = 0; i < N_FEATURES; i++) expect(Math.abs(grad[i]! + lambda * fit.weights[i]!)).toBeLessThan(1e-6);
    expect(Math.abs(grad[N_FEATURES]!)).toBeLessThan(1e-6);
  });

  it('handles separable data without NaN or Infinity', () => {
    const separable = syntheticRows({ clusters: 40, noisy: false, rngSeed: 3 });
    for (const lambda of [1e-9, 0.1, 100]) {
      const fit = trainLogistic(separable, lambda);
      expect([...fit.weights, ...fit.mean, ...fit.scale, fit.bias].every(Number.isFinite)).toBe(true);
      expect(fit.iterations).toBeLessThanOrEqual(MAX_ITERATIONS);
      expect(Number.isFinite(logLoss(separable, fit))).toBe(true);
    }
  });

  it('handles all-constant features and one-class labels (zero weights, finite bias)', () => {
    const flat: Row[] = planted.slice(0, 40).map((r, i) => ({ ...r, attackerWon: i % 4 !== 0, features: new Array<number>(N_FEATURES).fill(2) }));
    const fit = trainLogistic(flat, 10);
    expect(fit.weights.every((w) => w === 0)).toBe(true);
    expect(fit.scale.every((s) => s === 1)).toBe(true);
    expect(fit.bias).toBeCloseTo(Math.log(0.75 / 0.25), 9);
    const allWin = trainLogistic(flat.map((r) => ({ ...r, attackerWon: true })), 10);
    expect(Number.isFinite(allWin.bias)).toBe(true);
  });

  it('refuses a lambda that is not positive and finite, and no rows', () => {
    for (const lambda of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => trainLogistic(planted, lambda)).toThrow(/lambda/);
    expect(() => trainLogistic([], 1)).toThrow(/no rows/);
  });

  it('predictFit is the sigmoid of the standardised dot product plus the bias', () => {
    const fit = trainLogistic(planted, 10);
    const r = planted[17]!;
    let z = fit.bias;
    for (let i = 0; i < N_FEATURES; i++) z += (fit.weights[i]! * (r.features[i]! - fit.mean[i]!)) / fit.scale[i]!;
    expect(predictFit(fit, r.features)).toBeCloseTo(sigmoid(z), 14);
  });
});

describe('[VAL-005] selectLambda', () => {
  // A small train set (30 rows, 25 features) overfits at a small lambda; a large validation set shows it.
  const smallTrain = syntheticRows({ clusters: 5, planted: { 0: 0.5 }, rngSeed: 11 });
  const validation = syntheticRows({ clusters: 120, planted: { 0: 0.5 }, rngSeed: 12 });
  const lambdas = [0.1, 1, 10, 100, 1000, 10000];

  it('chooses the lambda with the lowest validation log-loss, which is not the one with the best train log-loss', () => {
    const sel = selectLambda(smallTrain, validation, lambdas);
    expect(sel.table.map((t) => t.lambda)).toEqual(lambdas);
    // independent computation of the choice
    const losses = lambdas.map((l) => logLoss(validation, trainLogistic(smallTrain, l)));
    const best = lambdas[losses.indexOf(Math.min(...losses))]!;
    expect(sel.lambda).toBe(best);
    expect(sel.table.map((t) => t.validationLogLoss)).toEqual(losses);
    // overfitting: the smallest lambda has the best train fit and a worse validation loss than the choice
    const trainLoss = sel.table.map((t) => t.trainLogLoss);
    expect(trainLoss[0]).toBeLessThan(trainLoss[trainLoss.length - 1]!);
    expect(sel.table[0]!.validationLogLoss).toBeGreaterThan(Math.min(...losses));
    expect(sel.lambda).not.toBe(0.1);
    // the returned fit is the fit on the train split with the chosen lambda
    expect(JSON.stringify(sel.fit)).toBe(JSON.stringify(trainLogistic(smallTrain, sel.lambda)));
  });

  it('sends a tie to the larger lambda, whatever the order of the list', () => {
    // constant features: the weights are 0 whatever lambda, so every lambda has the same validation log-loss
    const flat = (rows: Row[]): Row[] => rows.map((r) => ({ ...r, features: new Array<number>(N_FEATURES).fill(1) }));
    const tied = selectLambda(flat(smallTrain), flat(validation), [10, 1000, 1, 100]);
    expect(new Set(tied.table.map((t) => t.validationLogLoss)).size).toBe(1);
    expect(tied.lambda).toBe(1000);
  });

  it('does not use any other rows: the choice is a function of the train and validation rows alone', () => {
    const a = selectLambda(smallTrain, validation, lambdas);
    const b = selectLambda([...smallTrain], [...validation], [...lambdas]);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('refuses an empty validation split, an empty list and a bad lambda', () => {
    expect(() => selectLambda(smallTrain, [], lambdas)).toThrow(/validation/);
    expect(() => selectLambda(smallTrain, validation, [])).toThrow(/lambda/);
    expect(() => selectLambda(smallTrain, validation, [1, 0])).toThrow(/lambda/);
  });
});

describe('[VAL-005] logLoss and evaluateFit', () => {
  const fit = trainLogistic(planted, 10);

  it('clips probabilities to [1e-12, 1 - 1e-12]', () => {
    const confident = { ...fit, weights: fit.weights.map(() => 0), bias: 1000 };
    const rows: Row[] = [{ ...planted[0]!, attackerWon: false }];
    expect(logLoss(rows, confident)).toBe(-Math.log(1 - (1 - 1e-12))); // the loss of a clipped p = 1 - 1e-12 against a loss
    expect(logLoss([{ ...planted[0]!, attackerWon: true }], confident)).toBeCloseTo(-Math.log(1 - 1e-12), 9);
  });

  it('reports pooled and per-scenario log-loss, accuracy and AUC, with n/a (null) AUC for a single class', () => {
    const rows = [...planted.filter((r) => r.scenario === 'sk-s7'), ...planted.filter((r) => r.scenario === 'lma-6').map((r) => ({ ...r, attackerWon: true }))];
    const m = evaluateFit(rows, fit);
    expect(m.n).toBe(rows.length);
    expect(m.logLoss).toBeCloseTo(logLoss(rows, fit), 12);
    expect(Object.keys(m.perScenario).sort()).toEqual(['lma-6', 'sk-s7']);
    expect(m.perScenario['lma-6']!.auc).toBeNull();
    expect(m.perScenario['sk-s7']!.auc).toBeGreaterThan(0.5);
    expect(m.auc).not.toBeNull();
    const acc = rows.filter((r) => predictFit(fit, r.features) >= 0.5 === r.attackerWon).length / rows.length;
    expect(m.accuracy).toBeCloseTo(acc, 12);
    expect(m.perScenario['sk-s7']!.n).toBe(rows.filter((r) => r.scenario === 'sk-s7').length);
  });
});

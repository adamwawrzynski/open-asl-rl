/**
 * Derives the Stage B defender canary scenarios (DEF-005 W3) from the existing 6x6 matrix records and writes
 * `experiments/tune/stageB.canaries.json`. Run once, before any candidate game:
 *
 *   pnpm exec tsx experiments/tune/derive-stageB-canaries.ts <records dir> <output file>
 *
 * Rule: among the games of the default H2 (parameter hash f11ce67d...) as defender against the default H2 as attacker, a
 * rated scenario is a canary when the defender won every game and at least 10 were played (plain and mirrored).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { vectorHash } from '../../packages/arena/src/tune/space';
import { forEachRecord, gameFiles } from '../../packages/arena/src/record';
import { defenderCanaryGamesFromRecords, deriveCanaries, type CanaryGame } from '../../packages/arena/src/validate/canary';
import { RATED_SCENARIOS } from '../../packages/arena/src/validate/scenarios';

const [dirArg, outArg] = process.argv.slice(2);
if (dirArg === undefined || outArg === undefined) throw new Error('usage: derive-stageB-canaries.ts <records dir> <output file>');
const dir = resolve(dirArg);
const hash = vectorHash({});
const games: CanaryGame[] = [];
for (const f of gameFiles(dir)) forEachRecord(join(dir, f), (rec) => void games.push(...defenderCanaryGamesFromRecords([rec], hash)));

const rated = games.filter((g) => RATED_SCENARIOS.includes(g.scenario));
const canaries = deriveCanaries(rated, { includeMirrored: true }).filter((s) => RATED_SCENARIOS.includes(s));
const perScenario = Object.fromEntries(
  [...new Set(rated.map((g) => g.scenario))].sort().map((s) => {
    const own = rated.filter((g) => g.scenario === s);
    return [s, { games: own.length, defenderWins: own.filter((g) => g.win).length }];
  }),
);
const out = {
  canaries,
  source: {
    records: 'runs/vspass-h2-21 (the 6x6 matrix of 2026-11-20: arena run, --scenarios all --games 10 --los grid; 10 games per bot pair and scenario, 5 seeds plain and mirrored)',
    pair: `heuristic2 (paramsHash ${hash}) as defender against heuristic2 (the same hash) as attacker; the defender is the side of the scenario that is not its attacker`,
    rule: 'a rated scenario in which the default H2 defender won EVERY one of its games (at least 10: plain and mirrored; a draw or a capped game is not a win); the unrated lma-5 and sk-s32 of the matrix are left out',
    derivedBy: 'experiments/tune/derive-stageB-canaries.ts',
    preRegistered: 'committed before any Stage B validation game was played',
  },
  perScenario,
};
mkdirSync(dirname(resolve(outArg)), { recursive: true });
writeFileSync(resolve(outArg), `${JSON.stringify(out, null, 2)}\n`);
console.log(`${canaries.length} canaries: ${canaries.join(', ')}`);

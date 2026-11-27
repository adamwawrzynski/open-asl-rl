import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { REMOTE_PREFIX, checkEndpointUrl, findBot, type BotLevel, type BotRuntime } from '@asl/bots';
import { rulesetFor, scenarioById } from '@asl/content';
import { buildManifest } from './manifest';
import { MlflowClient, logRunSafely, type RunArtifact, type RunSummary } from './mlflow';
import { runTasks } from './pool';
import { serveBots } from './serve';
import { collectEnv, collectGit, newRunId, toRunRef, type RunManifest } from './provenance';
import { SummaryIntern, forEachRecord, gameFiles, readSummaries, scanFile, verifyRecord, type GameRecord, type LosMode, type RecordMode, type RecordSummary } from './record';
import { attackerOfScenario } from './attacker';
import { buildMatrix, parseLabels, renderMatrixMarkdown, type LabelSpec, type MatrixRecord } from './matrixReport';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData, type LeaderboardOptions } from './report';
import { botFingerprint, resolveSpec, type GameTask } from './play';
import { ALL_STARTER_KIT, R1_SCENARIOS, expandTasks, pending } from './tasks';
import { gate, parseGateInput, renderGateMarkdown } from './search/gate';
import { BUDGETS, CALIBRATION_SCENARIOS } from './search/calibration';
import { MIN_TIMEOUT_MS, fullRunDeviations, runSearchCalibration } from './search/calibrateRun';
import { assertImitationPrefix, assertPrefixOwnedBy } from './seedPrefixes';
import { RolloutRefusal, runRollout } from './ppo/rollout';
import { runPilot } from './ppo/pilot';
import { runPpoSelect } from './ppo/select';
import { PpoTrainFailure, PpoTrainRefusal, runPpoTrain, type PpoTrainDeps } from './ppo/train';
import { loadImitationConfig, type ImitationConfig } from './imitation/config';
import { ImitationPlayRefusal, checkImitationEngine, checkImitationOutDir, runImitationPlay } from './imitation/dataplay';
import { IMITATION_SEED_PREFIX, buildImitationPlan, estimateImitationCoreSeconds, formatImitationPlan } from './imitation/plan';
import { loadH2Leaderboard, resolveTeacher } from './imitation/teacher';
import { DatasetError } from './imitation/dataset';
import { ImitationGateInputError, runImitationGate } from './imitation/gateRun';
import { ImitationCeilingRefusal, runImitationCeiling } from './imitation/ceilingRun';
import { ImitationFeatcostRefusal, runImitationFeatcost } from './imitation/featcostRun';
import { COST_SEED_PREFIX, planCostGames } from './imitation/cost';
import { ImitationCostRefusal, formatCostPlan, runImitationCost, studentSpecOf } from './imitation/costRun';
import { ImitationExtractRefusal, runImitationExtract, type Extractor as ImitationExtractor } from './imitation/extractRun';
import { ValueCostInputError } from './value/cost';
import { runValueCostReport } from './value/costRun';
import { runValueGate } from './value/gateRun';
import { ValueTrainInputError } from './value/rows';
import { DEFAULT_CONFIG as VALUE_DEFAULT_CONFIG, runValueTrain } from './value/trainRun';
import { encodeVariant } from './variant';
import { formatCalibration } from './tune/calibrate';
import { coreSecondsOf, realEvaluator, reaggregate, runCalibration } from './tune/calibrateRun';
import { loadConfig } from './tune/config';
import { evaluateGeneration } from './tune/evaluate';
import { assertLocalMlflowUri, tuneTags } from './tune/log';
import { runTune } from './tune/run';
import { loadSpace, vectorHash } from './tune/space';
import { checkAgainstSpace, loadCandidates } from './validate/candidates';
import { compareCanaries, deriveCanaries, readCanaryGames } from './validate/canary';
import { buildPlan, formatPlan, strongAttackerOf } from './validate/plan';
import { FIXES_SEED_PREFIX, assertFixesSeedPrefix, buildFixesPlan, formatFixesPlan } from './validate/fixes-plan';
import { renderFixesReport } from './validate/fixes-report';
import { runFixesValidation, type FixesValidationFile } from './validate/fixes-run';
import { SEARCH_SEED_PREFIX, buildSearchPlan, formatSearchPlan } from './validate/search-plan';
import { renderSearchReport } from './validate/search-report';
import { checkSearchEngine, loadSearchConfig, runSearchValidation, type SearchValidationFile } from './validate/search-run';
import { VALUE_PHASE_PREFIX, buildValuePlan, formatValuePlan } from './validate/value-plan';
import { ValueRefusal, checkValueEngine, checkValueOutDir, loadValueConfig, runValueValidation } from './validate/value-run';
import { IMITATION_ACCEPT_PREFIX, buildImitationAcceptPlan, formatImitationAcceptPlan } from './validate/imitation-plan';
import { ImitationValidationRefusal, checkImitationAcceptOutDir, loadImitationAcceptConfig, runImitationValidation } from './validate/imitation-run';
import { renderValidationReport } from './validate/report';
import { PpoValidationRefusal, preparePpoValidation, runPpoValidation } from './validate/ppo-run';
import { RATED_SCENARIOS, SURVEY_CANARIES, loadDefenderCanaries } from './validate/scenarios';
import { DEFAULT_VALIDATE_RESAMPLES, runValidation, type DefenderValidationFile, type ValidationFile } from './validate/run';
import { isVariantSpec, resolveVariant } from './variant';

/** Where the CLI writes; `env` stands in for `process.env` (tests pass their own). */
export interface CliIo {
  stdout: { write(s: string): unknown };
  stderr: { write(s: string): unknown; isTTY?: boolean };
  env?: Record<string, string | undefined>;
  /** Ends `arena serve` (which otherwise runs until SIGINT or SIGTERM); tests pass their own. */
  signal?: AbortSignal;
  /**
   * Stand-ins for the parts of `arena validate --mode search` that need a worker pool and the engine repository: tests pass
   * their own, so that no pool is ever started. Absent: the real run and the engine as it is now.
   */
  hooks?: {
    runSearchValidation?: typeof runSearchValidation;
    /** The same for `arena validate --mode value`. */
    runValueValidation?: typeof runValueValidation;
    /** The same for `arena validate --mode imitation`. */
    runImitationValidation?: typeof runImitationValidation;
    /** The same for `arena validate --mode ppo`. */
    runPpoValidation?: typeof runPpoValidation;
    /** The same for `arena imitation-play`, and the pool it runs the games through. */
    runImitationPlay?: typeof runImitationPlay;
    runTasks?: typeof runTasks;
    /** The fork's extractor of `arena imitation-extract` (a stand-in for the replay of the real games). */
    extractor?: ImitationExtractor;
    engine?: () => { commit: string | null; dirty: boolean };
    /** `os.loadavg` of `arena imitation-cost` (read before and after the games). */
    loadavg?: () => number[];
    /** The rollout, the trainer, the selection evaluation, the clock and the MLflow client of `arena ppo-train`: tests pass fakes, so that no game and no Python process is started. */
    ppo?: PpoTrainDeps;
  };
}

/** A bad invocation: reported with exit code 2, before anything is written. */
class UsageError extends Error {}

const DEFAULT_MLFLOW_URI = 'http://127.0.0.1:5000';
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_DIR = join(REPO_ROOT, 'vendor', 'open-asl');
const RECORD_MODES: RecordMode[] = ['trajectory', 'events', 'actions'];
const LOS_MODES: LosMode[] = ['grid', 'pixel'];

const DEFAULTS = {
  games: 100,
  los: 'grid' as LosMode,
  record: 'trajectory' as RecordMode,
  seedPrefix: 'arena',
  maxSteps: 6000,
  workers: Math.max(1, availableParallelism() - 2),
};

export const USAGE = `Usage: pnpm arena <command> [options]

Commands:
  arena run --bots <id,id,...> --scenarios <all|r1|id,id,...> --out <dir> [options]
      Plays every pair of the bots (each bot also against itself) on every scenario and writes
      run.json (the run manifest), diffs/<hash>.patch (local changes), games-NNNN.jsonl.gz
      (one record per game), leaderboard.md and leaderboard.html into <dir>.
      --games <n>          games per pair and side assignment, positive and even (default ${DEFAULTS.games})
      --los <grid|pixel>   line-of-sight mode (default ${DEFAULTS.los})
      --record <mode>      trajectory | events | actions (default ${DEFAULTS.record})
      --seed-prefix <p>    prefix of the game seeds (default "${DEFAULTS.seedPrefix}"); r4trn (the training data of the
                           learned-value experiment) and r5trn (the training games of the imitation experiment) are
                           played here; r4sel and r4acc (the value validation, VEX-001), r5acc (the imitation
                           validation, IME-001) and r5bacc (the schema 2 imitation validation, IMF-005) are refused
      --max-steps <n>      actions after which a game is stopped as capped (default ${DEFAULTS.maxSteps})
      --workers <n>        worker threads (default: CPU count - 2, at least 1; here ${DEFAULTS.workers})
      --anchor <bot>       rating anchor of the leaderboard (default: pass when it is rated, else random when
                           it is rated, else the first rated bot; the report names the anchor and why.
                           Elo anchored elsewhere than on random is not comparable with random-anchored
                           reports, and the report says so. When the anchor plays only in scenarios left
                           out of the rating, the first bot of the rating is used instead, and the report
                           says so)
      --allow-mixed        allow --out to hold games of another LOS mode or rules version (refused
                           otherwise, with exit code 2) and merge them in the leaderboard
      --mlflow             log the run to MLflow at $MLFLOW_TRACKING_URI (default ${DEFAULT_MLFLOW_URI});
                           setting MLFLOW_TRACKING_URI alone also enables it. An MLflow failure never fails
                           the run: the data is kept in mlflow-pending.json.
      Resuming is automatic: running again with the same --out plays only the games that have no
      record there yet. A capped game (stopped at --max-steps) is a complete record and counts as
      done, so a resume with a larger --max-steps does not replay it; use a new --out for that.
      Changing --bots or --scenarios in a reused --out is allowed: the leaderboard and the MLflow
      summary count every record in the --out folder, including those of earlier invocations.
      A bot may be served over HTTP (see "arena serve"): --bots random,remote:http://127.0.0.1:8787/heuristic.
      Its address is asked once, here, for the id, version and parameters that identify it (and its games);
      every worker asks again and fails a game whose bot no longer matches. A remote bot that stops answering
      fails the games in progress (exit code 1). http: addresses are accepted for localhost only.

  arena report --in <dir> [--out <dir>] [--allow-mixed] [--anchor <bot>] [--r1-bot <key>]
      Reads every games-*.jsonl.gz of <dir> and writes leaderboard.md and leaderboard.html
      (into --out, default <dir>). --allow-mixed merges records of different LOS modes or rules.
      --anchor sets the rating anchor (default: pass when it is rated, else random when it is
      rated, else the first rated bot; the report names it and why).

  arena matrix-report --in <dir,dir,...> --out <file> [--carried <dir,...>] [--baseline <dir,...>] [--label <ref[|ref]=name,...>]
             [--scenarios <id,id,...>] [--games-per-scenario 10] [--attackers <name,name,...>] [--pass-bot pass] [--title <text>]
      The attacker-versus-defender matrix report (FIX-010) as one markdown file: the attacker win rate of every bot (row) against
      every bot (column) with Wilson 95% intervals and the games per cell; the cells against the previous matrix (old and new
      rate side by side, the change in percentage points); the per-scenario attacker-versus-pass table with the earlier
      numbers beside it; the failed and capped games per cell and in total; a replay check of the carried cells. Plays
      nothing: it reads the records of the run directories. --in holds the games played for this matrix, --carried the
      games of unchanged pairs taken over from the previous matrix, --baseline the records of the previous matrix, for the
      comparison (the same directories may be given as --carried and --baseline).
      Bots: a bot is a NAME given by --label; a label lists the references of the bot, separated by "|" (a bot id, a
      paramsHash prefix, or id:prefix; the most specific reference wins for a bot), and every id@paramsHash it matches is
      that one bot, so the old and the new hash of a Heuristic 2 variant (the vector grew from 41 to 47 keys) are one row
      and one column: --label 'f11ce67d|a234c819=H2 2.1,random=Random'. Labels are resolved over the played, carried and
      previous records together, so cells match by name. The "version" of a bot spec is NOT part of its identity; a
      paramsHash prefix that names bots of several ids is refused (give id:prefix). The order of the labels orders
      rows and columns; a labelled bot without games still gets its row and column. Unlabelled played bots are named by
      their id (id@hash when the id repeats). A carried-over bot that is neither played nor labelled is refused; so is a
      previous-matrix-only bot that is unlabelled while a bot of its id is played (label it as an alias). Names have no comma.
      Games: a game is its scenario, seed, mirror flag and the two bot NAMES. A carried game that was also played again
      is not used: the played record counts and the two are compared (winner side and bot, number of actions) in the section
      "Replay check of carried cells" (up to 10 differences listed; a difference is a loud warning, not an error). Carried
      games are used only where no played record exists; a cell can be partly carried, partly played. A game that
      repeats inside one input counts once, with a warning.
      --scenarios (default the 25 rated scenarios of the validation) restricts the matrix; other records are ignored
      and counted. The attacker side of a scenario is the side of its first victory condition. --games-per-scenario
      (default 10) sets the games expected per pair of bots and scenario: fewer records mean failed games (a labelled
      pair with no record at all counts as all failed), marked "(N missing)" with a warning, in the cells and in the
      per-scenario table; more records are an OVER-FULL warning. Failed, missing and capped games, games without a result
      and draws all stay in the denominators. Warnings are also printed on stderr. --attackers picks the bots (by name)
      of the per-scenario table (default all but the pass bot). Refused with exit code 1, nothing written: records of
      different LOS modes, or of one scenario under two rules versions, anywhere in the inputs.

  arena verify --in <dir> [--sample <n>]
      Replays the records (all, or <n> spread evenly over them) on the current rules and checks
      them, one record at a time; exits with 1 when any record fails or a file is damaged.

  arena export --in <dir> --key <key> --out <file> [--standalone] [--strip-trajectory]
      Writes one record (found by its key or a unique key prefix) as ONE line of JSON, the file the
      replay page of the game reads. With --standalone the line also holds the run manifest and the
      local diff of the run that played it, as extra fields (the replay page ignores them).
      --strip-trajectory drops the state trajectory, which the replay does not use.

  arena serve --bots <id,id,...> [--port 8787] [--host 127.0.0.1] [--los <grid|pixel>] [--manifest-from <dir> --base-url <url>
              [--levels id=hard,...] [--allow-mixed] [--anchor <bot>]]
      Serves registered bots over the remote bot HTTP protocol (v1) at http://<host>:<port>/<id>, until
      interrupted. --port 0 picks a free port. Anyone who can reach the server can play against the bots;
      keep the default host unless you mean to expose them. The bots evaluate in --los (default ${DEFAULTS.los}, like
      "arena run"; the protocol does not carry it), which /describe reports in the bot's params, so it is part of
      the fingerprint a run records. With --manifest-from the leaderboard of a run <dir> is also served at
      /manifest.json: it lists the served bots only, each with its endpoint under --base-url and the rating of
      the leaderboard variant that is the one served (none when there is none). --levels, --allow-mixed and
      --anchor work as in "arena manifest" (both flags are required together).

  arena manifest --in <dir> --base-url <url> --out <file> [--levels id=hard,id=easy] [--allow-mixed] [--anchor <bot>]
      Writes the bot list of a run's leaderboard (ratings, levels, endpoints under --base-url) as the
      manifest JSON that the Open ASL bot picker loads. Levels come from --levels, else from the terciles
      of the rating when at least 3 bots are rated.
      --anchor is the rating anchor of the leaderboard (default: pass when it is rated, else random
      when it is rated, else the first rated bot).

  arena tune --space <json> --config <json> --out <dir> [--generations 30] [--pop 16] [--sigma0 0.25] [--seed 1]
             [--workers <n>] [--mlflow] [--resume]
      Tunes the Heuristic 2 parameters with CMA-ES: every generation plays the population against the opponents
      of the evaluation config, in gen-NNN/ (records with --record actions), and checkpoints into <dir>: state.json
      (written atomically), history.jsonl (every candidate), best.json (merged vector, 41 fields before FIX-007 and 47 since, hash, generation,
      objective) and run.json (command, git and dirty-diff hashes of both repositories, pinned engine commit, space,
      config, host). The first population holds the default vector and the ALL_IN probe.
      --resume continues an interrupted run at the next generation with the populations of an uninterrupted run;
      it is refused when the space, the config, --seed, --pop, --sigma0 or the pinned engine commit differ from the
      stored ones, and does nothing when the run has finished. The run stops at --generations, when the best
      objective did not improve by 0.01 over 8 generations, or when more than 5% of the games failed.
      --workers overrides the worker count of the config. --mlflow logs to the experiment open-asl/tune of the
      LOCAL server at $MLFLOW_TRACKING_URI (default ${DEFAULT_MLFLOW_URI}); another host is refused. An MLflow failure
      never fails the run: the data is kept in mlflow-pending.json.

  arena tune-calibrate --space <json> --config <json> --out <dir> [--repeats 5] [--seed-tag cal] [--workers <n>]
             [--games <n,n>] [--scenarios <id,id>] [--campaign 16x30,...]
  arena tune-calibrate --reaggregate <dir> [--campaign 16x30,...]
      The calibration run of the Stage A config (TUN-005): evaluates the default vector --repeats times, one
      evaluation after the other, each under its own seed prefix <seed-tag><k>-g (generation 0), then the ALL_IN
      probe once under <seed-tag>P-g, with the records of the tuner (--record actions) in <out>/default-<k>/ and
      <out>/all-in/. Writes <out>/calibration.json (objective mean/SD/SE, wall time, core-seconds and parallel
      efficiency per candidate, per-scenario win-rate SD, the gate SD <= 0.03, estimates of the SD at more games and
      of the wall time of the --campaign popSize x generations sizes, provenance) and prints a markdown summary.
      Core-seconds are the sum of the per-game play times of the records. --games replaces gamesPerScenario of the
      opponents in the order of the config, --scenarios restricts the training list. Exit code 0 even when the gate
      fails: read gate.pass (the gate also fails with a reason when a default repeat is flagged or there are fewer than 5
      repeats). --out must not already hold calibration games. The campaign wall times are ESTIMATES from a
      single-candidate queue (pessimistic: a campaign queues a whole population).
      --reaggregate recomputes the aggregate of a finished <dir>/calibration.json from its raw repeats with the
      current code, rewrites it and prints the table.

  arena search-gate --rows <rows.json> [--out <dir>]
      The predictive validity gate of the state evaluation (EVL-003): <rows.json> is an array of
      { scenario, game, seed, attackerWon, turn: 2 | 4, value } (the evaluation of the attacker at the end of Player
      Turn turn of a finished game; a row without seed is refused) as { rows, excluded: { noWinner, finished } }, the
      counts the extractor left out (games without a winner, finished positions); a bare array is refused. Prints a markdown report (pooled
      AUC over both turns with a seeded 95% bootstrap interval over clusters of (scenario, seed), 2000 resamples, the
      number of resamples used, distinct seeds per scenario, exclusions, per-turn and per-scenario AUC, verdict) and,
      with --out, writes gate.json and gate.md there. The gate passes iff the pooled AUC >= 0.65 and is INVALID (neither
      passed nor failed) when a search scenario (the 14 of SRC-001, a missing one counts 0) has fewer than 12 distinct
      seeds.
      Exit code 0 even when the gate fails or is invalid: read the verdict ("pass", "valid") in the output.
  arena value-train --rows <a.json[,b.json,...]> --out <dir> [--config experiments/r4-value.json] [--model-out <path>]
             [--force]
      Trains the learned state value of the Open-ASL search bot (R4: VAL-003, VAL-004 split, VAL-005) from rows files of the
      fork's extractor (one row per Player Turn end: scenario, game, seed, baseSeed, turn, attackerWon, features). Plays no
      game. Only training rows are read: every row's seed must start with r4trn (a row of any other seed, such as the gate
      rows of the test split, is refused naming the seed) and featureNames must equal VALUE_FEATURE_NAMES. The (scenario,
      baseSeed) clusters go to validation when fnv1a32(scenario|baseSeed) % validationModulo is 0 (20%), else to train. An
      L2-regularised logistic regression (standardised features, bias unpenalised; Newton, deterministic, no randomness)
      is fitted on the train split for every lambda of the config; the lowest validation log-loss wins (a tie goes to the
      larger lambda); the final model is that fit (no refit). Writes into <dir> train-report.json and train-report.md (data
      hash, split per scenario, the lambda table, convergence, log-loss, accuracy and AUC on train and validation, the
      weights) and the model JSON (VAL-003) to --model-out (default <dir>/model.json). --config (default the config of the
      experiment in this repository) holds the list "lambdas" and "validationModulo". An existing --model-out is refused
      unless --force is given. Bad input exits with 2 before anything is written.
  arena value-gate --model <model.json> --rows <rows.json> --out <dir> [--resamples 2000] [--seed 1] [--force]
      The predictive gate of the learned state value (VEX-002): compares the learned value (the model, VAL-003) with the
      hand-weighted evaluate of R3 on the TEST rows, the rows of the fork's extractor over the second R3 gate (seed prefix gate:
      every row's seed must start with gate, a training row is refused naming the seed; featureNames must equal
      VALUE_FEATURE_NAMES). Both values score the same positions (evaluate is clip(0.4 P + 0.3 M + 0.3 A) read from the same
      feature vector) and are compared by the pooled AUC of "the scenario attacker wins" on the Player Turn 2 and 4 rows, with a
      seeded paired cluster bootstrap of the AUC difference over (scenario, baseSeed) clusters (--resamples, default 2000; 95%
      percentile interval; --seed, default 1). Verdict: pass iff the learned AUC is higher and the lower bound of the interval is
      above 0; else "learned value not better" (prints "R4 stops: learned value not better"); fewer than 90% usable resamples is
      "insufficient data"; a pooled AUC of evaluate that does not round to the 0.656 of the second R3 gate is "baseline not
      reproduced" (the rows are not the R3 gate positions: a data problem, no gate verdict). Reported extras: all Player Turns,
      per turn, per scenario, log-loss of both, a ten-bin calibration table of the learned value, counts of the test file.
      Writes gate.json and gate.md into <dir>. Plays no game. Exit code 0 for pass, 1 for any other verdict, 2 for bad input
      (before anything is written, also an existing <dir>/gate.json or gate.md without --force).
  arena value-cost-report --samples <json> --report <md> [--out <json>] [--force]
      The cost of the learned value (VEX-003): reads the samples file of the fork's sampler (eval/value-cost.eval.ts, a separate
      single-worker pass over positions of the r4trn games) and reports, per calibration scenario (sk-s7, sk-s28, lma-6, lma-8,
      demo-crossroads) and pooled, the median and the 90th percentile (nearest rank) of the milliseconds per call of evaluate,
      evaluateLearned, valueFeatures and one rollout, the ratio of the medians learned / evaluate, the share of a rollout spent
      in each value (a ratio of medians), the positions and calls per scenario, the machine load before and after, the model hash
      and the engine pin. Writes the Markdown report to --report and, with --out, the numbers as JSON. Plays no game. An invalid
      samples file (schema 1, every kind present and non-empty, finite non-negative numbers, the same positions for every kind)
      or an existing --report or --out without --force exits with 2 before anything is written.
  arena search-calibrate --out <dir> [--workers 5] [--budgets 4,8,16,32,128] [--scenarios sk-s7,sk-s28,lma-6,lma-8,demo-crossroads]
             [--seeds 5] [--max-steps 3000] [--timeout-ms 1800000] [--measure-sims 32] [--report <file>] [--config-out <file>]
      The cost calibration of the search bot (SEA-003): plays mcts2 (the default configuration with "sims" = each budget) as
      the ATTACKER against the default heuristic2 defender, LOS grid, seeds scal-0 .. scal-(seeds-1), plain and mirrored (10
      games per scenario and budget at the defaults, 250 in all), through the worker pool, in <dir> (the records, run.json,
      diffs/); running again with the same --out plays only the games without a record. The core-seconds of a game are the
      record's wall ms in its worker / 1000. The budget rule uses the p90 (nearest-rank) over ALL games of a budget pooled
      over the scenarios: 32 simulations if it is at most 300 core-seconds, else the largest of 16, 8 and 4 that fits,
      else "search not affordable" (printed; exit code 1; the report is written, the config is not). A game that fails or
      crashes has no cost: it is listed and counted, and the run is INCOMPLETE (exit code 1, no budget, no config) until
      the same --out is run again; a game that hits the watchdog counts at --timeout-ms (default 1800000 = 30 minutes; a value of
      300000 or less is refused) and is CENSORED: the budget is then not decidable. A budget whose games swallowed a
      search error or played fallback decisions (cheap-looking plain Heuristic 2) is likewise incomplete; truncated
      rollouts are reported loudly but do not block.
      After the games, one game per scenario at --measure-sims simulations is played in this process alone (a single
      worker, nothing in parallel) with the timed rollout hook: median and p90 milliseconds per rollout and per evaluate
      call, and the SD of the rollout value of the default preset. The report (--report, default <dir>/M1-r3-calibration.md)
      has the cost tables, the pooled p90 per budget, the primary budget, the grid, the SD, the machine load average
      before and after, the engine pin and the command. --config-out (default experiments/r3-search.json in this
      repository: the COMMITTED experiment config) holds { primaryBudget, grid, p90CoreSecondsPerGame, enginePin,
      seedPrefix, gamesPerCell, scenarios }; only the full run (budgets exactly 4,8,16,32,128, the five scenarios,
      --seeds 5, --max-steps 3000, --measure-sims 32) may write it: any other value needs --config-out; a run that did not measure all of
      4, 8, 16 and 32 writes a config marked "partial" with no primary budget. The seed prefix scal is disjoint from tune-g, cal, val,
      valb, fixv, arena-, d<digits>, gate, sval, r4trn, r4sel, r4acc, r5trn, r5acc and r5bacc.

  arena imitation-play --config <experiments/r5-imitation.json> --out <dir> [--r3-config <experiments/r3-search.json>] [--workers 5]
             [--seed-prefix r5trn] [--record actions] [--max-steps 3000] [--timeout-ms 1800000] [--plan-only]
  arena imitation-play --resolve-teacher [--r3-validation <validation.json>] [--r3-config <json>] [--h2-leaderboard <json>]
             [--teacher-fallback h2]
      The training games of the imitation experiment (R5, IME-001). The config freezes the teacher ("teacher": { id, spec, reason,
      source }), "seedsPerScenario", the core-second "budgetCoreSeconds" and the "enginePin". The teacher plays both seats against the
      default heuristic2 (as attacker against the default defender, as defender against the default attacker), on the 14 search
      scenarios, LOS grid, seeds <seed-prefix>-0 ..., each plain and mirrored, through the worker pool, into <dir> (the records of
      the arena, run.json with the command, parameters, commits and diffs/, imitation-play.json); running again with the same --out
      plays only the games without a record. Samples are taken from the teacher seat only (arena imitation-extract).
      --plan-only prints the plan and the core-second estimate against the budget and writes nothing. An mcts2 teacher is priced at
      the p90 core-seconds per game of its budget in the R3 calibration (--r3-config, default experiments/r3-search.json), a
      Heuristic 2 teacher at the survey rate. Refused with exit code 2, before any game and with nothing written: a config
      without a teacher, an estimate over the budget (the estimate and the budget are printed), a seed prefix that does not start with
      r5trn (r5acc, r5bacc, sval, r4trn, r4sel, r4acc, the gate and tuning prefixes and every other prefix included), an engine that is dirty
      or not the config's pin, a watchdog of 300000 ms or less, and an --out played with another teacher, engine, --max-steps or
      --record. A game without a record (failed, crashed, timed out) is listed and ends the command with exit code 1: run it again.
      --resolve-teacher applies the rule of IME-001 and prints the "teacher" block for the config: mcts2 at the primary budget of
      --r3-config when the R3 verdict of --r3-validation (the validation.json of "arena validate --mode search") is accepted,
      else the best registered Heuristic 2 variant of --h2-leaderboard ({ source, variants: [{ id, attackerWinRate }] }). A rejected
      verdict gives the variant; NO verdict (no --r3-validation, a missing file) is refused with exit code 2 unless
      --teacher-fallback h2 is given, and a variant without a listed win rate is marked as not ranked.
  arena imitation-extract --in <dir> --out <dir> --config <experiments/r5-imitation.json> [--feature-schema 1|2] [--same-as <r5 dataset dir | manifest.json>]
      Turns the records of an imitation-play run into the dataset of IMD-004: replays every game with the engine (the extractor of
      the fork), takes the decisions of the teacher seat with more than one legal action, and writes the shards (shard-NNNN.bin), the
      manifest.json (teacher, seed prefixes, engine commit, counts per split and scenario, sha256 of every shard) and
      extract-summary.json (games, samples, forced decisions and exclusions per scenario). Reads only r5trn games: a record of any
      other seed is refused, naming the seed. A game whose chosen action is not among the regenerated legal actions, or whose action
      keys collide, stops the extraction (a replay or featurisation defect), nothing is left in <dir>; every other exclusion (no
      winner, a capped game, a mismatching checkpoint) is counted. The output is byte-identical for the same records. Refused with
      exit code 2: --in without records, an engine that is dirty or not the config's pin, a <dir> that already holds a dataset.
      --feature-schema 1|2 (default 1: the R5 extraction, byte for byte) chooses the features of the vectors (IMF-003): 2 is the richer
      encoding; the manifest names the schema and its name lists, and the records are sized by them. --same-as <r5 dataset dir | manifest.json>
      makes it the re-extraction of the R5 records and compares with the R5 dataset (its directory, or its manifest.json: the shards are read
      from the same directory): at the start the teacher and the seed prefix must be the R5 manifest's and every R5 shard is verified; every
      the sha256 of the input record files must be those the R5 manifest lists in source.sources[].files (when it lists any); EVERY sample is
      compared sample by sample, in order, as it is produced (candidate count, chosen index, metadata word, split byte, streamed from the
      R5 shards), and the first difference stops the extraction at once, naming the sample index, scenario, seed and both values; after the
      last game the games, used games, samples, forced decisions, candidates, exclusions, per-split and per-scenario counts and teacherSeen
      must equal the manifest's. Any difference is exit code 2 listing both values (the teacher, teacherSeen and seed prefix first), no
      shard and no manifest are left in <dir>, and same-as-diff.json there keeps the differences. Otherwise the sha256 of the R5
      manifest.json (its dataset hash) and its engine commit go into the new manifest's source (sources[].derivedFrom). No game is played.
  arena imitation-cost --config <experiments/r5-imitation.json> --model <model.json> --out <dir> [--seeds 4] [--seed-prefix r5cost]
             (--decision-samples <json> | --no-decision-samples) [--acceptance-ratios <json>] [--max-steps 3000] [--timeout-ms 1800000] [--plan-only]
      The single-worker cost pass (IME-003, IMP-005). Plays ONE full game per arm, scenario and seed: the student (imit with the model),
      the default heuristic2 and the teacher of the config, each as the attacker against the default heuristic2 defender, on the five
      calibration scenarios (sk-s7, sk-s28, lma-6, lma-8, demo-crossroads), seeds <seed-prefix>-0 .. -(seeds-1) (plain, LOS grid), through
      the pool with one worker; the cost of a game is the record wall ms / 1000 core-seconds. Reports per arm, per scenario and pooled the
      median and the 90th percentile (nearest rank), the cost ratios student / teacher and student / default heuristic2, and the machine
      load average before and after; every arm lists the same scenarios and seeds, and a game without a record makes the pass INCOMPLETE
      (exit code 1, no ratio; run again with the same --out, which plays only the missing games). Run it after every other timed job on
      the machine has finished. Seeds: r5cost* only (every other family is refused). --decision-samples reads the samples file of the
      fork's per-decision timer (eval/imit-cost.eval.ts of the fork; run it from the fork worktree: COST_DIR=<records dir>
      COST_MODEL=<model.json> COST_OUT=<samples.json> nice -n 10 ../../node_modules/.bin/vitest run --config vitest.eval.config.ts
      eval/imit-cost.eval.ts, from packages/bots) and adds the median and p90 milliseconds of featurisation and scoring per decision; its
      model hash must be the model's and its engine commit the config's pin. One of --decision-samples and --no-decision-samples is REQUIRED (exit 2 without either; the report says which); --plan-only needs neither. The model file is loaded once per process (cache by path, mtime and size) and its first load time is reported apart from the games. --acceptance-ratios reads { studentOverTeacher, studentOverH2 }
      of the acceptance games for the cross-check (the two must agree within a factor of 1.5, else the report says so). Writes
      imitation-cost.md, imitation-cost.json, the records, run.json and diffs/ into <dir>. --plan-only prints the plan and plays nothing.
      Exit code 0 for a complete pass, 1 for an incomplete one, 2 for bad input (before any game): a seed prefix of another family, an
      engine that is dirty or not the config's pin, an invalid model, samples of another model, a <dir> of another kind of command or
      another student model, a watchdog of 300000 ms or less.
  arena imitation-ceiling --dataset <dir> --split train|validation [--out <dir>]
      The separability ceiling of a split of the dataset (IMF-004), a check BEFORE any training: for every decision an oracle picks uniformly
      at random among the candidates whose (action type index, numeric vector) is identical to the recorded one (float32 values compared
      exactly as stored), so it agrees with the teacher with probability 1/k when k candidates (the recorded one included) are identical;
      the ceiling is the mean of that over the decisions, overall and per action type for the types with at least 100 decisions. On the
      VALIDATION split the experiment STOPS (exit code 2, the refusal code, naming the failed condition and its threshold) when the
      ceiling over all decisions is below 0.90 or the ceiling of move.step is below 0.85 (a move.step with fewer than 100 decisions cannot
      be judged and fails); the thresholds are fixed in the code, there is no flag for them. On the train split the numbers are reported and
      decide nothing (exit 0). A passing ceiling is a necessary condition, not evidence of strength. Only the TRAIN and VALIDATION splits are
      read: --split test is refused ALWAYS (exit code 2, before the dataset is opened): the test split is opened once, by the gate of IME-002,
      which adds the ceiling of the test split to its report. --out writes imitation-ceiling.json (the verdict record: the numbers and the
      thresholds) and imitation-ceiling.md into <dir>; without --out nothing is written.
  arena imitation-featcost --samples <featcost-samples.json> --r5-accept <dir> [--dataset <dir>] [--engine-pin <commit>] [--out <dir>] [--pilot]
      The featurisation cost check (IMF-004), a check BEFORE any training: the projected cost of one game of the schema 2 student = the MEAN
      per-decision schema 2 featurisation time (the median would understate it: a few large fire decisions dominate a game) x the MEDIAN
      number of decisions per game of the R5 student arm. --samples is the output of the fork sampler (eval/featcost.eval.ts, 2000
      decisions drawn by the fixed seed imf004-featcost from the TRAIN split of the recorded r5trn games, replayed to their views and timed
      with schema 2 and schema 1 on cold views; run it from the fork worktree, packages/bots, alone on a quiet machine: COST_DIR=<r5trn records
      dir> COST_MANIFEST=<dataset manifest.json> COST_OUT=<featcost-samples.json> nice -n 10 ../../node_modules/.bin/vitest run --config
      vitest.eval.config.ts eval/featcost.eval.ts). --r5-accept is the R5 acceptance directory (validation.json and games-*.jsonl.gz): the
      decisions per game are searchStats.<seat>.decisions of the seat that played imit in every game record, and must add up to the student
      aggregates of validation.json. Reports the mean, median and p90 of both schemas, the machine load before and after (from the samples
      file), the projection and the verdict; exit code 2 (the refusal code, naming the threshold) when the projection is above 3.0
      core-seconds, which is a constant (no flag). --dataset checks the samples were drawn from that dataset (only its manifest.json is read),
      --engine-pin that the sampler ran at that engine commit. A samples file that is not the IMF-004 draw (not 2000 decisions, not the fixed
      seed, a pilot) is refused; --pilot reports a pilot file (COST_PILOT=1) as NOT the IMF-004 measurement (exit 0). No dataset sample is
      read. --out writes imitation-featcost.json and imitation-featcost.md into <dir>; without --out nothing is written.
  arena imitation-gate --dataset <dir> --model <dir> --baseline-predictions <json> --out <dir> [--resamples 2000] [--seed 1] [--force]
      The offline gate on teacher agreement (IME-002): evaluates the trained model (<dir> of the trainer: model.json, config.json) on the
      TEST split of the dataset (opened here for the first time) and compares the student's top-1 agreement with the teacher's choice
      against four baselines on the same decisions: uniform choice (expected 1/n), the first legal action, the most frequent action
      type of the train split followed by the first legal action of that type, and the context-free scorer (read from
      --baseline-predictions, written by python -m asl_rl.baseline_predict from the trainer's useContext:false run). Ties go to the
      lowest index everywhere. Pass iff the lower bound of the paired cluster bootstrap (clusters (scenario, baseSeed) from the
      dataset's clusters.json, --resamples, --seed, 95% interval) of student minus EACH baseline is above 0.05 AND the student's top-3
      agreement is above 0.70. Decisions: pass, "fail: not better than baseline" (the baselines not beaten are named; a low top-3 is
      listed too), "fail: top-3 too low"; a failing gate stops the experiment (no acceptance run). Writes gate.json (the verdict
      record, with the dataset hash, the model hash and the featureSchema it ran with, and the separability ceiling of the test split of
      IMF-004, overall and per action type, computed in the same single pass over the test split) and gate.md into <dir>. Plays no game. Exit code 0 for pass, 1 for a
      failing gate, 2 for bad input (before anything is written, and before any sample is read): a model and a dataset of different feature schemas (IMF-002: both schemas
      and both hashes are named), a model whose provenance dataset hash is not the sha256 of the
      dataset's manifest.json, predictions or clusters.json that do not belong to or line up with the dataset, an invalid model, a
      corrupt shard, an existing <dir>/gate.json or gate.md without --force.

  arena validate --candidates <best.json|history.jsonl|campaign dir> --space <json> --out <dir> [--mode attacker|defender] [--canaries <id,id,...>]
             [--canary-from <dir> [--canary-mirrored]] [--config <json>] [--top 3] [--workers 6] [--seed-prefix val] [--campaign-run <run.json>]
             [--record <mode>] [--max-steps 3000] [--timeout-ms 120000] [--resamples ${DEFAULT_VALIDATE_RESAMPLES}] [--report <file>]
  arena validate --plan ...        prints the games per arm and bot and the estimated core-seconds; plays nothing
  arena validate --report-only --out <dir> [--report <file>]
      The acceptance validation of a tuned vector (TUN-007): the default vector and each candidate (the best vector of
      best.json, or the top --top of history.jsonl by objective; ties go to the earlier generation, then the lower index;
      flagged candidates, the default vector and repeated hashes are left out) play the same games on fresh seeds
      <seed-prefix>-<k>, plain and mirrored, through the worker pool: V1 attacker vs the default H2 defender (25 rated
      scenarios, 1000 games), V2 vs pass (500), V3 each canary scenario vs pass (20 games), V4 the held-out scenarios vs
      the default H2 defender (200), V5 the candidate as defender vs the default H2 attacker (500), V6 vs random (500).
      Writes <out>/validation.json (per candidate: V1-V6 numbers, paired 95% bootstrap intervals, verdicts, hash, engine
      commit, command, git commit, local diff), the game records (games-NNNN.jsonl.gz, run.json, diffs/) and the markdown
      report (--report, default <out>/M1-r2b-validation.md). Running again with the same --out plays only the missing
      games. Failed and capped games are non-wins and stay in the denominators; fewer games than the requirement names
      give "insufficient data", never a pass. A candidate is accepted only when every game of the default and of the
      candidate ended with a record and no cap; otherwise the verdict is "insufficient data (rerun the same --out)".
      The canary scenarios are the 16 of the survey (the default wins 10 of 10 games against pass), pre-registered;
      --canaries replaces them. --canary-from <arena run dir> derives a list from the default's games against pass
      (--canary-mirrored counts mirrored games too) for comparison only: it is printed with the difference and
      recorded, and never gates acceptance. --space checks that each candidate lies in
      the search space. The run is refused unless the engine is the clean commit recorded in the campaign's run.json
      (--campaign-run, default: beside the candidates file). Seed prefixes of the campaign, calibration, gate and
      baselines are refused. A rerun of the same --out with another --max-steps or --record is refused. --record default ${DEFAULTS.record}. Exit code 0 also when no vector is accepted: read
      the report ("no accepted improvement").
      --mode defender (default attacker = everything above, unchanged) is the Stage B validation of a defender vector
      (DEF-005, DEF-006): the BASE is the default heuristic2 vector, the candidate plays the scenario's defender against an
      attacker, the seed prefix is valb (--seed-prefix val is refused: those are Stage A's games), and the checks are
      paired against the base on the same seeds: W1 defender vs the default H2 attacker (25 rated scenarios, 1000 games:
      gain >= 0.03, paired 95% interval above 0, own casualty VP at most 10% higher), W2 vs the stronger attacker (500,
      not lower by more than 0.02), W3 each defender canary scenario vs the default H2 attacker (20 games, at most 2 fewer
      wins), W4 the held-out scenarios (200, not worse), W5 attacker-seat neutrality (the candidate and the base as
      attacker vs the default H2 defender, 10 plain seeds on 25 scenarios = 250 games each: winner and action count must
      equal), W6 vs random (500, not lower by more than 0.03, no swallowed error, no capped game). The stronger attacker
      is the second opponent of --config (default experiments/tune/stageB.config.json); the canaries are those of
      experiments/tune/stageB.canaries.json (pre-registered: the rated scenarios in which the default H2 defender won every
      game against the default H2 attacker in the 6x6 matrix records) unless --canaries is given. --canary-from is Stage A
      only. Acceptance needs W1-W6 and zero failed or capped games of the base and of the candidate, else "insufficient
      data (rerun the same --out)". The report is <out>/M1-r2b-stageB-validation.md.

  arena validate --mode fixes --out <dir> [--engine-pin <sha>] [--workers 6] [--seed-prefix fixv] [--record <mode>]
             [--max-steps 3000] [--timeout-ms 120000] [--resamples ${DEFAULT_VALIDATE_RESAMPLES}] [--report <file>]
  arena validate --mode fixes --plan --out <dir> ...      prints the plan (games per arm and bot, the flag-by-flag fallback, the estimates and the 20-game timing probe); plays nothing
  arena validate --mode fixes --report-only --out <dir> [--report <file>]
      The pre-registered validation of the Heuristic 2 play fixes (FIX-008): the candidate (the defaults with the six flags
      fixVehicleInTarget, fixLosFp, fixOwnMeleeFire, fixSmallArmsVsVehicles, fixCcAttack, fixClearPosture at 1, as a variant spec
      of heuristic2) and the default heuristic2 play the same games on fresh seeds fixv-<k>, plain and mirrored, in the 25 rated
      scenarios, paired by seed with paired bootstrap 95% intervals: F1 attacker vs pass (1000 games: the pooled win rate not
      lower than the default's; the gain pooled over sk-s31, lma-4, sk-s33 with its interval above 0), F2 attacker vs the default
      H2 defender (1000: lower bound of the gain above -0.02), F3 defender vs the default H2 attacker and vs R1 (500 each: the
      attacker's win rate against the candidate not higher, lower bound of the reduction above -0.02, and lower in lma-6), F4 vs
      random on both seats (500 each: a drop of at most 0.03, zero errors, no capped game), F5 per scenario (the 40 games of F1:
      at most 3 wins fewer than the default). Precedence: a capped game of the candidate is "rejected"; otherwise any failed
      game of the candidate or the default, or a capped game of the default, is "insufficient data (rerun the same --out)"
      whatever the checks say, never accepted, and starts no flag stage; otherwise the checks decide. Only when the full
      candidate is rejected are the six single-flag variants played and judged with the same checks (flag by flag; the default's
      games are not played again): the flags that pass alone become heuristic2-f1, none is "no accepted improvement".
      Writes <out>/validation.json, the game records (games-NNNN.jsonl.gz, run.json, diffs/) and the markdown report (--report,
      default <out>/M1-h2-fixes-validation.md). Running again with the same --out plays only the missing games. The plan is
      printed first (also before a run). The engine must be a clean commit that knows the six flags (the plan itself does not
      need them); --engine-pin <sha> (a prefix is enough) refuses any other engine commit. Seed prefixes of other phases, val and
      valb included, are refused; the default is fixv. Exit code 0 also when nothing is accepted: read the report.

  arena validate --mode search --out <dir> [--config experiments/r3-search.json] [--workers 5] [--seed-prefix sval] [--record actions]
             [--max-steps 3000] [--timeout-ms 1800000] [--resamples ${DEFAULT_VALIDATE_RESAMPLES}] [--report <file>] [--exploratory-only]
  arena validate --mode search --plan-only --out <dir> [--config <file>] ...   prints the plan (arms, games per arm and bot, the estimated core-seconds from the calibration p90); plays nothing
  arena validate --mode search --report-only --out <dir> [--report <file>]
      The acceptance validation of the search bot (SEA-004). It reads the primary budget (4, 8, 16 or 32 simulations), the grid
      and the engine pin from the committed experiment config of the calibration (--config, default experiments/r3-search.json)
      and refuses, with exit code 2 and before anything is played, a missing, partial or "search not affordable" config, a
      budget outside 4, 8, 16, 32, an engine that is not at the engine pin of the config (SEA-006: calibration, validation and
      leaderboard run at one pin; there is no override) or not clean, a seed prefix that does not start with sval (every other
      phase's prefix is refused, and the other modes refuse sval) and a --timeout-ms of 300000 or less is refused (default
      1800000 = 30 minutes per game, so that a slow game is never censored). mcts2 at the primary budget (the default
      configuration with "sims" = the budget), the default heuristic2 and, when heuristic2-t1 is in the registry, heuristic2-t1
      play the same games on seeds sval-<k>, plain and mirrored, LOS grid, in the 14 search scenarios, played afresh at this pin:
      SV1 attacker vs the default H2 defender (44 games per scenario, 616 per bot: gain at least 0.05 over the default with a
      paired 95% interval above 0, and above 0 over heuristic2-t1 when it exists, else the report says the comparison was not
      possible), SV2 attacker vs pass (28 per scenario, 392: the lower bound of the paired interval of the difference above -0.02),
      SV3 the canary scenarios (the pre-registered survey canaries among the 14; the first 20 games of SV2: at most 2 wins fewer
      than the default), SV4 defender vs the default H2 attacker (392: lower bound above -0.03), SV5 zero failed, crashed or
      timed-out games and zero swallowed errors. Win rate is reported with median and p90 core-seconds per game (record ms /
      1000, nearest-rank) for every arm. Precedence: a capped game of mcts2 is "rejected"; otherwise any failed game of any
      arm, or a capped game of a comparator, is "insufficient data (rerun the same --out)" (exit code 1), never accepted;
      otherwise the checks decide: all five passing is accepted (the report names the configuration and its parameter hash),
      else "no accepted improvement" with the numbers (exit code 0). After the primary validation the exploratory curve is
      played (greedy2 with K 3 and mcts2 at the other grid budgets, 196 games per bot on the first 7 seeds of SV1; reported
      only, never part of the acceptance); --exploratory-only plays and reports that curve alone (validation-exploratory.json,
      report default <out>/exploratory-curve.md). Writes <out>/validation.json, the game records, run.json, diffs/ and the
      markdown report (--report, default /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r3-validation.md).
      Running again with the same --out plays only the missing games.

  arena validate --mode value --phase select|accept --out <dir> [--config experiments/r4-value.json] [--r3-config experiments/r3-search.json]
             [--workers 5] [--timeout-ms 1800000] [--seed-prefix r4sel|r4acc] [--report <file>] [--force]
  arena validate --mode value --phase <select|accept> --plan-only --out <dir> ...   prints the plan (arms with their specs, games per arm and group, the estimated core-seconds from the R3 calibration p90, "not calibrated" for an arm the calibration does not cover); plays nothing and writes nothing
      The validation of the learned state value (VEX-001, VEX-004, VEX-005, VEX-006): mcts2 with the trained model against R3's
      mcts2 (A0) and the default heuristic2, in two phases that share nothing. The primary budget P (4, 8, 16 or 32) and the
      engine pin come from --r3-config (R3's committed experiment config; a missing, partial or "search not affordable" one is
      refused); --config is R4's experiments/r4-value.json with modelPath (relative to the RL repo root), modelHash (the model must
      load and have that hash) and enginePin (it must equal R3's pin and the engine checkout, which must be clean: engine pin
      mismatch is refused, there is no override). Every game is played in the grid LOS mode with --max-steps 3000 and a per-game
      watchdog --timeout-ms (a limit of 300000 or less is refused; default 1800000), on the same seeds for every arm.
      --phase select (seeds r4sel-0 .. 7, plain and mirrored): A0 and every candidate of the grid (sims in P, P/2, P/4 with at
      least 4, opponentTurns 1 and 0) as attacker vs the default H2 defender in the 14 search scenarios, 224 games per arm. The
      cheapest candidate (lowest median core-seconds) whose win rate is not more than 0.03 below A0's is chosen: it is written as
      "chosen" into --config after the report (an existing "chosen" is refused unless --force), exit code 0.
      "no configuration chosen" (the change stops) and "insufficient data (rerun the same --out)" are exit code 1. Report default
      /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-selection.md.
      --phase accept (seeds r4acc-0 .. 21, needs "chosen" in --config, else run the select phase first): SV1 attacker vs the
      default H2 defender (44 games per scenario, 616 per arm: the candidate, A0 and the default H2 attacker), PASS attacker vs
      pass (28 per scenario, 392: the candidate and the default H2 attacker), DEF defender vs the default H2 attacker (392: the
      candidate and the default H2 defender). Checks VC1 to VC6 of VEX-005 with paired intervals bootstrapped over (scenario, seed)
      clusters; the report states the verdict first (accepted: the full spec, the model hash and the parameter hash; otherwise "no
      accepted improvement" with the numbers) and the gain over the default H2 attacker for the delivery rule (VEX-006). Exit
      code 0 for accepted, 1 for "no accepted improvement" and for "insufficient data (rerun the same --out)". Report default
      /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-validation.md.
      Seed prefixes: select accepts r4sel* only and accept r4acc* only (every other prefix, the other phase's included, is
      refused, and the other modes refuse both); an --out that holds the other phase's results is refused. Writes
      <out>/validation.json, the game records, run.json, diffs/ and the markdown report. Running again with the same --out plays
      only the missing games. Every refusal is exit code 2 before any game is played and before anything is written.

  arena validate --mode imitation --out <dir> [--config experiments/r5-imitation.json] [--r3-config experiments/r3-search.json] [--r4-config experiments/r4-value.json]
             [--workers 5] [--timeout-ms 1800000] [--seed-prefix <the acceptance prefix of the config>] [--report <file>]
  arena validate --mode imitation --plan-only --out <dir> ...   prints the plan (arms with their spec strings, games per arm in each group, the estimated core-seconds, "not calibrated" for the student); plays nothing and writes nothing
      The acceptance of the imitation student (IME-004, IME-005, IME-006): the student (the bot imit with the model of the config) against
      the default heuristic2 and the teacher, on seeds <acceptance prefix>-* (r5acc-*, or r5bacc-* for the schema 2 student; plain and mirrored) in the 14 search scenarios, grid LOS, --max-steps 3000 and a
      per-game watchdog --timeout-ms (a limit of 300000 or less is refused; default 1800000), the same seeds in every arm. Group ATT (seeds
      <prefix>-0 .. 21, 616 games per arm): the arm as attacker vs the default H2 defender, arms student, default H2 and teacher; group PASS (<prefix>-0 .. 13, 392):
      attacker vs pass, arms student and default H2; group DEF (<prefix>-0 .. 13, 392): the arm as defender vs the default H2 attacker, arms student and default H2.
      Checks PC1 strength, PC2 teacher gap (not applicable when the teacher's gain is under 0.05 or its interval does not exceed 0), PC3 cost (0.25 of a
      search teacher's median, 2 times the default H2's median for a Heuristic 2 teacher), PC4 pass guard, PC5 defender guard, PC6 integrity (student arm:
      engine rejections, fall-backs, swallowed errors, failed and capped games) and PC7 canaries, with paired intervals bootstrapped over (scenario, seed)
      clusters. A capped student game is "rejected"; otherwise a failed game of any arm gives "insufficient data (rerun the same --out)". The report states
      the verdict first (accepted: the full student spec, the model hash and the parameter hash; otherwise "no accepted improvement"), the delivery decision
      of IME-005, the leaderboards with Wilson intervals and the limits paragraph (--report, default
      /Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r5-validation.md). Exit code 0 for accepted, 1 for "no accepted improvement"
      and for "insufficient data". --config is experiments/r5-imitation.json with the frozen teacher and "student": { modelPath (relative to the RL repo
      root), modelHash (the model must load and have it), datasetHash (the model's provenance must say it), gateRecord (the gate.json of arena imitation-gate,
      which must say pass for this model and dataset) } and enginePin (it must equal the pin of --r3-config, the pin of --r4-config when that file exists, and
      the clean engine checkout; there is no override). Seed prefix (IMF-005): the config names the acceptance prefix with "acceptSeedPrefix": "r5acc" (the default, so the R5
      config works unchanged) or "r5bacc" (R5b, the fourth seed family next to r5trn, r5cost and r5acc; the same arms, 616 / 392 / 392 games per arm and checks PC1-PC7 as R5); the
      command takes that family only (--seed-prefix may add a suffix, r5bacc2; r5acc with an r5bacc config, r5bacc with an r5acc config, r5trn, r5cost, r4*, sval and every other
      prefix are refused), and every other command refuses r5acc and r5bacc.
      Writes <out>/validation.json, the game records, run.json, diffs/ and the markdown report. Running again with the same --out plays only the missing games.
      Every refusal is exit code 2 before any game is played and before anything is written.

  arena ppo-rollout --model <model.json> --scenario <id> --side <id> --opponent <spec> --seeds <prefix> --games <n> [--mirror] --out <dir> [--iteration <k>] [--gamma 0.999] [--workers 6] [--max-steps 6000]
      R6 (PPO-003), the Node side of the bridge to the Python PPO trainer: plays --games episodes of the learner (--side of --scenario) with the policy of the model against --opponent on the worker pool and
      writes the learner's decisions as flat little-endian typed arrays plus manifest.json into --out (the layout is in .superpowers/sdd/tasks/interfaces.md of the RL repo: context.f32, cand_numeric.f32,
      cand_type.i32, cand_offset.i32, chosen.i32, logp.f32, value.f32, reward.f32, forced.u8, episode.i32, done.u8). The model must be a feature schema 2 model WITH a value head (PPO-001). The learner samples its action
      from the softmax of the model's logits at temperature 1 (inverse CDF, one draw of rngFor(seed, side, "ppo") per non-forced decision); logp and value come from the same forward pass as the imit bot's; a forced
      decision (one legal action) records chosen 0, logp 0 and the model's value of that state. The reward is the shaped reward of PPO-002 with --gamma (default 0.999). The seed of episode i is <prefix>-<i>
      (<prefix>-<k>-<i> with --iteration k, the form of the training loop); with --mirror, --games must be even and the episodes are games/2 seeds, each followed by its mirrored game. The prefix must be of the
      r6trn family (the pilot form r6trn-pilot works). --opponent is a registered bot id or a heuristic2+<overrides> / mcts2+<overrides> variant spec; an unknown id is refused (the registry would silently play random),
      as is a remote: bot. Refused with exit code 2, before any game is played and with nothing written (--out is not even created): a seed prefix that is not r6trn*, a model of feature schema 1 or without a value head, an
      existing non-empty --out, an unknown opponent spec, an opponent that cannot play the opposite seat, an unknown scenario or side, an odd --games with --mirror. A failure of an episode (features, forward pass, game) fails the
      command (exit code 1) with the seed in the message and writes no manifest; a game is never silently dropped. The same model, seeds, opponent and engine give byte-identical files for any --workers (the manifest holds no
      time, path or worker count). counts.emptyEpisodes counts episodes in which the game ended before the learner decided. --max-steps stops a game after that many actions (capped, reward -1), default 6000.

  arena ppo-train --config <experiments/r6-ppo-<cell>.json> --out <run dir> [--resume] [--pilot] [--workers <n>] [--mlflow] [--python-cmd "<cmd>"]
      R6 (PPO-005), the training loop of the PPO bot: iteration-synchronous, resumable, one configuration file and one run directory. For iteration k = 1..N it plays gamesPerIteration mirrored episodes of the
      learner with the current model (the rollout of ppo-rollout, in-process) on the seeds r6trn-<k>-<i>, runs one update of the Python trainer (python -m asl_rl.train_ppo, a subprocess: --python-cmd, default
      "uv run --no-sync python", run in the python/ directory, the environment passing through) to models/iter-<k>.json (+ iter-<k>.pt, the optimiser state), deletes rollouts/iter-<k> unless the configuration says
      keepRollouts, and appends ONE line to metrics.jsonl (written last: the trainer's metrics plus rollout, train and iteration milliseconds, os.loadavg at the start and at the end, the sha256 of the model and of
      the state). models/iter-0.json is built by the trainer from initialModel (a path and its sha256, or scratch with normalisationFrom) before iteration 1. Seeds never repeat across the iterations of a run; two runs
      of one configuration play the same seed sequence. Every selectEvery iterations of a FULL run the loop plays the greedy checkpoint (the imit bot of models/iter-<k>.json) as the learner against the training
      opponent on the fixed seeds r6sel-<j> (selectGames games = half as many seed clusters, each with its mirror; the SAME seeds every time), recorded in full (game records with provenance) in selection/iter-<k>/,
      and appends {iteration, modelSha256, games, wins, losses, draws, capped, winRate} to selection.jsonl. The training games are not stored as game records (reproducible from seed, model sha256, opponent and engine
      commit, PPO-005); the evaluation games are.
      The configuration is frozen before the first iteration and hashed (sha256 of its canonical JSON, defaults filled in); keys: scenarioId, side, opponent, initialModel, hyper (gamma, lambda, epsilon, entropyCoef,
      valueCoef, lr, epochs, minibatch, gradClip, seed, threads, network{valueHidden}), gamesPerIteration (even), iterations, selectEvery, selectGames (even), acceptGames (even), seedPrefixes {train: r6trn*,
      select: r6sel*, accept: r6acc*}, workers, enginePin, keepRollouts (default false), mlflow (default false); an unknown key is refused. config.json (the file verbatim), ppo-hyper.json (the trainer's configuration),
      run.json (config hash, the commits of this repo and of the engine with their dirty flags and diff hash, the command line, pilot, status running|finished|failed, the sha256 of the model of every iteration) are
      written into --out.
      --resume continues the run in --out from its last finished iteration (the run directory is the state): the chain of models up to the last metrics line and the configuration hash are verified first, an
      iteration without a metrics line is redone from its start, and the resumed run produces the same models as an uninterrupted one. --pilot (PPO-006): 3 iterations of the configured size on r6trn-pilot-<k>-<i>,
      no selection evaluation, run.json says pilot: true (a pilot run directory is never a candidate). --workers overrides the configured workers (it changes no byte of the models). --mlflow (or "mlflow": true in
      the configuration) logs the configuration as params and every iteration's metrics and every selection result as stepped metrics at $MLFLOW_TRACKING_URI (default http://127.0.0.1:5000); an MLflow failure never
      fails the run (mlflow-pending.json). Refused with exit code 2, before any game: an unknown key or a value out of range, a training prefix that is not r6trn* (r6sel*, r6acc* and every earlier family are
      refused), an engine that is not the pinned commit or is dirty, an initial model whose sha256 differs from the file, a non-empty --out without --resume, a --resume whose configuration hash or pilot flag differs from
      run.json or whose chain of models is broken. A trainer failure (exit code 2: its refusal; any other: 1) or a failed episode fails the run: status failed, the message kept in run.json, the half-finished iteration
      redone on --resume.

  arena ppo-pilot --config <experiments/r6-ppo-<cell>.json> --out <dir> [--workers <n>] [--mlflow] [--python-cmd "<cmd>"]
      R6 (PPO-006), the pilot of a cell and its verdict: the same driver as ppo-train in pilot mode (3 iterations of the configured size on the seeds r6trn-pilot-<k>-<i>, no in-loop selection, run.json says pilot:
      true, MLflow off unless --mlflow) with the rollouts of the pilot kept (keepRollouts forced on for the pilot only; it is not part of the configuration hash), then the checks that must pass before the full run:
      (1) every iteration finished with finite diagnostics; (2) the importance ratio check of PPO-004 held at epoch 0 of every iteration (ratioCheck.meanAbsLogRatio of the trainer's metrics, tolerance 0.001);
      (3) the rollout of iteration 1 repeats byte-identically on ONE worker (it is run again with workers 1 into a temporary directory and compared, file by file with sha256 and the manifest, with the kept rollout
      made with the configured workers); (4) projectedHours = (iterations * meanIterationMs + (iterations / selectEvery) * selectionMs) / 3.6e6 is at most 8 (the 8 hour limit), meanIterationMs being the mean
      wall time of the pilot's iterations and selectionMs the measured wall time of ONE selection evaluation of the last pilot model (selectGames games, in <out>/selection-timing, a timing measurement that is never
      a run and never offered to selection); the machine load (os.loadavg 1 minute) before the first iteration and after the last, and the workers, are recorded; the projection is for ONE arm; (5) reported without
      threshold: the share of forced decisions, the mean decisions per episode, the mean candidates per decision, the learner's win/loss/draw/capped counts and the mean episode return per iteration, the trainer's
      diagnostics of the last iteration (KL, clip fraction, entropy, explained variance). Writes pilot.json (the verdict and every number) and pilot.md (the table of the five checks) into --out. Exit code 0 when
      checks 1 to 4 all pass; exit code 2 naming each failed check, its number and its threshold, when one fails (a failed trainer or rollout in the pilot is a failed check 1); exit code 2 before any game for a
      refusal: a configuration that is not valid or frozen, a non-empty --out, or an --out that already holds pilot.json (the pilot is NOT repeated on the same configuration: a retry needs a new dated
      configuration file, a ledger ruling that names the failed check, and a new --out). The pilot's models are not candidates: selection and acceptance refuse a run directory that is a pilot.

  arena validate --mode ppo --chosen <chosen.json> --out <dir> [--workers <n>] [--plan-only]
      R6 (PPO-007), the acceptance of the checkpoint chosen by arena ppo-select, ONCE per cell, on the fresh seeds of the run's configuration (seedPrefixes.accept, r6acc*; r6trn, r6sel, r5*, r4* and every
      prefix owned by another command are refused): seeds <prefix>-0 .. <prefix>-(acceptGames/2 - 1), each with its mirror (one cluster), acceptGames games per cell. Cells: the chosen model (the greedy imit
      bot, as the selection plays it) on its side against (A) R1 heuristic, (B) mcts2+eyJzaW1zIjoxNn0 (mcts2 at 16 simulations), (C) pass; the references on the same seeds: default heuristic2 as the learner
      against R1 (D1) and against mcts2@16 (D2). All games go through the recorded play path (full records with provenance) into --out. Statistics: the learner's win rate per cell with a 95% interval by the
      cluster bootstrap over seed clusters (10000 resamples, a fixed generator seed; a draw or a capped game is not a win and stays in the denominator); the gain over default heuristic2 against R1 and
      against mcts2@16 by the paired cluster bootstrap. Verdict (pre-registered): PA1 (the criterion) the lower bound against R1 above 0.5, the outcome; PA2 (stretch) the same against mcts2@16; PA3 the win
      rate against pass with its interval (no threshold); the gains (no threshold). The choice is read from the run directory: --chosen must be byte-identical to <runDir>/chosen.json (written there by
      ppo-select). Writes validation.json and validation.md into --out, and acceptance.json (config hash, prefix, the choice's sha256, --out) into the run directory before the first game. Refused with exit
      code 2 before any game: no or unknown chosen.json, or none recorded in the run directory; a run that is not a finished full run (a pilot, a running or failed run); a config hash of chosen.json, run.json
      and config.json that differ; a model file whose sha256 is not the one recorded in chosen.json, run.json and selection.jsonl; an engine that is not the run's pin or is dirty; an --out that holds the
      acceptance of another chosen.json or prefix, or a decided verdict whose games all have a record; a run already accepted in another --out or with another choice. A game without a record leaves the
      verdict open ("insufficient" while it is a game of cell A; otherwise PA1 is decided and final and only the other cells are incomplete): the only remedy is to rerun the same --out, which plays the
      missing games on the same seeds and carries a decided PA1 over unchanged. --workers defaults to the run's configured workers. --plan-only prints the cells, games, seeds, bots and their fingerprints
      and plays and writes nothing. Exit code 0 when PA1 passes and every game has a record, 1 for a fail or an open verdict.

  arena ppo-select --runs <runDirA>,<runDirB>,... --out <chosen.json>
      R6 (PPO-007), the choice of the checkpoint of ONE cell, before any acceptance game: every run directory must be a FINISHED full run of arena ppo-train (not a pilot, not running, not failed), its
      config.json the frozen configuration of its run.json (same hash), its selection prefix r6sel*, and the runs must share scenario, side, opponent, selection prefix, selectGames and engine pin (refused
      otherwise, naming the difference). Every line of each run's selection.jsonl must name the model file of its iteration by the sha256 of the file (and of run.json). The chosen checkpoint is the line
      with the highest winRate over ALL lines of ALL the runs (a line whose winRate is not wins/games is refused); ties to the later iteration, a remaining tie to the run listed first. Writes the choice
      into EVERY listed run directory as <runDir>/chosen.json (a run that already holds one is refused: a cell is chosen once) and the same bytes to --out (chosen.json: schema 1, cell, runDir, arm init|scratch,
      iteration, modelPath, modelSha256 of the file, configHash, selection, candidates, learningSignal {firstWinRate, bestWinRate, firstWilson95, noLearningSignal}) and prints the candidates and the choice.
      noLearningSignal (design D5) is true when the best win rate is not above the first evaluation's (same run) by more than the half-width of that evaluation's Wilson 95% interval: printed as
      "NO LEARNING SIGNAL", reported only, it never blocks (exit 0). No game is played. Exit code 2 for every refusal, and for an --out that exists (a choice is never overwritten).

Exit codes: 0 success, 1 runtime failure, 2 bad invocation.
`;

type Values = Record<string, string | boolean | undefined>;

function parse(argv: string[], options: Record<string, { type: 'string' | 'boolean' }>): Values {
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values as Values;
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

function required(v: Values, name: string): string {
  const s = v[name];
  if (typeof s !== 'string' || s.length === 0) throw new UsageError(`--${name} is required`);
  return s;
}

function optional(v: Values, name: string): string | undefined {
  const s = v[name];
  return typeof s === 'string' ? s : undefined;
}

function positiveInt(v: Values, name: string, fallback: number): number {
  const s = optional(v, name);
  if (s === undefined) return fallback;
  if (!/^\d+$/.test(s) || Number(s) <= 0 || !Number.isSafeInteger(Number(s))) {
    throw new UsageError(`--${name} must be a positive integer, got "${s}"`);
  }
  return Number(s);
}

function oneOf<T extends string>(v: Values, name: string, allowed: T[], fallback: T): T {
  const s = optional(v, name);
  if (s === undefined) return fallback;
  if (!(allowed as string[]).includes(s)) throw new UsageError(`--${name} must be one of ${allowed.join(', ')}, got "${s}"`);
  return s as T;
}

function list(s: string, what: string): string[] {
  const items = s.split(',').map((x) => x.trim());
  if (items.some((x) => x.length === 0)) throw new UsageError(`--${what} has an empty entry: "${s}"`);
  const seen = new Set<string>();
  for (const x of items) {
    if (seen.has(x)) throw new UsageError(`duplicate ${what === 'bots' ? 'bot' : 'scenario'} "${x}" in --${what}`);
    seen.add(x);
  }
  return items;
}

/** `all`, `r1` or a comma list of known scenario ids. */
function resolveScenarios(spec: string): string[] {
  if (spec === 'all') return [...ALL_STARTER_KIT];
  if (spec === 'r1') return [...R1_SCENARIOS];
  const ids = list(spec, 'scenarios');
  for (const id of ids) if (!scenarioById(id)) throw new UsageError(`unknown scenario "${id}" (use all, r1 or a comma list of ids)`);
  return ids;
}

function resolveBots(spec: string): string[] {
  const ids = list(spec, 'bots');
  for (const id of ids) {
    if (isVariantSpec(id)) {
      try {
        resolveVariant(id);
      } catch (e) {
        throw new UsageError(`bad variant bot "${id}": ${e instanceof Error ? e.message : String(e)}`);
      }
      continue;
    }
    if (!id.startsWith(REMOTE_PREFIX)) continue;
    const refused = checkEndpointUrl(id.slice(REMOTE_PREFIX.length));
    if (refused) throw new UsageError(`bad remote bot "${id}": ${refused}`);
  }
  return ids;
}

function shellQuote(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** Drops credentials from a URL before it is stored anywhere. */
function safeUri(uri: string): string {
  try {
    const u = new URL(uri);
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '<invalid url>';
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A deep copy of `value` with every occurrence of the `home` path (at a path boundary) replaced by `~`. */
export function redactHome<T>(value: T, home: string | undefined): T {
  const h = home?.replace(/\/+$/, '');
  if (!h) return value;
  const re = new RegExp(`${escapeRegExp(h)}(?=/|$|[^\\w.-])`, 'g');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(re, '~');
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Win rates without NaN or infinite values: MLflow rejects a batch that holds one. */
export function finiteWinRates(rates: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(rates).filter(([, v]) => Number.isFinite(v)));
}

/** Every bot's share of the decided games it won against other bots (self-play excluded); NaN without any. */
function winRates(d: LeaderboardData): Record<string, number> {
  const tally = new Map<string, { wins: number; n: number }>();
  const add = (bot: string, wins: number, n: number): void => {
    const t = tally.get(bot) ?? { wins: 0, n: 0 };
    t.wins += wins;
    t.n += n;
    tally.set(bot, t);
  };
  for (const b of d.bots) add(b.key, 0, 0);
  for (const c of d.matrix) {
    if (c.botA === c.botB) continue;
    add(c.botA, c.winsA, c.games);
    add(c.botB, c.games - c.winsA, c.games);
  }
  return Object.fromEntries([...tally].map(([bot, t]) => [bot, t.wins / t.n]));
}

interface DirRecords {
  /** The light summaries of every record, not the records: a run of tens of thousands of games has to fit in memory. */
  records: RecordSummary[];
  damaged: { file: string; members: number }[];
}

function requireDir(dir: string): void {
  if (!existsSync(dir)) throw new Error(`directory not found: ${dir}`);
}

/** Streams every `games-*.jsonl.gz` of `dir`, keeping the summary of each record only. */
function readDir(dir: string): DirRecords {
  requireDir(dir);
  const out: DirRecords = { records: [], damaged: [] };
  const intern = new SummaryIntern();
  for (const name of gameFiles(dir)) {
    const r = readSummaries(join(dir, name), (s) => void out.records.push(s), intern);
    if (r.truncated) out.damaged.push({ file: name, members: r.damagedMembers });
  }
  return out;
}

function warnDamaged(io: CliIo, damaged: DirRecords['damaged']): void {
  for (const d of damaged) io.stderr.write(`warning: ${d.file} has ${d.members} damaged part(s); the intact records were read\n`);
}

/** The attacking side of an engine scenario, as `report` and `matrix-report` read it; undefined for a scenario the engine cannot load. */
export function engineAttackerOf(scenarioId: string): string | undefined {
  const sc = scenarioById(scenarioId);
  return sc ? attackerOfScenario(sc) : undefined;
}

function writeLeaderboard(records: RecordSummary[], outDir: string, opts: LeaderboardOptions): LeaderboardData {
  const data = buildLeaderboard(records, opts);
  mkdirSync(outDir, { recursive: true });
  writeAtomic(join(outDir, 'leaderboard.md'), renderMarkdown(data));
  writeAtomic(join(outDir, 'leaderboard.html'), renderHtml(data));
  return data;
}

/** Writes a file through a temporary sibling and a rename, so a crash never leaves it half written. */
function writeAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function writeRunJson(outDir: string, m: RunManifest): void {
  writeAtomic(join(outDir, 'run.json'), `${JSON.stringify(m, null, 2)}\n`);
}

/** The previous `run.json` of `outDir`: absent, parsed, or present but unreadable (kept as raw bytes). */
type PrevManifest = { kind: 'none' } | { kind: 'ok'; manifest: Partial<RunManifest>; raw: Buffer } | { kind: 'corrupt'; raw: Buffer; error: string };

function readPrevManifest(outDir: string): PrevManifest {
  const path = join(outDir, 'run.json');
  if (!existsSync(path)) return { kind: 'none' };
  const raw = readFileSync(path);
  try {
    const m = JSON.parse(raw.toString('utf8')) as unknown;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Error('not a JSON object');
    return { kind: 'ok', manifest: m as Partial<RunManifest>, raw };
  } catch (e) {
    return { kind: 'corrupt', raw, error: (e as Error).message };
  }
}

/** Keeps the manifest of an earlier run in this directory, since its records still point at it; a broken one is kept too. */
function archivePreviousManifest(outDir: string, prev: PrevManifest, io: CliIo): void {
  if (prev.kind === 'none') return;
  const dir = join(outDir, 'manifests');
  const id = prev.kind === 'ok' ? prev.manifest.id : undefined;
  let name: string;
  if (typeof id === 'string' && /^[\w.-]+$/.test(id)) {
    name = `${id}.json`;
  } else {
    name = `${new Date().toISOString().replace(/[:.]/g, '-')}-corrupt.json`;
    const why = prev.kind === 'corrupt' ? prev.error : 'it has no usable id';
    io.stderr.write(`warning: the previous run.json in ${outDir} is unreadable (${why}); kept as manifests/${name}\n`);
  }
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, name), prev.raw);
}

/**
 * Refuses (exit 2) to add games to an `--out` that holds games of another LOS mode, or of another rules version of a
 * requested scenario: the leaderboard cannot merge them without `--allow-mixed`.
 */
function assertCompatibleOut(outDir: string, existing: RecordSummary[], prev: PrevManifest, los: LosMode, scenarios: string[]): void {
  const hint = 'use a new --out or pass --allow-mixed';
  const prevLos = prev.kind === 'ok' ? prev.manifest.params?.['los'] : undefined;
  const otherLos = new Set(existing.map((r) => r.los).filter((l) => l !== los));
  if (typeof prevLos === 'string' && prevLos !== los) otherLos.add(prevLos as LosMode);
  if (otherLos.size > 0) {
    throw new UsageError(`--out ${outDir} already holds games played with los=${[...otherLos].join(',')}; ${hint}`);
  }
  // Current rules version per requested scenario: the version hash is per scenario, not per ruleset name.
  const current = new Map<string, string>();
  for (const id of scenarios) {
    const sc = scenarioById(id);
    if (sc) current.set(id, rulesetFor(sc).versionHash);
  }
  for (const rec of existing) {
    const want = current.get(rec.scenarioId);
    if (want !== undefined && rec.rulesVersion !== want) {
      throw new UsageError(
        `--out ${outDir} already holds games of ${rec.scenarioId} played with rules version ${rec.rulesVersion} (current ${want}); ${hint}`,
      );
    }
  }
}

function progressPrinter(io: CliIo): (done: number, total: number) => void {
  const tty = io.stderr.isTTY === true;
  return (done, total) => {
    const step = Math.max(1, Math.floor(total / 100));
    if (!tty && done % step !== 0 && done !== total) return;
    const line = `played ${done}/${total} games`;
    io.stderr.write(tty ? `\r${line}${done === total ? '\n' : ''}` : `${line}\n`);
  };
}

async function cmdRun(argv: string[], io: CliIo): Promise<number> {
  const env = io.env ?? process.env;
  const v = parse(argv.slice(1), {
    bots: { type: 'string' },
    scenarios: { type: 'string' },
    games: { type: 'string' },
    los: { type: 'string' },
    out: { type: 'string' },
    workers: { type: 'string' },
    record: { type: 'string' },
    'seed-prefix': { type: 'string' },
    'max-steps': { type: 'string' },
    anchor: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    mlflow: { type: 'boolean' },
  });
  // First of all, so that nothing a bad invocation names (a bot spec that loads a model file) is touched before the refusal.
  try {
    assertPrefixOwnedBy(optional(v, 'seed-prefix') ?? DEFAULTS.seedPrefix, 'run'); // r4trn is this command's; r4sel and r4acc belong to the value validation (VEX-001)
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const bots = resolveBots(required(v, 'bots'));
  const scenarioSpec = required(v, 'scenarios');
  const scenarios = resolveScenarios(scenarioSpec);
  const outDir = resolve(required(v, 'out'));
  const games = positiveInt(v, 'games', DEFAULTS.games);
  const los = oneOf(v, 'los', LOS_MODES, DEFAULTS.los);
  const record = oneOf(v, 'record', RECORD_MODES, DEFAULTS.record);
  const workers = positiveInt(v, 'workers', DEFAULTS.workers);
  const maxSteps = positiveInt(v, 'max-steps', DEFAULTS.maxSteps);
  const seedPrefix = optional(v, 'seed-prefix') ?? DEFAULTS.seedPrefix;
  if (seedPrefix.length === 0) throw new UsageError('--seed-prefix must not be empty');
  const anchor = optional(v, 'anchor');
  const allowMixed = v['allow-mixed'] === true;
  const envUri = env['MLFLOW_TRACKING_URI'];
  const mlflowUri = v['mlflow'] === true || (envUri !== undefined && envUri !== '') ? envUri || DEFAULT_MLFLOW_URI : null;

  let tasks: GameTask[];
  try {
    tasks = expandTasks({ scenarios, bots, games, los, seedPrefix });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }

  // Everything is checked before the first write: a mismatching --out is left untouched.
  const before = existsSync(outDir) ? readDir(outDir) : { records: [], damaged: [] };
  const prev = readPrevManifest(outDir);
  if (!allowMixed) assertCompatibleOut(outDir, before.records, prev, los, scenarios);

  // Specs are resolved once here, for the fingerprints that key the games (and resuming); every worker resolves them
  // again for itself. A remote bot that cannot be reached is a runtime failure (exit 1), before anything is written.
  const remoteSpecs = bots.filter((b) => b.startsWith(REMOTE_PREFIX));
  const runtimes: Record<string, BotRuntime> = {};
  await Promise.all(remoteSpecs.map(async (spec) => void (runtimes[spec] = await resolveSpec(spec))));
  // Only now is it known which scenarios a remote bot plays.
  if (remoteSpecs.length > 0) tasks = expandTasks({ scenarios, bots, games, los, seedPrefix, runtimes });
  for (const spec of remoteSpecs) {
    const served = runtimes[spec]!.describe().params['los'];
    if (typeof served === 'string' && served !== los) io.stderr.write(`warning: ${spec} is served with los ${served}, but this run uses --los ${los}\n`);
  }
  const fingerprints: Record<string, string> = {};
  for (const spec of bots) fingerprints[spec] = botFingerprint(runtimes[spec] ?? (await resolveSpec(spec)));

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const diff = git.diff;
  const gitInfo = { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash };
  const engineInfo = { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash };
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: {
      bots,
      scenarios,
      scenarioSpec,
      games,
      los,
      record,
      seedPrefix,
      maxSteps,
      workers,
      out: outDir,
      anchor: anchor ?? null,
      allowMixed,
      fingerprints,
      mlflow: mlflowUri !== null,
      mlflowTrackingUri: mlflowUri === null ? null : safeUri(mlflowUri),
      tasks: tasks.length,
    },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: gitInfo,
    engineGit: engineInfo,
    diffFile: diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  mkdirSync(outDir, { recursive: true });
  archivePreviousManifest(outDir, prev, io);
  if (diff !== null) {
    mkdirSync(join(outDir, 'diffs'), { recursive: true });
    writeAtomic(join(outDir, manifest.diffFile!), diff);
  }
  writeRunJson(outDir, manifest);

  // The keys come from the one pass over the output that `before` was read in; the pool does not read the files again.
  const done = new Set(before.records.map((r) => r.key));
  const todo = pending(tasks, done, fingerprints);
  const skipped = tasks.length - todo.length;
  io.stderr.write(`run ${manifest.id}: ${todo.length} games to play (${skipped} already done) on ${workers} worker(s)\n`);
  let result: Awaited<ReturnType<typeof runTasks>> | undefined;
  let poolError: unknown;
  try {
    result = await runTasks(todo, {
      workers,
      outDir,
      run: toRunRef(manifest),
      record,
      maxSteps,
      fingerprints,
      done,
      onProgress: progressPrinter(io),
    });
  } catch (e) {
    poolError = e;
  }
  // Also when the pool fails: the manifest must say when the run ended. A failure to write it is reported, and never
  // hides the failure of the pool.
  manifest.endedAt = new Date().toISOString();
  let manifestError: unknown;
  try {
    writeRunJson(outDir, manifest);
  } catch (e) {
    manifestError = e;
    io.stderr.write(`error: cannot write run.json: ${(e as Error).message}\n`);
  }
  if (poolError !== undefined) throw poolError;
  if (manifestError !== undefined) throw manifestError;
  if (result === undefined) throw new Error('the run produced no result');

  let code = 0;
  io.stdout.write(`${result.written} written, ${skipped + result.skipped} skipped, ${result.failed.length} failed\n`);
  for (const f of result.failed) io.stderr.write(`failed ${f.key}: ${f.error}\n`);
  if (result.failed.length > 0) code = 1;

  const { records, damaged } = readDir(outDir);
  warnDamaged(io, damaged);
  let data: LeaderboardData | null = null;
  try {
    const opts: LeaderboardOptions = { attackerOf: engineAttackerOf };
    if (anchor !== undefined) opts.anchor = anchor;
    if (allowMixed) opts.allowMixed = true;
    data = writeLeaderboard(records, outDir, opts);
    io.stdout.write(`report: ${join(outDir, 'leaderboard.md')}\n`);
  } catch (e) {
    // A report of earlier data must not stay next to records it does not describe.
    for (const f of ['leaderboard.md', 'leaderboard.html']) rmSync(join(outDir, f), { force: true });
    io.stderr.write(`error: cannot build the leaderboard: ${(e as Error).message} (see "arena report --allow-mixed")\n`);
    code = 1;
  }

  if (mlflowUri !== null) {
    const home = env['HOME'];
    const uploaded = redactHome(manifest, home);
    const summary: RunSummary = data
      ? { gamesTotal: data.games, gamesCapped: data.capped, winRates: finiteWinRates(winRates(data)) }
      : { gamesTotal: records.length, gamesCapped: records.filter((r) => r.result === null || r.capped).length, winRates: {} };
    const artifacts: RunArtifact[] = [{ path: 'run.json', data: Buffer.from(`${JSON.stringify(uploaded, null, 2)}\n`) }];
    if (diff !== null && manifest.diffFile !== null) artifacts.push({ path: manifest.diffFile, data: Buffer.from(diff) });
    if (data) artifacts.push({ path: 'leaderboard.md', data: readFileSync(join(outDir, 'leaderboard.md')) });
    const runId = await logRunSafely(new MlflowClient(mlflowUri), uploaded, summary, artifacts, outDir);
    if (runId !== undefined) {
      manifest.mlflowRunId = runId;
      writeRunJson(outDir, manifest);
      io.stdout.write(`MLflow run ${runId}\n`);
    }
  }
  return code;
}

function positiveNumber(v: Values, name: string, fallback: number): number {
  const s = optional(v, name);
  if (s === undefined) return fallback;
  const n = Number(s);
  if (s.trim() === '' || !Number.isFinite(n) || n <= 0) throw new UsageError(`--${name} must be a positive number, got "${s}"`);
  return n;
}

function loadJsonFile(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch (e) {
    throw new UsageError(`cannot read the ${what} file ${path}: ${(e as Error).message}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new UsageError(`the ${what} file ${path} is not JSON: ${(e as Error).message}`);
  }
}

/** Loads and validates the search space and the evaluation config of a tuning command; a bad file is a usage error. */
function loadTuneInputs(spacePath: string, configPath: string): { space: ReturnType<typeof loadSpace>; config: ReturnType<typeof loadConfig> } {
  let space: ReturnType<typeof loadSpace>;
  let config: ReturnType<typeof loadConfig>;
  try {
    space = loadSpace(loadJsonFile(spacePath, 'search space'));
  } catch (e) {
    throw new UsageError(e instanceof UsageError ? e.message : `invalid search space ${spacePath}: ${(e as Error).message}`);
  }
  try {
    config = loadConfig(loadJsonFile(configPath, 'evaluation config'));
  } catch (e) {
    throw new UsageError(e instanceof UsageError ? e.message : `invalid evaluation config ${configPath}: ${(e as Error).message}`);
  }
  return { space, config };
}

async function cmdTune(argv: string[], io: CliIo): Promise<number> {
  const env = io.env ?? process.env;
  const v = parse(argv.slice(1), {
    space: { type: 'string' },
    config: { type: 'string' },
    out: { type: 'string' },
    generations: { type: 'string' },
    pop: { type: 'string' },
    sigma0: { type: 'string' },
    seed: { type: 'string' },
    workers: { type: 'string' },
    mlflow: { type: 'boolean' },
    resume: { type: 'boolean' },
  });
  const spacePath = required(v, 'space');
  const configPath = required(v, 'config');
  const outDir = resolve(required(v, 'out'));
  const generations = positiveInt(v, 'generations', 30);
  const popSize = positiveInt(v, 'pop', 16);
  if (popSize < 2) throw new UsageError('--pop must be at least 2 (the first population holds the default and the ALL_IN probe)');
  const sigma0 = positiveNumber(v, 'sigma0', 0.25);
  const seed = positiveInt(v, 'seed', 1);
  const workers = optional(v, 'workers') === undefined ? undefined : positiveInt(v, 'workers', 1);
  const resume = v['resume'] === true;
  let mlflowUri: string | null = null;
  if (v['mlflow'] === true) {
    const envUri = env['MLFLOW_TRACKING_URI'];
    mlflowUri = envUri !== undefined && envUri !== '' ? envUri : DEFAULT_MLFLOW_URI;
    try {
      assertLocalMlflowUri(mlflowUri);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
  }
  const { space, config } = loadTuneInputs(spacePath, configPath);
  if (workers !== undefined) config.workers = workers;

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { spaceFile: spacePath, configFile: configPath, mlflow: mlflowUri !== null, mlflowTrackingUri: mlflowUri === null ? null : safeUri(mlflowUri) },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const note = (m: string): void => void io.stderr.write(`${m}\n`);
  const result = await runTune(
    { space, config, generations, popSize, sigma0, seed, outDir, resume },
    {
      evaluate: (candidates, generation, ctx) => evaluateGeneration(candidates, generation, config, ctx.outDir, { run: ctx.run, record: 'actions', log: note }),
      manifest,
      diff: git.diff,
      mlflow: mlflowUri === null ? null : { client: new MlflowClient(mlflowUri), tags: tuneTags(redactHome(manifest, env['HOME'])) },
      log: note,
    },
  );
  if (result.alreadyFinished) io.stdout.write(`already finished: ${result.stopReason}\n`);
  const best = result.best;
  io.stdout.write(`${result.generationsDone} generations, stopped: ${result.stopReason}\n`);
  if (best !== null) io.stdout.write(`best objective ${best.objective.toFixed(4)} (generation ${best.generation}, ${best.paramsHash}): ${join(outDir, 'best.json')}\n`);
  return 0;
}

/** `16x30,12x20` as campaign sizes. */
function parseCampaigns(s: string): { popSize: number; generations: number }[] {
  return list(s, 'campaign').map((item) => {
    const m = /^(\d+)x(\d+)$/.exec(item);
    if (m === null || Number(m[1]) < 1 || Number(m[2]) < 1) throw new UsageError(`--campaign entries are <popSize>x<generations>, got "${item}"`);
    return { popSize: Number(m[1]), generations: Number(m[2]) };
  });
}

async function cmdTuneCalibrate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    space: { type: 'string' },
    config: { type: 'string' },
    out: { type: 'string' },
    repeats: { type: 'string' },
    'seed-tag': { type: 'string' },
    workers: { type: 'string' },
    games: { type: 'string' },
    scenarios: { type: 'string' },
    campaign: { type: 'string' },
    reaggregate: { type: 'string' },
  });
  const campaigns = parseCampaigns(optional(v, 'campaign') ?? '16x30');
  const again = optional(v, 'reaggregate');
  if (again !== undefined) {
    const dir = resolve(again);
    if (!existsSync(join(dir, 'calibration.json'))) throw new UsageError(`--reaggregate: ${join(dir, 'calibration.json')} does not exist`);
    const result = reaggregate(dir, campaigns);
    io.stdout.write(formatCalibration(result.aggregate, result.run));
    io.stdout.write(`rewrote the aggregate in ${join(dir, 'calibration.json')}\n`);
    return 0;
  }
  const spacePath = required(v, 'space');
  const configPath = required(v, 'config');
  const outDir = resolve(required(v, 'out'));
  const repeats = positiveInt(v, 'repeats', 5);
  const seedTag = optional(v, 'seed-tag') ?? 'cal';
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(seedTag)) throw new UsageError(`--seed-tag must be letters, digits and underscores, starting with a letter, got "${seedTag}"`);
  try {
    assertPrefixOwnedBy(seedTag, 'tune-calibrate'); // the seeds are <tag><k>-g...: the R4 prefixes belong to other commands (VEX-001)
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const workers = optional(v, 'workers') === undefined ? undefined : positiveInt(v, 'workers', 1);
  const gamesArg = optional(v, 'games');
  const games = gamesArg === undefined ? undefined : gamesArg.split(',').map((g) => {
    // not `list`: equal entries (--games 2,2) are fine
    if (!/^\d+$/.test(g) || Number(g) <= 0 || Number(g) % 2 !== 0) throw new UsageError(`--games entries must be positive even integers, got "${g}"`);
    return Number(g);
  });
  const scenariosArg = optional(v, 'scenarios');
  const scenarios = scenariosArg === undefined ? undefined : list(scenariosArg, 'scenarios');
  const { space, config } = loadTuneInputs(spacePath, configPath);
  // Bad invocations (exit 2) before anything is written.
  if (games !== undefined && games.length !== config.opponents.length) {
    throw new UsageError(`--games needs one value per opponent (${config.opponents.map((o) => o.spec).join(', ')}), got ${games.length}`);
  }
  const unknown = (scenarios ?? []).filter((id) => !config.train.includes(id));
  if (unknown.length > 0) throw new UsageError(`--scenarios ${unknown.join(', ')} not in the training list of the config (${config.train.join(', ')})`);
  if (workers !== undefined) config.workers = workers;

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { spaceFile: spacePath, configFile: configPath, repeats, seedTag, games: games ?? null, scenarios: scenarios ?? null, workers: config.workers },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const note = (m: string): void => void io.stderr.write(`${m}\n`);
  const run = toRunRef(manifest);
  const result = await runCalibration(
    { space, config, outDir, repeats, seedTag, campaigns, ...(games !== undefined ? { games } : {}), ...(scenarios !== undefined ? { scenarios } : {}) },
    { evaluate: realEvaluator(run, note), coreSeconds: coreSecondsOf, now: () => performance.now(), run, manifest, diff: git.diff, log: note },
  );
  manifest.endedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  io.stdout.write(formatCalibration(result.aggregate, run));
  io.stdout.write(`wrote ${join(outDir, 'calibration.json')}\n`);
  return 0;
}

/** The scenario ids of a `--canaries` list: known and rated. */
function parseCanaries(s: string): string[] {
  const ids = list(s, 'canaries');
  for (const id of ids) if (!RATED_SCENARIOS.includes(id)) throw new UsageError(`--canaries: "${id}" is not one of the 25 rated scenarios`);
  return ids;
}

async function cmdValidate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    candidates: { type: 'string' },
    top: { type: 'string' },
    space: { type: 'string' },
    out: { type: 'string' },
    workers: { type: 'string' },
    'seed-prefix': { type: 'string' },
    'campaign-run': { type: 'string' },
    canaries: { type: 'string' },
    'canary-from': { type: 'string' },
    'canary-mirrored': { type: 'boolean' },
    record: { type: 'string' },
    'max-steps': { type: 'string' },
    'timeout-ms': { type: 'string' },
    resamples: { type: 'string' },
    report: { type: 'string' },
    plan: { type: 'boolean' },
    'report-only': { type: 'boolean' },
    mode: { type: 'string' },
    'engine-pin': { type: 'string' },
    config: { type: 'string' },
    'plan-only': { type: 'boolean' },
    'exploratory-only': { type: 'boolean' },
    phase: { type: 'string' },
    'r3-config': { type: 'string' },
    'r4-config': { type: 'string' },
    force: { type: 'boolean' },
    chosen: { type: 'string' },
  });
  const mode = oneOf(v, 'mode', ['attacker', 'defender', 'fixes', 'search', 'value', 'imitation', 'ppo'], 'attacker');
  if (mode === 'ppo') return cmdValidatePpo(v, argv, io);
  if (v['chosen'] !== undefined) throw new UsageError('--chosen belongs to --mode ppo (the acceptance of a PPO checkpoint, PPO-007)');
  if (mode === 'imitation') return cmdValidateImitation(v, argv, io);
  if (v['r4-config'] !== undefined) throw new UsageError('--r4-config belongs to --mode imitation (the acceptance of the imitation student, IME-004)');
  if (mode === 'value') return cmdValidateValue(v, argv, io);
  for (const name of ['phase', 'r3-config', 'force']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} belongs to --mode value (the validation of the learned state value, VEX-001)`);
  }
  if (mode === 'search') return cmdValidateSearch(v, argv, io);
  for (const name of ['config', 'plan-only', 'exploratory-only']) {
    if (name === 'config' && mode === 'defender') continue; // the stronger-attacker config of the Stage B validation (DEF-005)
    if (v[name] !== undefined) throw new UsageError(`--${name} belongs to --mode search (the validation of the search bot, SEA-004), --mode value and --mode imitation`);
  }
  if (mode === 'fixes') return cmdValidateFixes(v, argv, io);
  if (optional(v, 'engine-pin') !== undefined) throw new UsageError('--engine-pin belongs to --mode fixes (the Stage A validation is pinned by the campaign run.json)');
  const outDir = resolve(required(v, 'out'));
  const defenderMode = mode === 'defender';
  const reportPath = resolve(optional(v, 'report') ?? join(outDir, defenderMode ? 'M1-r2b-stageB-validation.md' : 'M1-r2b-validation.md'));

  if (v['report-only'] === true) {
    const file = join(outDir, 'validation.json');
    if (!existsSync(file)) throw new UsageError(`--report-only: ${file} does not exist`);
    const data = JSON.parse(readFileSync(file, 'utf8')) as ValidationFile | DefenderValidationFile;
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, renderValidationReport(data));
    io.stdout.write(`wrote ${reportPath}\n`);
    return 0;
  }

  const candidatesPath = resolve(required(v, 'candidates'));
  const spacePath = required(v, 'space');
  const top = positiveInt(v, 'top', 3);
  const workers = positiveInt(v, 'workers', 6);
  const prefix = optional(v, 'seed-prefix') ?? (defenderMode ? 'valb' : 'val');
  const record = oneOf(v, 'record', RECORD_MODES, DEFAULTS.record);
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 120000);
  const resamples = positiveInt(v, 'resamples', DEFAULT_VALIDATE_RESAMPLES);
  const planOnly = v['plan'] === true;
  if (!defenderMode && optional(v, 'config') !== undefined) throw new UsageError('--config belongs to --mode defender (the stronger attacker of W2 is its second opponent)');
  if (defenderMode && optional(v, 'canary-from') !== undefined) throw new UsageError('--canary-from belongs to the Stage A validation: the defender canaries are pre-registered in experiments/tune/stageB.canaries.json');
  const note = (m: string): void => void io.stderr.write(`${m}\n`);

  let space: ReturnType<typeof loadSpace>;
  try {
    space = loadSpace(loadJsonFile(spacePath, 'search space'));
  } catch (e) {
    throw new UsageError(e instanceof UsageError ? e.message : `invalid search space ${spacePath}: ${(e as Error).message}`);
  }
  let loaded: ReturnType<typeof loadCandidates>;
  try {
    loaded = loadCandidates(candidatesPath, top);
    for (const c of loaded.candidates) checkAgainstSpace(c, space);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }

  // Defender mode: the stronger attacker of W2 is the second opponent of the Stage B config.
  const configPath = optional(v, 'config') ?? join(REPO_ROOT, 'experiments/tune/stageB.config.json');
  let strongAttacker: string | undefined;
  if (defenderMode) {
    try {
      strongAttacker = strongAttackerOf(loadConfig(loadJsonFile(configPath, 'evaluation config')));
    } catch (e) {
      throw new UsageError(e instanceof UsageError ? e.message : `invalid evaluation config ${configPath}: ${(e as Error).message}`);
    }
  }

  // The canary scenarios: the 16 of the survey (pre-registered; defender mode: the pre-registered defender list), or the list given. A list derived from data is advisory only.
  const given = optional(v, 'canaries');
  const from = optional(v, 'canary-from');
  let canaries: string[];
  let canarySource: string;
  if (given !== undefined) {
    canaries = parseCanaries(given);
    canarySource = '--canaries';
  } else if (defenderMode) {
    const file = join(REPO_ROOT, 'experiments/tune/stageB.canaries.json');
    try {
      canaries = loadDefenderCanaries(loadJsonFile(file, 'defender canaries'));
    } catch (e) {
      throw new UsageError(e instanceof UsageError ? e.message : `invalid defender canaries ${file}: ${(e as Error).message}`);
    }
    canarySource = 'pre-registered defender canary list experiments/tune/stageB.canaries.json (rated scenarios in which the default H2 defender won every game against the default H2 attacker in the 6x6 matrix records runs/vspass-h2-21)';
  } else {
    canaries = [...SURVEY_CANARIES];
    canarySource = 'pre-registered survey list (open-asl/experiments/M1-r2b-survey.md, section 4: the default wins 10 of 10 games vs pass)';
  }
  let canaryAdvisory: { source: string; derived: string[]; onlyDerived: string[]; onlyUsed: string[] } | undefined;
  if (from !== undefined) {
    const dir = resolve(from);
    try {
      const derived = deriveCanaries(readCanaryGames(dir, vectorHash({})), { includeMirrored: v['canary-mirrored'] === true });
      canaryAdvisory = { source: dir, ...compareCanaries(canaries, derived) };
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    note(`advisory only (never gates acceptance): ${canaryAdvisory.derived.length} canaries derived from ${dir} (${v['canary-mirrored'] === true ? 'plain and mirrored' : 'plain'} games of the default against pass): ${canaryAdvisory.derived.join(', ') || 'none'}`);
    note(`  only in the derived list: ${canaryAdvisory.onlyDerived.join(', ') || 'none'}; only in the list in use: ${canaryAdvisory.onlyUsed.join(', ') || 'none'}`);
  }

  let plan: ReturnType<typeof buildPlan>;
  try {
    plan = buildPlan({ prefix, candidates: loaded.candidates, canaries, ...(defenderMode ? { mode: 'defender' as const, strongAttacker: strongAttacker! } : {}) });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  note(`candidates: ${loaded.candidates.map((c) => `${c.rank}:${c.hash.slice(0, 12)}`).join(', ')} (from ${loaded.file})`);
  if (planOnly) {
    io.stdout.write(formatPlan(plan, workers));
    return 0;
  }

  const campaignRunPath = resolve(optional(v, 'campaign-run') ?? loaded.runJson);
  let campaignRun: { engineCommit?: unknown; engineGit?: { commit?: unknown } };
  try {
    campaignRun = JSON.parse(readFileSync(campaignRunPath, 'utf8')) as typeof campaignRun;
  } catch (e) {
    throw new UsageError(`cannot read the campaign run.json ${campaignRunPath} (needed for the engine pin): ${(e as Error).message}`);
  }
  const pinned = typeof campaignRun.engineCommit === 'string' ? campaignRun.engineCommit : typeof campaignRun.engineGit?.commit === 'string' ? campaignRun.engineGit.commit : null;

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { candidates: candidatesPath, top, spaceFile: spacePath, seedPrefix: prefix, canaries, canarySource, record, maxSteps, taskTimeoutMs, resamples, workers, ...(defenderMode ? { mode, config: configPath, strongAttacker } : {}) },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const common = { outDir, prefix, candidates: loaded.candidates, canaries, canarySource, ...(canaryAdvisory !== undefined ? { canaryAdvisory } : {}), campaign: { file: loaded.file, runJson: campaignRunPath, engineCommit: pinned, top }, space, workers, maxSteps, taskTimeoutMs, record, resamples, reportPath };
  const deps = { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, log: note };
  let result: ValidationFile | DefenderValidationFile;
  if (defenderMode) {
    const d = await runValidation({ ...common, mode: 'defender', strongAttacker: strongAttacker! }, deps);
    for (const c of d.candidates) {
      io.stdout.write(`candidate ${c.rank} ${c.hash.slice(0, 12)}: ${c.verdict} (W1 ${c.verdicts.w1.verdict}, W2 ${c.verdicts.w2.verdict}, W3 ${c.verdicts.w3.verdict}, W4 ${c.verdicts.w4.verdict}, W5 ${c.verdicts.w5.verdict}, W6 ${c.verdicts.w6.verdict})\n`);
    }
    result = d;
  } else {
    const a = await runValidation(common, deps);
    for (const c of a.candidates) {
      io.stdout.write(`candidate ${c.rank} ${c.hash.slice(0, 12)}: ${c.verdict} (V1 ${c.verdicts.v1.verdict}, V2 ${c.verdicts.v2.verdict}, V3 ${c.verdicts.v3.verdict}, V4 ${c.verdicts.v4.verdict}, V5 ${c.verdicts.v5.verdict}, V6 ${c.verdicts.v6.verdict})\n`);
    }
    result = a;
  }
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, 'validation.json')} and ${reportPath}\n`);
  return 0;
}

/**
 * `arena validate --mode fixes` (FIX-008): the pre-registered validation of the Heuristic 2 play fixes. `v` holds the parsed
 * options of `arena validate`; the options of the campaign-based validation do not apply.
 */
async function cmdValidateFixes(v: Values, argv: string[], io: CliIo): Promise<number> {
  for (const name of ['candidates', 'space', 'canaries', 'canary-from', 'canary-mirrored', 'campaign-run', 'top']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} belongs to the campaign-based validation: --mode fixes validates the six flags of FIX-008, not a campaign's vectors`);
  }
  const outDir = resolve(required(v, 'out'));
  const reportPath = resolve(optional(v, 'report') ?? join(outDir, 'M1-h2-fixes-validation.md'));

  if (v['report-only'] === true) {
    const file = join(outDir, 'validation.json');
    if (!existsSync(file)) throw new UsageError(`--report-only: ${file} does not exist`);
    const data = JSON.parse(readFileSync(file, 'utf8')) as Partial<FixesValidationFile>;
    if (data.mode !== 'fixes') throw new UsageError(`--report-only: ${file} is not the result of a --mode fixes validation`);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, renderFixesReport(data as FixesValidationFile));
    io.stdout.write(`wrote ${reportPath}\n`);
    return 0;
  }

  const workers = positiveInt(v, 'workers', 6);
  const prefix = optional(v, 'seed-prefix') ?? FIXES_SEED_PREFIX;
  const record = oneOf(v, 'record', RECORD_MODES, DEFAULTS.record);
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 120000);
  const resamples = positiveInt(v, 'resamples', DEFAULT_VALIDATE_RESAMPLES);
  const enginePin = optional(v, 'engine-pin');
  const note = (m: string): void => void io.stderr.write(`${m}\n`);

  let plan: ReturnType<typeof buildFixesPlan>;
  let flagsPlan: ReturnType<typeof buildFixesPlan>;
  try {
    assertFixesSeedPrefix(prefix);
    plan = buildFixesPlan({ prefix, stage: 'full' });
    flagsPlan = buildFixesPlan({ prefix, stage: 'flags' });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const planText = formatFixesPlan(plan, workers, flagsPlan);
  if (v['plan'] === true) {
    io.stdout.write(planText);
    return 0;
  }
  io.stderr.write(planText);

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'fixes', seedPrefix: prefix, record, maxSteps, taskTimeoutMs, resamples, workers, enginePin: enginePin ?? null },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const result = await runFixesValidation(
    { outDir, prefix, workers, maxSteps, taskTimeoutMs, record, resamples, ...(enginePin !== undefined ? { enginePin } : {}), reportPath },
    { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, log: note },
  );
  for (const c of result.candidates) {
    io.stdout.write(`candidate ${c.label}: ${c.message} (F1 ${c.verdicts.f1.verdict}, F2 ${c.verdicts.f2.verdict}, F3 ${c.verdicts.f3.verdict}, F4 ${c.verdicts.f4.verdict}, F5 ${c.verdicts.f5.verdict})\n`);
  }
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, 'validation.json')} and ${reportPath}\n`);
  return 0;
}

/** Where the report of the search validation goes by default: the controller's experiments directory (the `open-asl` repository next to this one). */
const SEARCH_REPORT_DEFAULT = '/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r3-validation.md';
/** The committed experiment config the calibration writes and the validation reads. */
const SEARCH_CONFIG_DEFAULT = join(REPO_ROOT, 'experiments', 'r3-search.json');

/**
 * `arena validate --mode search` (SEA-004): the acceptance validation of the search bot at the primary budget of the
 * calibration. `v` holds the parsed options of `arena validate`; the options of the other validations do not apply. Every
 * refusal (config, seed prefix, watchdog, engine pin) is a usage error raised before the run is handed over, so no pool starts.
 */
async function cmdValidateSearch(v: Values, argv: string[], io: CliIo): Promise<number> {
  for (const name of ['candidates', 'space', 'canaries', 'canary-from', 'canary-mirrored', 'campaign-run', 'top', 'engine-pin']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} does not apply to --mode search: the engine pin is the one of the calibration's config (experiments/r3-search.json), and there are no campaign vectors`);
  }
  if (v['plan'] !== undefined) throw new UsageError('--plan belongs to --mode fixes: use --plan-only with --mode search');
  const outDir = resolve(required(v, 'out'));
  const exploratoryOnly = v['exploratory-only'] === true;
  const reportPath = resolve(optional(v, 'report') ?? (exploratoryOnly ? join(outDir, 'exploratory-curve.md') : SEARCH_REPORT_DEFAULT));

  if (v['report-only'] === true) {
    const file = join(outDir, exploratoryOnly ? 'validation-exploratory.json' : 'validation.json');
    if (!existsSync(file)) throw new UsageError(`--report-only: ${file} does not exist`);
    const data = JSON.parse(readFileSync(file, 'utf8')) as Partial<SearchValidationFile>;
    if (data.mode !== 'search') throw new UsageError(`--report-only: ${file} is not the result of a --mode search validation`);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, renderSearchReport(data as SearchValidationFile));
    io.stdout.write(`wrote ${reportPath}\n`);
    return 0;
  }

  const workers = positiveInt(v, 'workers', 5);
  const prefix = optional(v, 'seed-prefix') ?? SEARCH_SEED_PREFIX;
  const record = oneOf(v, 'record', RECORD_MODES, 'actions');
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  const resamples = positiveInt(v, 'resamples', DEFAULT_VALIDATE_RESAMPLES);
  const configPath = resolve(optional(v, 'config') ?? SEARCH_CONFIG_DEFAULT);
  const note = (m: string): void => void io.stderr.write(`${m}\n`);
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the calibration would censor a slow game (a limit of 300000 or less is refused)`);

  let config: ReturnType<typeof loadSearchConfig>;
  let plan: ReturnType<typeof buildSearchPlan>;
  try {
    config = loadSearchConfig(configPath);
    plan = buildSearchPlan({ prefix, primaryBudget: config.primaryBudget, grid: config.grid, hasT1: findBot('heuristic2-t1') !== undefined });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const planText = formatSearchPlan(plan, workers, config.p90CoreSecondsPerGame);
  if (v['plan-only'] === true) {
    io.stdout.write(planText);
    return 0;
  }
  io.stderr.write(planText);

  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  try {
    checkSearchEngine({ commit: engineGit.commit, dirty: engineGit.dirty }, config.enginePin);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'search', seedPrefix: prefix, record, maxSteps, taskTimeoutMs, resamples, workers, primaryBudget: config.primaryBudget, config: configPath },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const run = io.hooks?.runSearchValidation ?? runSearchValidation;
  const result = await run(
    { outDir, prefix, workers, maxSteps, taskTimeoutMs, record, resamples, config, reportPath, exploratoryOnly },
    { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, log: note },
  );
  if (result.candidate !== null) {
    const s = result.candidate.verdicts;
    io.stdout.write(`mcts2 at ${result.candidate.budget} simulations: ${result.candidate.message} (SV1 ${s.sv1.verdict}, SV2 ${s.sv2.verdict}, SV3 ${s.sv3.verdict}, SV4 ${s.sv4.verdict}, SV5 ${s.sv5.verdict})\n`);
  }
  for (const a of result.arms) io.stdout.write(`${a.arm} ${a.bot}: ${a.games} games, win rate ${a.winRate.toFixed(4)}, core-seconds median ${a.median.toFixed(1)}, p90 ${a.p90.toFixed(1)}\n`);
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, exploratoryOnly ? 'validation-exploratory.json' : 'validation.json')} and ${reportPath}\n`);
  // "insufficient data" is an open result, not a verdict: exit 1 so that a script reruns the same --out; every verdict is exit 0
  return result.decision?.outcome === 'insufficient data' ? 1 : 0;
}

/** Where the reports of the value validation go by default: the controller's experiments directory (the `open-asl` repository next to this one). */
const VALUE_REPORT_DEFAULTS = {
  select: '/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-selection.md',
  accept: '/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r4-validation.md',
} as const;
/** The play settings of the value validation (VEX-001): not options. */
const VALUE_MAX_STEPS = 3000;
const VALUE_RECORD: RecordMode = 'actions';
const VALUE_RESAMPLES = 2000;

/**
 * `arena validate --mode value` (VEX-001, VEX-004, VEX-005, VEX-006): the select phase (the configuration choice on `r4sel`
 * seeds) and the accept phase (the acceptance on `r4acc` seeds) of the learned state value. `v` holds the parsed options of
 * `arena validate`; the options of the other validations do not apply. Every refusal (phase, configs, model hash, engine pin,
 * seed prefix, watchdog, `chosen`, the output directory of the other phase) is a usage error raised before the run is handed
 * over, so no pool starts and nothing is written.
 */
async function cmdValidateValue(v: Values, argv: string[], io: CliIo): Promise<number> {
  for (const name of ['candidates', 'space', 'canaries', 'canary-from', 'canary-mirrored', 'campaign-run', 'top', 'engine-pin', 'plan', 'record', 'max-steps', 'resamples', 'exploratory-only', 'report-only']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} does not apply to --mode value: the engine pin is the recorded one of experiments/r4-value.json (equal to R3's), the games are played with --max-steps ${VALUE_MAX_STEPS} and the ${VALUE_RECORD} records, and there are no campaign vectors`);
  }
  if (v['phase'] === undefined) throw new UsageError('--phase is required: select or accept');
  const phase = oneOf(v, 'phase', ['select', 'accept'], 'select');
  const outDir = resolve(required(v, 'out'));
  const workers = positiveInt(v, 'workers', 5);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the calibration would censor a slow game (a limit of 300000 or less is refused)`);
  const prefix = optional(v, 'seed-prefix') ?? VALUE_PHASE_PREFIX[phase];
  const reportPath = resolve(optional(v, 'report') ?? VALUE_REPORT_DEFAULTS[phase]);
  const planOnly = v['plan-only'] === true;
  const force = v['force'] === true;
  const configPath = resolve(optional(v, 'config') ?? VALUE_DEFAULT_CONFIG);
  const r3Path = resolve(optional(v, 'r3-config') ?? SEARCH_CONFIG_DEFAULT);
  const note = (m: string): void => void io.stderr.write(`${m}\n`);

  let r3: ReturnType<typeof loadSearchConfig>;
  let config: ReturnType<typeof loadValueConfig>;
  let plan: ReturnType<typeof buildValuePlan>;
  try {
    r3 = loadSearchConfig(r3Path);
    config = loadValueConfig(configPath, { r3, phase });
    plan = buildValuePlan({ phase, prefix, primaryBudget: r3.primaryBudget, modelPath: config.modelFile, ...(phase === 'accept' ? { chosen: config.chosen! } : {}) });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const planText = formatValuePlan(plan, workers, r3.p90CoreSecondsPerGame);
  if (planOnly) {
    io.stdout.write(planText);
    return 0;
  }
  if (phase === 'select' && config.chosenPresent && !force) {
    throw new UsageError(`${configPath} already has a chosen configuration (the select phase froze it before the acceptance): pass --force to choose again`);
  }
  io.stderr.write(planText);

  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  try {
    checkValueEngine({ commit: engineGit.commit, dirty: engineGit.dirty }, config.enginePin);
    checkValueOutDir(outDir, { phase, engineCommit: engineGit.commit, maxSteps: VALUE_MAX_STEPS, record: VALUE_RECORD });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'value', phase, seedPrefix: prefix, record: VALUE_RECORD, maxSteps: VALUE_MAX_STEPS, taskTimeoutMs, workers, primaryBudget: r3.primaryBudget, config: configPath, r3Config: r3Path },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const run = io.hooks?.runValueValidation ?? runValueValidation;
  let result: Awaited<ReturnType<typeof runValueValidation>>;
  try {
    result = await run(
      { phase, outDir, prefix, workers, maxSteps: VALUE_MAX_STEPS, taskTimeoutMs, record: VALUE_RECORD, resamples: VALUE_RESAMPLES, r3, config, reportPath, force },
      { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, log: note },
    );
  } catch (e) {
    // a refusal of the run (before any game: e.g. a candidate whose spec resolves like A0) is a usage error like the others
    if (e instanceof ValueRefusal) throw new UsageError(e.message);
    throw e;
  }
  for (const a of result.arms) io.stdout.write(`${a.group} ${a.arm}: ${a.games} games, win rate ${a.winRate.toFixed(4)}, core-seconds median ${a.median.toFixed(1)}, p90 ${a.p90.toFixed(1)}\n`);
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, 'validation.json')} and ${reportPath}\n`);
  if (result.chosen !== undefined) io.stdout.write(`wrote chosen into ${configPath}\n`);
  // a choice and an acceptance are exit 0; no configuration, no accepted improvement and insufficient data are exit 1 (the change stops, or a script reruns the same --out)
  return result.outcome === 'chosen' || result.outcome === 'accepted' ? 0 : 1;
}

/** Where the report of the imitation acceptance goes by default: the controller's experiments directory (the `open-asl` repository next to this one). */
const IMITATION_REPORT_DEFAULT = '/Users/adam.wawrzynski/Prywatne/open-asl-ai-engine/open-asl/experiments/M1-r5-validation.md';
/** The play settings of the imitation acceptance (IME-004): not options. */
const IMITATION_MAX_STEPS = 3000;
const IMITATION_RECORD: RecordMode = 'actions';
const IMITATION_RESAMPLES = 2000;
const R4_CONFIG_DEFAULT = join(REPO_ROOT, 'experiments', 'r4-value.json');

/**
 * `arena validate --mode imitation` (IME-004, IME-005, IME-006): the acceptance run of the imitation student on `r5acc` seeds (`r5bacc` when the config names it, IMF-005). `v` holds the parsed
 * options of `arena validate`; the options of the other validations do not apply. Every refusal (seed prefix, configs, model and dataset hashes,
 * gate record, engine pin, watchdog, the output directory of another run) is a usage error raised before the run is handed over, so no pool starts
 * and nothing is written.
 */
async function cmdValidateImitation(v: Values, argv: string[], io: CliIo): Promise<number> {
  for (const name of ['candidates', 'space', 'canaries', 'canary-from', 'canary-mirrored', 'campaign-run', 'top', 'engine-pin', 'plan', 'record', 'max-steps', 'resamples', 'exploratory-only', 'report-only', 'phase', 'force']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} does not apply to --mode imitation: the engine pin is the recorded one of experiments/r5-imitation.json (equal to R3's), the games are played with --max-steps ${IMITATION_MAX_STEPS} and the ${IMITATION_RECORD} records, and there are no phases or campaign vectors`);
  }
  const outDir = resolve(required(v, 'out'));
  const workers = positiveInt(v, 'workers', 5);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the calibration would censor a slow game (a limit of 300000 or less is refused)`);
  const explicitPrefix = optional(v, 'seed-prefix');
  const reportPath = resolve(optional(v, 'report') ?? IMITATION_REPORT_DEFAULT);
  const planOnly = v['plan-only'] === true;
  const configPath = resolve(optional(v, 'config') ?? IMITATION_CONFIG_DEFAULT);
  const r3Path = resolve(optional(v, 'r3-config') ?? SEARCH_CONFIG_DEFAULT);
  const r4Path = resolve(optional(v, 'r4-config') ?? R4_CONFIG_DEFAULT);
  const note = (m: string): void => void io.stderr.write(`${m}\n`);

  let r3: ReturnType<typeof loadSearchConfig>;
  let config: ReturnType<typeof loadImitationAcceptConfig>;
  let plan: ReturnType<typeof buildImitationAcceptPlan>;
  let prefix = explicitPrefix ?? IMITATION_ACCEPT_PREFIX;
  try {
    r3 = loadSearchConfig(r3Path);
    config = loadImitationAcceptConfig(configPath, { r3, r4Path });
    // the acceptance prefix is a configuration value (IMF-005): r5acc by default (the R5 configuration), r5bacc when the configuration names it; the guard takes that family only
    prefix = explicitPrefix ?? config.acceptSeedPrefix;
    assertImitationPrefix(prefix, 'validate-imitation', config.acceptSeedPrefix);
    plan = buildImitationAcceptPlan({ prefix, acceptPrefix: config.acceptSeedPrefix, studentSpec: studentSpecOf(config.student.modelFile), teacher: config.teacher });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const planText = formatImitationAcceptPlan(plan, workers, r3.p90CoreSecondsPerGame);
  if (planOnly) {
    io.stdout.write(planText);
    return 0;
  }
  io.stderr.write(planText);

  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  try {
    checkImitationEngine({ commit: engineGit.commit, dirty: engineGit.dirty }, config.enginePin);
    checkImitationAcceptOutDir(outDir, { engineCommit: engineGit.commit, maxSteps: IMITATION_MAX_STEPS, record: IMITATION_RECORD, studentSpec: plan.arms[0]!.spec, teacherSpec: config.teacher.spec });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'imitation', seedPrefix: prefix, record: IMITATION_RECORD, maxSteps: IMITATION_MAX_STEPS, taskTimeoutMs, workers, primaryBudget: r3.primaryBudget, config: configPath, r3Config: r3Path, r4Config: config.r4?.file ?? null },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const run = io.hooks?.runImitationValidation ?? runImitationValidation;
  let result: Awaited<ReturnType<typeof runImitationValidation>>;
  try {
    result = await run(
      { outDir, prefix, workers, maxSteps: IMITATION_MAX_STEPS, taskTimeoutMs, record: IMITATION_RECORD, resamples: IMITATION_RESAMPLES, r3, config, reportPath },
      { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, ...(io.hooks?.runTasks !== undefined ? { runTasks: io.hooks.runTasks } : {}), ...(io.hooks?.loadavg !== undefined ? { loadavg: io.hooks.loadavg } : {}), log: note },
    );
  } catch (e) {
    // a refusal of the run (before any game: e.g. a student whose spec resolves like the default) is a usage error like the others
    if (e instanceof ImitationValidationRefusal) throw new UsageError(e.message);
    throw e;
  }
  for (const a of result.arms) io.stdout.write(`${a.group} ${a.arm}: ${a.games} games, win rate ${a.winRate.toFixed(4)}, core-seconds median ${a.median.toFixed(1)}, p90 ${a.p90.toFixed(1)}\n`);
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, 'validation.json')} and ${reportPath}\n`);
  // accepted is exit 0; "no accepted improvement" and "insufficient data (rerun the same --out)" are exit 1 (the experiment stops, or a script reruns the same --out)
  return result.outcome === 'accepted' ? 0 : 1;
}

/**
 * `arena validate --mode ppo` (PPO-007): the acceptance of the checkpoint named by `chosen.json`, once per cell, on the `r6acc` seeds of the run's frozen configuration. Every refusal (the choice, the
 * run directory, the hashes, the engine, the seed prefix, a decided and complete verdict) is a usage error raised before any game is played or anything is written.
 */
async function cmdValidatePpo(v: Values, argv: string[], io: CliIo): Promise<number> {
  for (const name of ['candidates', 'space', 'canaries', 'canary-from', 'canary-mirrored', 'campaign-run', 'top', 'engine-pin', 'plan', 'record', 'max-steps', 'timeout-ms', 'resamples', 'report', 'exploratory-only', 'report-only', 'phase', 'force', 'config', 'r3-config', 'r4-config', 'seed-prefix']) {
    if (v[name] !== undefined) throw new UsageError(`--${name} does not apply to --mode ppo: the cell, the seeds (seedPrefixes.accept), acceptGames and the engine pin come from the frozen configuration of the chosen run, the thresholds are pre-registered`);
  }
  const chosenPath = resolve(required(v, 'chosen'));
  const outDir = resolve(required(v, 'out'));
  const workers = v['workers'] === undefined ? undefined : positiveInt(v, 'workers', 1);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  const engine = { commit: engineGit.commit, dirty: engineGit.dirty };
  const options = { chosenPath, outDir, ...(workers !== undefined ? { workers } : {}) };
  let prepared: ReturnType<typeof preparePpoValidation>;
  try {
    prepared = preparePpoValidation(options, { engine });
  } catch (e) {
    if (e instanceof PpoValidationRefusal) throw new UsageError(e.message);
    throw e;
  }
  if (v['plan-only'] === true) {
    io.stdout.write(prepared.planText);
    return 0;
  }
  io.stderr.write(prepared.planText);
  const git = collectGit(REPO_ROOT);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'ppo', chosen: chosenPath },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const run = io.hooks?.runPpoValidation ?? runPpoValidation;
  let result: Awaited<ReturnType<typeof runPpoValidation>>;
  try {
    result = await run(options, { manifest, diff: git.diff, engine, ...(io.hooks?.runTasks !== undefined ? { runTasks: io.hooks.runTasks } : {}), ...(io.hooks?.loadavg !== undefined ? { loadavg: io.hooks.loadavg } : {}), log: (m) => void io.stderr.write(`${m}\n`) });
  } catch (e) {
    if (e instanceof PpoValidationRefusal) throw new UsageError(e.message);
    throw e;
  }
  for (const x of result.cells) io.stdout.write(`${x.id} ${x.learner} vs ${x.opponent}: ${x.games} games, ${x.wins} wins, win rate ${x.winRate.toFixed(4)} [${x.ciLo.toFixed(4)}, ${x.ciHi.toFixed(4)}]\n`);
  const d = result.decision;
  io.stdout.write(`PA1 ${d.pa1.status}: ${d.pa1.reason}\nPA2 ${d.pa2.status}: ${d.pa2.reason}\nPA3 ${d.pa3.status}: ${d.pa3.reason}\n`);
  io.stdout.write(`${result.summary}\nwrote ${join(outDir, 'validation.json')} and ${join(outDir, 'validation.md')}\n`);
  if (!d.completeness.complete) io.stdout.write(`the verdict is open: ${d.completeness.reason}; rerun the same --out (same seeds)${d.pa1.status === 'insufficient' ? '' : '; PA1 is decided and will not change'}\n`);
  // PA1 pass with every game recorded is exit 0; a fail (a result: nothing is delivered) and an open verdict (rerun the same --out) are exit 1
  return result.outcome === 'pass' && d.completeness.complete ? 0 : 1;
}

async function cmdReport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    out: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    anchor: { type: 'string' },
    'r1-bot': { type: 'string' },
  });
  const inDir = resolve(required(v, 'in'));
  const outDir = resolve(optional(v, 'out') ?? inDir);
  const opts: LeaderboardOptions = { attackerOf: engineAttackerOf };
  if (v['allow-mixed'] === true) opts.allowMixed = true;
  const anchor = optional(v, 'anchor');
  if (anchor !== undefined) opts.anchor = anchor;
  const r1Bot = optional(v, 'r1-bot');
  if (r1Bot !== undefined) opts.r1Bot = r1Bot;

  const { records, damaged } = readDir(inDir);
  warnDamaged(io, damaged);
  let data: LeaderboardData;
  try {
    data = writeLeaderboard(records, outDir, opts);
  } catch (e) {
    // A report of earlier data must not stay next to records it does not describe.
    for (const f of ['leaderboard.md', 'leaderboard.html']) rmSync(join(outDir, f), { force: true });
    throw e;
  }
  io.stdout.write(`${data.games} games, ${data.capped} undecided; wrote ${join(outDir, 'leaderboard.md')} and leaderboard.html\n`);
  return 0;
}

/** The records of the run directories as the matrix report reads them (summary, seed and mirror), each directory read once. */
function readMatrixDirs(dirs: string[], io: CliIo, cache: Map<string, MatrixRecord[]>): MatrixRecord[] {
  const out: MatrixRecord[] = [];
  for (const d of dirs) {
    const path = resolve(d);
    let records = cache.get(path);
    if (!records) {
      requireDir(path);
      const mine: MatrixRecord[] = [];
      const intern = new SummaryIntern();
      for (const name of gameFiles(path)) {
        const r = forEachRecord(join(path, name), (rec) => void mine.push({ ...intern.summarize(rec), seed: rec.seed, mirror: rec.mirror }));
        if (r.truncated) warnDamaged(io, [{ file: name, members: r.damagedMembers }]);
      }
      cache.set(path, (records = mine));
    }
    out.push(...records);
  }
  return out;
}

async function cmdMatrixReport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    out: { type: 'string' },
    carried: { type: 'string' },
    baseline: { type: 'string' },
    label: { type: 'string' },
    scenarios: { type: 'string' },
    'games-per-scenario': { type: 'string' },
    attackers: { type: 'string' },
    'pass-bot': { type: 'string' },
    title: { type: 'string' },
  });
  const csv = (name: string): string[] | undefined => {
    const s = optional(v, name);
    if (s === undefined) return undefined;
    const items = s.split(',').map((d) => d.trim());
    if (items.some((d) => d === '')) throw new UsageError(`--${name} has an empty entry: "${s}"`);
    return items;
  };
  const inDirs = csv('in');
  if (inDirs === undefined) throw new UsageError('--in is required');
  const outFile = resolve(required(v, 'out'));
  const carriedDirs = csv('carried');
  const baselineDirs = csv('baseline');
  let labels: LabelSpec[] = [];
  try {
    const spec = optional(v, 'label');
    if (spec !== undefined) labels = parseLabels(spec);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const scenarios = optional(v, 'scenarios') === undefined ? [...RATED_SCENARIOS] : list(optional(v, 'scenarios') as string, 'scenarios');
  for (const id of scenarios) if (!scenarioById(id)) throw new UsageError(`unknown scenario "${id}"`);
  const perScenario = positiveInt(v, 'games-per-scenario', 10);
  const attackers = csv('attackers');

  const cache = new Map<string, MatrixRecord[]>();
  const fresh = readMatrixDirs(inDirs, io, cache);
  const carried = carriedDirs ? readMatrixDirs(carriedDirs, io, cache) : [];
  const baseline = baselineDirs ? readMatrixDirs(baselineDirs, io, cache) : [];
  const data = buildMatrix(
    { fresh, carried, baseline },
    {
      scenarios,
      attackerOf: engineAttackerOf,
      labels,
      gamesPerScenario: perScenario,
      passBotId: optional(v, 'pass-bot') ?? 'pass',
      ...(attackers === undefined ? {} : { perScenarioAttackers: attackers }),
      ...(optional(v, 'title') === undefined ? {} : { title: optional(v, 'title') as string }),
      inputs: { fresh: inDirs, ...(carriedDirs ? { carried: carriedDirs } : {}), ...(baselineDirs ? { baseline: baselineDirs } : {}) },
    },
  );
  mkdirSync(dirname(outFile), { recursive: true });
  writeAtomic(outFile, renderMatrixMarkdown(data));
  for (const w of data.warnings) io.stderr.write(`warning: ${w}\n`);
  io.stdout.write(`${data.counts.fresh + data.counts.carried} games (${data.counts.carried} carried over), ${data.bots.length} bots; wrote ${outFile}\n`);
  return 0;
}

async function cmdVerify(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { in: { type: 'string' }, sample: { type: 'string' } });
  const inDir = resolve(required(v, 'in'));
  const sampleArg = optional(v, 'sample');
  const sample = sampleArg === undefined ? undefined : positiveInt(v, 'sample', 0);
  requireDir(inDir);

  const files = gameFiles(inDir);
  const damaged: { file: string; members: number }[] = [];
  let checked = 0;
  let failed = 0;
  let seen = 0;
  const check = (rec: GameRecord): void => {
    checked++;
    const r = verifyRecord(rec);
    if (r.ok) return;
    failed++;
    io.stderr.write(`FAIL ${rec.key} (${rec.scenarioId}, seed ${rec.seed}${rec.mirror ? ', mirrored' : ''}): ${r.errors.join('; ')}\n`);
  };

  // Records are verified one at a time as they are decoded, so any number of them fits in memory.
  const scans = sample === undefined ? [] : files.map((name) => ({ name, ...scanFile(join(inDir, name)) }));
  const total = scans.reduce((n, f) => n + f.records, 0);
  if (sample === undefined || sample >= total) {
    for (const name of files) {
      const r = forEachRecord(join(inDir, name), (rec) => {
        seen++;
        check(rec);
      });
      if (r.truncated) damaged.push({ file: name, members: r.damagedMembers });
    }
  } else {
    // Spread evenly over the records, so every file and part of the run is looked at; deterministic. Files that
    // hold none of the chosen records are not decoded again, and a file is left once its last chosen record is done.
    const chosen = new Set(Array.from({ length: sample }, (_, i) => Math.floor((i * total) / sample)));
    let offset = 0;
    for (const f of scans) {
      const wanted = [...chosen].filter((i) => i >= offset && i < offset + f.records);
      const last = wanted.length > 0 ? Math.max(...wanted) : -1;
      if (f.truncated) damaged.push({ file: f.name, members: f.damagedMembers });
      if (last >= 0) {
        let index = offset;
        forEachRecord(join(inDir, f.name), (rec) => {
          if (chosen.has(index)) check(rec);
          return index++ < last;
        });
      }
      offset += f.records;
    }
  }
  for (const d of damaged) io.stderr.write(`damaged file ${d.file}: ${d.members} damaged part(s)\n`);
  if ((sample === undefined ? seen : total) === 0 && damaged.length === 0) {
    io.stderr.write(`error: no records in ${inDir}\n`);
    return 1;
  }
  io.stdout.write(`${checked} record${checked === 1 ? '' : 's'} checked, ${failed} failed, ${damaged.length} damaged file(s)\n`);
  return failed > 0 || damaged.length > 0 ? 1 : 0;
}

function findManifest(dir: string, runId: string): RunManifest | null {
  const candidates = [join(dir, 'run.json')];
  if (/^[\w.-]+$/.test(runId)) candidates.push(join(dir, 'manifests', `${runId}.json`));
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const m = JSON.parse(readFileSync(path, 'utf8')) as RunManifest;
      if (m.id === runId) return m;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** The only shape of `RunManifest.diffFile` that `arena run` writes: `run.json` is data, so a path in it is not trusted. */
const DIFF_FILE = /^diffs\/[0-9a-f]{64}\.patch$/;

/**
 * Finds one record by its key or a unique key prefix, streaming the files: only the record found (and the first prefix
 * match, until a second one shows the prefix is ambiguous) is held, and an exact match ends the read.
 */
function findRecord(inDir: string, key: string): { record: GameRecord } | { error: string } {
  let exact: GameRecord | undefined;
  let first: GameRecord | undefined;
  const prefixed = new Set<string>();
  for (const name of gameFiles(inDir)) {
    forEachRecord(join(inDir, name), (rec) => {
      if (rec.key === key) {
        exact = rec;
        return false;
      }
      if (rec.key.startsWith(key) && !prefixed.has(rec.key)) {
        prefixed.add(rec.key);
        // The first match is kept until a second one makes the prefix ambiguous, which needs no record.
        first = prefixed.size === 1 ? rec : undefined;
      }
      return true;
    });
    if (exact) return { record: exact };
  }
  if (prefixed.size === 0) return { error: `no record with key ${key} in ${inDir}` };
  if (prefixed.size > 1 || !first) return { error: `key prefix ${key} matches ${prefixed.size} records` };
  return { record: first };
}

async function cmdExport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    key: { type: 'string' },
    out: { type: 'string' },
    standalone: { type: 'boolean' },
    'strip-trajectory': { type: 'boolean' },
  });
  const inDir = resolve(required(v, 'in'));
  const key = required(v, 'key');
  const outFile = resolve(required(v, 'out'));
  requireDir(inDir);

  const found = findRecord(inDir, key);
  if ('error' in found) {
    io.stderr.write(`error: ${found.error}\n`);
    return 1;
  }
  let record: GameRecord = found.record;
  if (v['strip-trajectory'] === true) {
    const { trajectory: _dropped, ...rest } = record;
    record = rest;
  }
  // One compact line: the replay page reads the file line by line, and every other top-level field is ignored by it.
  let doc: Record<string, unknown> = { ...record };
  if (v['standalone'] === true) {
    const manifest = findManifest(inDir, record.run.id);
    if (!manifest) io.stderr.write(`warning: the manifest of run ${record.run.id} is not in ${inDir}\n`);
    let diff: string | null = null;
    if (manifest?.diffFile) {
      if (!DIFF_FILE.test(manifest.diffFile)) {
        io.stderr.write(`warning: the diff file ${JSON.stringify(manifest.diffFile)} of the manifest is not diffs/<hash>.patch; not embedded\n`);
      } else {
        const path = join(inDir, manifest.diffFile);
        if (existsSync(path)) diff = readFileSync(path, 'utf8');
        else io.stderr.write(`warning: the diff ${manifest.diffFile} is missing\n`);
      }
    }
    doc = { ...doc, manifest, diff };
  }
  mkdirSync(dirname(outFile), { recursive: true });
  writeAtomic(outFile, `${JSON.stringify(doc)}\n`);
  io.stdout.write(`wrote ${outFile}\n`);
  return 0;
}

const LEVELS: BotLevel[] = ['easy', 'medium', 'hard'];

/** `id=level,id=level`. */
function parseLevels(s: string): Record<string, BotLevel> {
  const out: Record<string, BotLevel> = {};
  for (const item of s.split(',')) {
    const [id, level, ...rest] = item.split('=').map((x) => x.trim());
    if (!id || !level || rest.length > 0 || !(LEVELS as string[]).includes(level)) {
      throw new UsageError(`--levels must be id=${LEVELS.join('|')},..., got "${item}"`);
    }
    out[id] = level as BotLevel;
  }
  return out;
}

function port(v: Values, fallback: number): number {
  const s = optional(v, 'port');
  if (s === undefined) return fallback;
  if (!/^\d+$/.test(s) || Number(s) > 65535) throw new UsageError(`--port must be a number from 0 to 65535, got "${s}"`);
  return Number(s);
}

/** The manifest of the leaderboard of the records in `dir`, with a warning for each endpoint a browser would refuse. */
function manifestOf(dir: string, baseUrl: string, v: Values, io: CliIo, served?: BotRuntime[], servedLos?: LosMode): ReturnType<typeof buildManifest> {
  const { records, damaged } = readDir(dir);
  warnDamaged(io, damaged);
  if (records.length === 0) throw new Error(`no records in ${dir}`);
  const opts: LeaderboardOptions = { attackerOf: engineAttackerOf };
  if (v['allow-mixed'] === true) opts.allowMixed = true;
  const anchor = optional(v, 'anchor');
  if (anchor !== undefined) opts.anchor = anchor;
  const levelsArg = optional(v, 'levels');
  const levels = levelsArg !== undefined ? parseLevels(levelsArg) : undefined;
  const data = buildLeaderboard(records, opts);
  const other = servedLos === undefined ? [] : data.los.filter((l) => l !== servedLos);
  if (other.length > 0) {
    io.stderr.write(`warning: the leaderboard was played with los ${other.join(', ')}, but the bots are served with --los ${servedLos}; the ratings in the manifest do not describe the served bots\n`);
  }
  const manifest = buildManifest(data, { baseUrl, ...(levels ? { levels } : {}), ...(served ? { served } : {}) });
  for (const id of Object.keys(levels ?? {})) {
    if (!manifest.bots.some((b) => b.id === id)) io.stderr.write(`warning: --levels names "${id}", which is not in the manifest\n`);
  }
  for (const b of manifest.bots) {
    const refused = checkEndpointUrl(b.endpoint);
    if (refused) io.stderr.write(`warning: ${b.id}: ${refused}\n`);
  }
  return manifest;
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

async function cmdServe(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    bots: { type: 'string' },
    port: { type: 'string' },
    host: { type: 'string' },
    los: { type: 'string' },
    'manifest-from': { type: 'string' },
    'base-url': { type: 'string' },
    levels: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    anchor: { type: 'string' },
  });
  const ids = list(required(v, 'bots'), 'bots');
  const bots = ids.map((id) => {
    const bot = findBot(id);
    if (!bot) throw new UsageError(`unknown bot "${id}" (only registered bots can be served)`);
    return bot;
  });
  const from = optional(v, 'manifest-from');
  const baseUrl = optional(v, 'base-url');
  if ((from === undefined) !== (baseUrl === undefined)) throw new UsageError('--manifest-from and --base-url go together');
  if (from === undefined && (v['levels'] !== undefined || v['allow-mixed'] !== undefined || v['anchor'] !== undefined)) {
    throw new UsageError('--levels, --allow-mixed and --anchor only apply with --manifest-from');
  }
  const los = oneOf(v, 'los', LOS_MODES, DEFAULTS.los);
  const host = optional(v, 'host');
  if (host !== undefined && !isLoopback(host)) {
    io.stderr.write(`warning: serving on ${host}: anyone who can reach it can play against the bots, and every game view they are sent is theirs to read\n`);
  }
  // Only the bots served here are listed, each with the rating of the leaderboard variant that is the one served.
  const manifest = from !== undefined && baseUrl !== undefined ? manifestOf(resolve(from), baseUrl, v, io, bots, los) : undefined;

  const server = await serveBots({ bots, port: port(v, 8787), los, ...(host !== undefined ? { host } : {}), ...(manifest ? { manifest } : {}) });
  io.stdout.write(`serving ${ids.join(', ')} (los ${los}) at ${server.url}/<id>${manifest ? ` (manifest: ${server.url}/manifest.json)` : ''}\n`);

  const stop = io.signal ?? stopSignal();
  if (!stop.aborted) await new Promise<void>((done) => stop.addEventListener('abort', () => done(), { once: true }));
  await server.close();
  io.stdout.write('stopped\n');
  return 0;
}

/** Aborted by the first SIGINT or SIGTERM. */
function stopSignal(): AbortSignal {
  const ctl = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ctl.abort());
  return ctl.signal;
}

async function cmdManifest(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    'base-url': { type: 'string' },
    out: { type: 'string' },
    levels: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    anchor: { type: 'string' },
  });
  const inDir = resolve(required(v, 'in'));
  const baseUrl = required(v, 'base-url');
  const outFile = resolve(required(v, 'out'));
  const manifest = manifestOf(inDir, baseUrl, v, io);
  mkdirSync(dirname(outFile), { recursive: true });
  writeAtomic(outFile, `${JSON.stringify(manifest, null, 2)}\n`);
  io.stdout.write(`wrote ${outFile} (${manifest.bots.length} bot${manifest.bots.length === 1 ? '' : 's'})\n`);
  return 0;
}

async function cmdSearchGate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { rows: { type: 'string' }, out: { type: 'string' } });
  const rowsPath = resolve(required(v, 'rows'));
  if (!existsSync(rowsPath)) throw new UsageError(`--rows: ${rowsPath} does not exist`);
  let input;
  try {
    input = parseGateInput(JSON.parse(readFileSync(rowsPath, 'utf8')));
  } catch (e) {
    throw new UsageError(`--rows: ${(e as Error).message}`);
  }
  const result = gate(input.rows, { excluded: input.excluded });
  const markdown = renderGateMarkdown(result);
  io.stdout.write(markdown);
  const outArg = optional(v, 'out');
  if (outArg !== undefined) {
    const outDir = resolve(outArg);
    mkdirSync(outDir, { recursive: true });
    writeAtomic(join(outDir, 'gate.json'), `${JSON.stringify(result, null, 2)}\n`);
    writeAtomic(join(outDir, 'gate.md'), markdown);
    io.stdout.write(`wrote ${join(outDir, 'gate.json')} and ${join(outDir, 'gate.md')}\n`);
  }
  return 0;
}

async function cmdValueTrain(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { rows: { type: 'string' }, out: { type: 'string' }, config: { type: 'string' }, 'model-out': { type: 'string' }, force: { type: 'boolean' } });
  const rows = required(v, 'rows').split(',').map((x) => x.trim());
  if (rows.some((x) => x.length === 0)) throw new UsageError(`--rows has an empty entry: "${required(v, 'rows')}"`);
  const out = required(v, 'out');
  try {
    runValueTrain(
      { rows, out, config: optional(v, 'config') ?? VALUE_DEFAULT_CONFIG, ...(optional(v, 'model-out') !== undefined ? { modelOut: optional(v, 'model-out')! } : {}), force: v['force'] === true },
      io,
    );
  } catch (e) {
    if (e instanceof ValueTrainInputError) throw new UsageError(e.message);
    throw e;
  }
  return 0;
}

async function cmdValueGate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { model: { type: 'string' }, rows: { type: 'string' }, out: { type: 'string' }, resamples: { type: 'string' }, seed: { type: 'string' }, force: { type: 'boolean' } });
  const model = required(v, 'model');
  const rows = required(v, 'rows');
  const out = required(v, 'out');
  const resamples = positiveInt(v, 'resamples', 2000);
  const seedArg = optional(v, 'seed');
  if (seedArg !== undefined && (!/^\d+$/.test(seedArg) || !Number.isSafeInteger(Number(seedArg)))) throw new UsageError(`--seed must be a non-negative integer, got "${seedArg}"`);
  try {
    return runValueGate({ model, rows, out, resamples, seed: seedArg === undefined ? 1 : Number(seedArg), force: v['force'] === true }, io).exitCode;
  } catch (e) {
    if (e instanceof ValueTrainInputError) throw new UsageError(e.message);
    throw e;
  }
}

async function cmdValueCostReport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { samples: { type: 'string' }, report: { type: 'string' }, out: { type: 'string' }, force: { type: 'boolean' } });
  const samples = required(v, 'samples');
  const report = required(v, 'report');
  const out = optional(v, 'out');
  try {
    runValueCostReport({ samples, report, ...(out === undefined ? {} : { out }), force: v['force'] === true, commandLine: `arena ${argv.join(' ')}` }, io);
    return 0;
  } catch (e) {
    if (e instanceof ValueCostInputError) throw new UsageError(e.message);
    throw e;
  }
}

/** The budgets of `--budgets`: whole numbers of at least 2 simulations (`mcts2` has two presets), distinct. */
function parseBudgets(s: string): number[] {
  return list(s, 'budgets').map((item) => {
    if (!/^\d+$/.test(item)) throw new UsageError(`--budgets entries must be whole numbers of simulations, got "${item}"`);
    const budget = Number(item);
    try {
      encodeVariant('mcts2', { sims: budget });
    } catch (e) {
      throw new UsageError(`--budgets: ${(e as Error).message}`);
    }
    return budget;
  });
}

async function cmdSearchCalibrate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    out: { type: 'string' },
    workers: { type: 'string' },
    budgets: { type: 'string' },
    scenarios: { type: 'string' },
    seeds: { type: 'string' },
    'max-steps': { type: 'string' },
    'timeout-ms': { type: 'string' },
    'measure-sims': { type: 'string' },
    report: { type: 'string' },
    'config-out': { type: 'string' },
  });
  const outDir = resolve(required(v, 'out'));
  const workers = positiveInt(v, 'workers', 5);
  const budgetsArg = optional(v, 'budgets');
  const budgets = budgetsArg === undefined ? [...BUDGETS] : parseBudgets(budgetsArg);
  const scenariosArg = optional(v, 'scenarios');
  const scenarios = scenariosArg === undefined ? [...CALIBRATION_SCENARIOS] : list(scenariosArg, 'scenarios');
  for (const id of scenarios) if (!scenarioById(id)) throw new UsageError(`--scenarios: unknown scenario "${id}"`);
  const seeds = positiveInt(v, 'seeds', 5);
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  const measureSims = positiveInt(v, 'measure-sims', 32);
  try {
    encodeVariant('mcts2', { sims: measureSims });
  } catch (e) {
    throw new UsageError(`--measure-sims: ${(e as Error).message}`);
  }
  const reportPath = resolve(optional(v, 'report') ?? join(outDir, 'M1-r3-calibration.md'));
  const configArg = optional(v, 'config-out');
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the budget rule would censor a slow game and could make a budget look affordable`);
  // the default config is the COMMITTED experiment config: only the full spec run may write it
  const deviations = fullRunDeviations({ budgets, scenarios, seeds, maxSteps, taskTimeoutMs, measureSims });
  if (configArg === undefined && deviations.length > 0) {
    throw new UsageError(`this is not the full calibration (${deviations.join('; ')}), so it must name --config-out and cannot overwrite the committed experiments/r3-search.json`);
  }
  const configPath = resolve(configArg ?? join(REPO_ROOT, 'experiments', 'r3-search.json'));

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: {},
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const note = (m: string): void => void io.stderr.write(`${m}\n`);
  const outcome = await runSearchCalibration(
    { outDir, workers, budgets, scenarios, seeds, maxSteps, taskTimeoutMs, measureSims, reportPath, configPath },
    { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, log: note },
  );
  for (const p of outcome.summary.pooled) {
    io.stdout.write(`budget ${p.budget}: ${p.games} games, ${p.failed} failed, core-seconds median ${p.median.toFixed(1)}, p90 ${p.p90.toFixed(1)}\n`);
  }
  io.stdout.write(`${outcome.message}\n`);
  io.stdout.write(`wrote ${reportPath}${outcome.config !== null ? ` and ${configPath}` : ''}\n`);
  return outcome.exitCode;
}

/** The committed experiment config of the imitation experiment (IME-001): the frozen teacher and the data budget. */
const IMITATION_CONFIG_DEFAULT = join(REPO_ROOT, 'experiments', 'r5-imitation.json');

/**
 * `arena imitation-play` (IME-001): the training games of the imitation experiment, the teacher of the config on both seats
 * against the default Heuristic 2. Every refusal (teacher, budget, seed prefix, engine pin, watchdog, a directory of another
 * run) is a usage error raised before the run is handed over, so no pool starts and nothing is written.
 */
async function cmdImitationPlay(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    config: { type: 'string' },
    'r3-config': { type: 'string' },
    out: { type: 'string' },
    workers: { type: 'string' },
    'seed-prefix': { type: 'string' },
    record: { type: 'string' },
    'max-steps': { type: 'string' },
    'timeout-ms': { type: 'string' },
    'plan-only': { type: 'boolean' },
    'resolve-teacher': { type: 'boolean' },
    'r3-validation': { type: 'string' },
    'h2-leaderboard': { type: 'string' },
    'teacher-fallback': { type: 'string' },
  });
  const r3Path = resolve(optional(v, 'r3-config') ?? SEARCH_CONFIG_DEFAULT);

  if (v['resolve-teacher'] === true) {
    // the rule of IME-001 as a command: prints the `teacher` block the controller freezes in the config; plays and writes nothing
    const lbPath = optional(v, 'h2-leaderboard');
    const r3Validation = optional(v, 'r3-validation');
    const fallback = optional(v, 'teacher-fallback');
    if (fallback !== undefined && fallback !== 'h2') throw new UsageError(`--teacher-fallback must be h2, got "${fallback}"`);
    try {
      const teacher = resolveTeacher({ ...(fallback === 'h2' ? { fallback: 'h2' as const } : {}), r3Config: r3Path, ...(r3Validation !== undefined ? { r3Validation: resolve(r3Validation) } : {}), ...(lbPath !== undefined ? { h2Leaderboard: loadH2Leaderboard(resolve(lbPath)) } : {}) });
      io.stdout.write(`${JSON.stringify({ teacher }, null, 2)}\n`);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    return 0;
  }

  const planOnly = v['plan-only'] === true;
  const workers = positiveInt(v, 'workers', 5);
  const record = oneOf(v, 'record', RECORD_MODES, 'actions');
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the calibration would censor a slow game`);
  const prefix = optional(v, 'seed-prefix') ?? IMITATION_SEED_PREFIX;
  const outDir = planOnly ? undefined : resolve(required(v, 'out'));
  const configPath = resolve(optional(v, 'config') ?? IMITATION_CONFIG_DEFAULT);

  let config: ImitationConfig;
  let plan: ReturnType<typeof buildImitationPlan>;
  let estimate: ReturnType<typeof estimateImitationCoreSeconds>;
  try {
    assertImitationPrefix(prefix, 'imitation-play');
    config = loadImitationConfig(configPath);
    plan = buildImitationPlan({ prefix, teacher: config.teacher, seedsPerScenario: config.seedsPerScenario });
    // an mcts2 teacher is priced from the R3 calibration; a Heuristic 2 teacher at the survey rate needs no R3 config
    const p90 = plan.teacher.spec.startsWith('mcts2') ? loadSearchConfig(r3Path).p90CoreSecondsPerGame : undefined;
    estimate = estimateImitationCoreSeconds(plan, p90);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const planText = formatImitationPlan(plan, estimate, config.budgetCoreSeconds, workers);
  if (planOnly) io.stdout.write(planText);
  else io.stderr.write(planText);
  if (estimate.coreSeconds === null) throw new UsageError(`the data play cannot be checked against the budget of ${config.budgetCoreSeconds} core-seconds: ${estimate.basis}`);
  if (estimate.coreSeconds > config.budgetCoreSeconds) {
    throw new UsageError(`the estimated ${Math.round(estimate.coreSeconds)} core-seconds exceed the budget of ${config.budgetCoreSeconds} core-seconds in ${configPath}: lower seedsPerScenario or raise the budget (IME-001)`);
  }
  if (planOnly) return 0;

  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  try {
    checkImitationEngine({ commit: engineGit.commit, dirty: engineGit.dirty }, config.enginePin);
    checkImitationOutDir(outDir!, { engineCommit: engineGit.commit, maxSteps, record, teacherSpec: config.teacher.spec });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'imitation-play', seedPrefix: prefix, record, maxSteps, taskTimeoutMs, workers, config: configPath, r3Config: r3Path, teacher: config.teacher },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  const run = io.hooks?.runImitationPlay ?? runImitationPlay;
  let result: Awaited<ReturnType<typeof runImitationPlay>>;
  try {
    result = await run(
      { outDir: outDir!, prefix, workers, maxSteps, taskTimeoutMs, record, config, plan, estimate },
      { manifest, diff: git.diff, engine: { commit: engineGit.commit, dirty: engineGit.dirty }, ...(io.hooks?.runTasks !== undefined ? { runTasks: io.hooks.runTasks } : {}), log: (m) => void io.stderr.write(`${m}\n`) },
    );
  } catch (e) {
    // a refusal of the run (before any game) is a usage error like the others
    if (e instanceof ImitationPlayRefusal) throw new UsageError(e.message);
    throw e;
  }
  io.stdout.write(`imitation-play: ${result.planned} planned, ${result.alreadyPlayed} already played, ${result.played} played, ${result.failed.length} without a record; ${Math.round(result.coreSeconds)} core-seconds of records (estimate ${Math.round(estimate.coreSeconds)}, budget ${config.budgetCoreSeconds})\n`);
  if (result.failed.length > 0) {
    for (const f of result.failed.slice(0, 20)) io.stdout.write(`  no record: ${f.scenario} ${f.seed}${f.mirror ? ' (mirrored)' : ''}: ${f.reason}: ${f.error}\n`);
    io.stdout.write(`${result.failed.length} games have no record: run the same command again with the same --out to play them\n`);
    return 1;
  }
  io.stdout.write(`wrote ${join(outDir!, 'imitation-play.json')}\n`);
  return 0;
}

/**
 * `arena imitation-extract` (IMD-003, IMD-004): the records of an imitation-play run to the dataset (shards, manifest, summary).
 * A bad input (no records, a record of another seed family, an engine that is not the pin, an `--out` that holds a dataset, no
 * samples) is a usage error; a replay defect found in the records ("chosen not legal", a key collision) is a runtime failure.
 */
async function cmdImitationExtract(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    out: { type: 'string' },
    config: { type: 'string' },
    'shard-samples': { type: 'string' },
    'feature-schema': { type: 'string' },
    'same-as': { type: 'string' },
  });
  const inDir = resolve(required(v, 'in'));
  const outDir = resolve(required(v, 'out'));
  const configPath = resolve(optional(v, 'config') ?? IMITATION_CONFIG_DEFAULT);
  const schemaArg = optional(v, 'feature-schema');
  if (schemaArg !== undefined && schemaArg !== '1' && schemaArg !== '2') throw new UsageError(`--feature-schema must be 1 or 2, got "${schemaArg}"`);
  const featureSchema: 1 | 2 = schemaArg === '2' ? 2 : 1;
  const sameAs = optional(v, 'same-as') === undefined ? undefined : resolve(required(v, 'same-as'));
  const shardSamples = optional(v, 'shard-samples') === undefined ? undefined : positiveInt(v, 'shard-samples', 1);
  let config: ImitationConfig;
  try {
    config = loadImitationConfig(configPath);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const engineGit = io.hooks?.engine !== undefined ? io.hooks.engine() : collectGit(ENGINE_DIR);
  try {
    checkImitationEngine({ commit: engineGit.commit, dirty: engineGit.dirty }, config.enginePin);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  try {
    const result = await runImitationExtract(
      { inDir, outDir, config, featureSchema, ...(sameAs !== undefined ? { sameAs } : {}), ...(shardSamples !== undefined ? { shardSamples } : {}) },
      { engine: { commit: engineGit.commit, dirty: engineGit.dirty }, ...(io.hooks?.extractor !== undefined ? { extractor: io.hooks.extractor } : {}), log: (m) => void io.stderr.write(`${m}\n`) },
    );
    const t = result.summary.counts.total;
    io.stdout.write(`imitation-extract: ${t.games} games, ${t.used} used, ${result.manifest.counts.samples} samples (${t.forced} forced decisions left out), ${result.manifest.shards.length} shards; excluded ${JSON.stringify(t.excluded)}; feature schema ${result.manifest.featureSchema}\n`);
    if (result.derivedFrom !== undefined) io.stdout.write(`imitation-extract: every sample (in order) and the games, used games, samples, forced decisions, exclusions and per-split counts equal those of the R5 dataset ${sameAs!} (dataset hash ${result.derivedFrom.datasetHash})\n`);
    io.stdout.write(`wrote ${join(outDir, 'manifest.json')} and ${join(outDir, 'extract-summary.json')}\n`);
    return 0;
  } catch (e) {
    if (e instanceof ImitationExtractRefusal || e instanceof DatasetError) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena imitation-gate` (IME-002): the offline gate on teacher agreement. Exit 0 for a pass, 1 for a failing gate, 2 for bad input
 * (a refusal comes before anything is written).
 */
async function cmdImitationGate(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { dataset: { type: 'string' }, model: { type: 'string' }, 'baseline-predictions': { type: 'string' }, out: { type: 'string' }, resamples: { type: 'string' }, seed: { type: 'string' }, force: { type: 'boolean' } });
  const dataset = required(v, 'dataset');
  const model = required(v, 'model');
  const baselinePredictions = required(v, 'baseline-predictions');
  const out = required(v, 'out');
  const resamples = positiveInt(v, 'resamples', 2000);
  const seedArg = optional(v, 'seed');
  if (seedArg !== undefined && (!/^\d+$/.test(seedArg) || !Number.isSafeInteger(Number(seedArg)))) throw new UsageError(`--seed must be a non-negative integer, got "${seedArg}"`);
  try {
    return runImitationGate({ dataset, model, baselinePredictions, out, resamples, seed: seedArg === undefined ? 1 : Number(seedArg), force: v['force'] === true, commandLine: `arena ${argv.join(' ')}` }, io).exitCode;
  } catch (e) {
    if (e instanceof ImitationGateInputError) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena imitation-cost` (IME-003, IMP-005): the single-worker cost pass. Exit 0 for a complete pass, 1 for an incomplete one, 2 for bad input
 * (a refusal comes before any game is played).
 */
async function cmdImitationCost(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    config: { type: 'string' },
    model: { type: 'string' },
    out: { type: 'string' },
    seeds: { type: 'string' },
    'seed-prefix': { type: 'string' },
    'decision-samples': { type: 'string' },
    'no-decision-samples': { type: 'boolean' },
    'acceptance-ratios': { type: 'string' },
    'max-steps': { type: 'string' },
    'timeout-ms': { type: 'string' },
    'plan-only': { type: 'boolean' },
  });
  const planOnly = v['plan-only'] === true;
  const modelPath = resolve(required(v, 'model'));
  const outDir = planOnly ? undefined : resolve(required(v, 'out'));
  const configPath = resolve(optional(v, 'config') ?? IMITATION_CONFIG_DEFAULT);
  const seeds = positiveInt(v, 'seeds', 4);
  const maxSteps = positiveInt(v, 'max-steps', 3000);
  const taskTimeoutMs = positiveInt(v, 'timeout-ms', 1_800_000);
  if (taskTimeoutMs <= MIN_TIMEOUT_MS) throw new UsageError(`--timeout-ms ${taskTimeoutMs} must be above ${MIN_TIMEOUT_MS}: a watchdog at or below the 300 core-second line of the calibration would censor a slow game`);
  const prefix = optional(v, 'seed-prefix') ?? COST_SEED_PREFIX;
  const decisionSamples = optional(v, 'decision-samples');
  const acceptanceRatios = optional(v, 'acceptance-ratios');
  let config: ImitationConfig;
  let plan: ReturnType<typeof planCostGames>;
  try {
    assertImitationPrefix(prefix, 'imitation-cost');
    config = loadImitationConfig(configPath);
    plan = planCostGames({ prefix, seeds, studentSpec: studentSpecOf(modelPath), teacherSpec: config.teacher.spec });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  if (planOnly) {
    io.stdout.write(formatCostPlan(plan, { seeds, prefix, teacherId: config.teacher.id }));
    return 0;
  }
  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: { mode: 'imitation-cost', seedPrefix: prefix, seeds, maxSteps, taskTimeoutMs, workers: 1, config: configPath, model: modelPath, teacher: config.teacher },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
    engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
    diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  try {
    const result = await runImitationCost(
      { outDir: outDir!, config, modelPath, seeds, prefix, maxSteps, taskTimeoutMs, ...(decisionSamples !== undefined ? { decisionSamples } : {}), ...(v['no-decision-samples'] === true ? { noDecisionSamples: true } : {}), ...(acceptanceRatios !== undefined ? { acceptanceRatios } : {}), commandLine: `arena ${argv.join(' ')}` },
      {
        manifest,
        diff: git.diff,
        engine: { commit: engineGit.commit, dirty: engineGit.dirty },
        ...(io.hooks?.runTasks !== undefined ? { runTasks: io.hooks.runTasks } : {}),
        ...(io.hooks?.loadavg !== undefined ? { loadavg: io.hooks.loadavg } : {}),
        log: (m) => void io.stderr.write(`${m}\n`),
      },
      io,
    );
    return result.exitCode;
  } catch (e) {
    if (e instanceof ImitationCostRefusal) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena imitation-ceiling` (IMF-004): the separability ceiling of the train or validation split. Exit 0 for a pass (or a train report), 2 for a failed
 * check (the experiment stops before any training) or a bad input; the test split is refused always.
 */
async function cmdImitationCeiling(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { dataset: { type: 'string' }, split: { type: 'string' }, out: { type: 'string' } });
  const dataset = required(v, 'dataset');
  const split = required(v, 'split');
  const out = optional(v, 'out');
  try {
    const r = await runImitationCeiling({ dataset, split, ...(out !== undefined ? { out } : {}), commandLine: `arena ${argv.join(' ')}` }, io);
    if (r.exitCode !== 0) {
      io.stderr.write(`imitation-ceiling: the experiment stops before any training (IMF-004): ${r.record.conditions.filter((c) => !c.pass).map((c) => c.reason).join('; ')}\n`);
    }
    return r.exitCode;
  } catch (e) {
    if (e instanceof ImitationCeilingRefusal) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena imitation-featcost` (IMF-004): the projected featurisation cost of one game. Exit 0 for a pass (or a pilot report), 2 when the projection is above the
 * threshold or for a bad input (the refusal comes before anything is written).
 */
async function cmdImitationFeatcost(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { samples: { type: 'string' }, 'r5-accept': { type: 'string' }, dataset: { type: 'string' }, 'engine-pin': { type: 'string' }, out: { type: 'string' }, pilot: { type: 'boolean' } });
  const samples = required(v, 'samples');
  const r5Accept = required(v, 'r5-accept');
  const dataset = optional(v, 'dataset');
  const enginePin = optional(v, 'engine-pin');
  const out = optional(v, 'out');
  try {
    const r = runImitationFeatcost({ samples, r5Accept, ...(dataset !== undefined ? { dataset } : {}), ...(enginePin !== undefined ? { enginePin } : {}), ...(out !== undefined ? { out } : {}), ...(v['pilot'] === true ? { pilot: true } : {}), commandLine: `arena ${argv.join(' ')}` }, io);
    if (r.exitCode !== 0) io.stderr.write(`imitation-featcost: the experiment stops before any training (IMF-004): ${r.record.reason}\n`);
    return r.exitCode;
  } catch (e) {
    if (e instanceof ImitationFeatcostRefusal) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena ppo-rollout` (PPO-003): the rollout of the PPO loop. Every refusal (seed family, model, opponent, scenario, side, --out) is a usage error raised before any worker starts and with nothing written;
 * a failed episode is a runtime failure (exit 1) with the seed in the message and no manifest.
 */
async function cmdPpoRollout(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    model: { type: 'string' },
    scenario: { type: 'string' },
    side: { type: 'string' },
    opponent: { type: 'string' },
    seeds: { type: 'string' },
    games: { type: 'string' },
    mirror: { type: 'boolean' },
    out: { type: 'string' },
    iteration: { type: 'string' },
    gamma: { type: 'string' },
    workers: { type: 'string' },
    'max-steps': { type: 'string' },
  });
  const modelPath = resolve(required(v, 'model'));
  const scenarioId = required(v, 'scenario');
  const side = required(v, 'side');
  const opponent = required(v, 'opponent');
  const seedPrefix = required(v, 'seeds');
  required(v, 'games');
  const games = positiveInt(v, 'games', 1);
  const outDir = resolve(required(v, 'out'));
  const iterationText = optional(v, 'iteration');
  if (iterationText !== undefined && !/^\d+$/.test(iterationText)) throw new UsageError(`--iteration must be a non-negative integer, got "${iterationText}"`);
  const gammaText = optional(v, 'gamma');
  if (gammaText !== undefined && !/^(\d+\.?\d*|\.\d+)$/.test(gammaText)) throw new UsageError(`--gamma must be a number in (0, 1], got "${gammaText}"`);
  const workers = positiveInt(v, 'workers', 6);
  const maxSteps = positiveInt(v, 'max-steps', DEFAULTS.maxSteps);
  const engineCommit = io.hooks?.engine !== undefined ? io.hooks.engine().commit : collectGit(ENGINE_DIR).commit;
  if (engineCommit === null) throw new UsageError('the commit of the engine checkout cannot be read (it is recorded in the manifest)');
  const started = Date.now();
  try {
    const { manifest } = await runRollout({
      modelPath,
      scenarioId,
      side,
      opponent,
      seedPrefix,
      games,
      mirror: v['mirror'] === true,
      outDir,
      ...(iterationText !== undefined ? { iteration: Number(iterationText) } : {}),
      gamma: gammaText === undefined ? 0.999 : Number(gammaText),
      workers,
      maxSteps,
      engineCommit,
    });
    const c = manifest.counts;
    io.stdout.write(`ppo-rollout: ${c.episodes} episodes (${c.wins} won, ${c.losses} lost, ${c.draws} drawn, ${c.capped} capped, ${c.emptyEpisodes} empty), ${c.decisions} decisions (${c.forced} forced), ${c.candidates} candidates in ${((Date.now() - started) / 1000).toFixed(1)} s\n`);
    io.stdout.write(`wrote ${join(outDir, 'manifest.json')}\n`);
    return 0;
  } catch (e) {
    if (e instanceof RolloutRefusal) throw new UsageError(e.message);
    throw e;
  }
}

/**
 * `arena ppo-train` (PPO-005): the training loop. Every refusal (configuration, seed family, engine pin, directory, resume checks) is a usage error raised before any game; a failure of the trainer, a rollout or
 * an evaluation fails the run (`run.json` says `failed`) with exit code 2 when the trainer or the rollout refused and 1 otherwise.
 */
async function cmdPpoTrain(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    config: { type: 'string' },
    out: { type: 'string' },
    resume: { type: 'boolean' },
    pilot: { type: 'boolean' },
    workers: { type: 'string' },
    mlflow: { type: 'boolean' },
    'python-cmd': { type: 'string' },
  });
  const configPath = resolve(required(v, 'config'));
  const outDir = resolve(required(v, 'out'));
  const workersText = optional(v, 'workers');
  const workers = workersText === undefined ? undefined : positiveInt(v, 'workers', 1);
  const pythonCmd = optional(v, 'python-cmd');
  if (pythonCmd !== undefined && pythonCmd.trim().length === 0) throw new UsageError('--python-cmd must not be empty');
  const env = io.env ?? process.env;
  const envUri = env['MLFLOW_TRACKING_URI'];
  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  const home = env['HOME'];
  try {
    const result = await runPpoTrain(
      {
        configPath,
        outDir,
        ...(v['resume'] === true ? { resume: true } : {}),
        ...(v['pilot'] === true ? { pilot: true } : {}),
        ...(workers !== undefined ? { workers } : {}),
        ...(v['mlflow'] === true ? { mlflow: true } : {}),
        ...(pythonCmd !== undefined ? { pythonCmd } : {}),
        ...(io.env !== undefined ? { env: io.env } : {}),
        commandLine: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
        argv: [...argv],
        cwd: process.cwd(),
        provenance: { git, engineGit, env: collectEnv() },
      },
      {
        mlflowClient: new MlflowClient(envUri !== undefined && envUri !== '' ? envUri : DEFAULT_MLFLOW_URI),
        redact: (value) => redactHome(value, home),
        log: (m) => void io.stderr.write(`ppo-train: ${m}\n`),
        ...(io.hooks?.ppo ?? {}),
      },
    );
    io.stdout.write(`ppo-train: ${result.status} after ${result.iterationsDone} iterations; run directory ${result.runDir}\n`);
    if (result.mlflowRunId !== undefined) io.stdout.write(`MLflow run ${result.mlflowRunId}\n`);
    return 0;
  } catch (e) {
    if (e instanceof PpoTrainRefusal) throw new UsageError(e.message);
    if (e instanceof PpoTrainFailure) {
      io.stderr.write(`error: ppo-train failed: ${e.message}\nThe run directory ${outDir} is resumable with --resume.\n`);
      return e.exitCode;
    }
    throw e;
  }
}

/**
 * `arena ppo-pilot` (PPO-006): the pilot of a cell and its verdict. Every refusal (configuration, directory, an existing pilot.json) is a usage error raised before any game; a failed check (the trainer
 * failing in the pilot included) writes pilot.json and pilot.md and exits with code 2 naming the check and its threshold.
 */
async function cmdPpoPilot(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    config: { type: 'string' },
    out: { type: 'string' },
    workers: { type: 'string' },
    mlflow: { type: 'boolean' },
    'python-cmd': { type: 'string' },
  });
  const configPath = resolve(required(v, 'config'));
  const outDir = resolve(required(v, 'out'));
  const workersText = optional(v, 'workers');
  const workers = workersText === undefined ? undefined : positiveInt(v, 'workers', 1);
  const pythonCmd = optional(v, 'python-cmd');
  if (pythonCmd !== undefined && pythonCmd.trim().length === 0) throw new UsageError('--python-cmd must not be empty');
  const env = io.env ?? process.env;
  const envUri = env['MLFLOW_TRACKING_URI'];
  const git = collectGit(REPO_ROOT);
  const engineGit = io.hooks?.engine !== undefined ? { ...io.hooks.engine(), branch: null, diffHash: null, diff: null } : collectGit(ENGINE_DIR);
  const home = env['HOME'];
  try {
    const result = await runPilot(
      {
        configPath,
        outDir,
        ...(workers !== undefined ? { workers } : {}),
        ...(v['mlflow'] === true ? { mlflow: true } : {}),
        ...(pythonCmd !== undefined ? { pythonCmd } : {}),
        ...(io.env !== undefined ? { env: io.env } : {}),
        commandLine: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
        argv: [...argv],
        cwd: process.cwd(),
        provenance: { git, engineGit, env: collectEnv() },
      },
      {
        mlflowClient: new MlflowClient(envUri !== undefined && envUri !== '' ? envUri : DEFAULT_MLFLOW_URI),
        redact: (value) => redactHome(value, home),
        log: (m) => void io.stderr.write(`ppo-pilot: ${m}\n`),
        ...(io.hooks?.ppo ?? {}),
      },
    );
    io.stdout.write(`ppo-pilot: ${result.passed ? 'PASS' : 'FAIL'}; verdict ${result.pilotJson}, report ${result.pilotMd}\n`);
    if (result.passed) return 0;
    io.stderr.write(`error: ppo-pilot: the pilot failed, the full run is not started:\n${result.message}\nThe pilot is not repeated on this configuration: a retry needs a new dated configuration file, a ledger ruling that names the failed check, and a new --out.\n`);
    return 2;
  } catch (e) {
    if (e instanceof PpoTrainRefusal) throw new UsageError(e.message);
    throw e;
  }
}

async function cmdPpoSelect(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { runs: { type: 'string' }, out: { type: 'string' } });
  const runs = required(v, 'runs').split(',').map((x) => x.trim());
  if (runs.some((x) => x.length === 0)) throw new UsageError(`--runs has an empty entry: "${String(v['runs'])}"`);
  const out = resolve(required(v, 'out'));
  try {
    const r = runPpoSelect({ runs: runs.map((x) => resolve(x)), out });
    io.stdout.write(r.text);
    io.stdout.write(`wrote ${r.out}\n`);
    return 0;
  } catch (e) {
    if (e instanceof PpoTrainRefusal) throw new UsageError(e.message);
    throw e;
  }
}

const COMMANDS: Record<string, (argv: string[], io: CliIo) => Promise<number>> = {
  run: cmdRun,
  report: cmdReport,
  'matrix-report': cmdMatrixReport,
  verify: cmdVerify,
  export: cmdExport,
  serve: cmdServe,
  manifest: cmdManifest,
  tune: cmdTune,
  'tune-calibrate': cmdTuneCalibrate,
  'search-gate': cmdSearchGate,
  'search-calibrate': cmdSearchCalibrate,
  'value-train': cmdValueTrain,
  'value-gate': cmdValueGate,
  'value-cost-report': cmdValueCostReport,
  'imitation-play': cmdImitationPlay,
  'imitation-extract': cmdImitationExtract,
  'imitation-gate': cmdImitationGate,
  'imitation-cost': cmdImitationCost,
  'imitation-ceiling': cmdImitationCeiling,
  'imitation-featcost': cmdImitationFeatcost,
  'ppo-rollout': cmdPpoRollout,
  'ppo-train': cmdPpoTrain,
  'ppo-pilot': cmdPpoPilot,
  'ppo-select': cmdPpoSelect,
  validate: cmdValidate,
};

/** Runs the arena CLI and returns its exit code: 0 success, 1 runtime failure, 2 bad invocation. */
export async function main(argv: string[], io: CliIo = { stdout: process.stdout, stderr: process.stderr }): Promise<number> {
  const command = argv[0];
  if (command === undefined) {
    io.stderr.write(USAGE);
    return 2;
  }
  if (command === '--help' || command === '-h' || command === 'help' || argv.includes('--help')) {
    io.stdout.write(USAGE);
    return 0;
  }
  const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!handler) {
    io.stderr.write(`error: unknown command "${command}"\n\n${USAGE}`);
    return 2;
  }
  try {
    return await handler(argv, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.stderr.write(`error: ${e.message}\nRun "pnpm arena --help" for usage.\n`);
      return 2;
    }
    io.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(script)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exit(await main(process.argv.slice(2)));

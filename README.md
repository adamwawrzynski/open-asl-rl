# open-asl-rl

Bots, evaluation harness and reinforcement-learning experiments for
[Open ASL](https://github.com/Open-ASL/open-asl) (Advanced Squad Leader in the browser).

This is a separate repository from the game. The game engine and the bot interface live in a fork of
Open ASL, which this repository pulls in as a pinned git submodule (`vendor/open-asl`):

- **fork** (`adamwawrzynski/open-asl`): `@asl/bots` (bot interface, registry, `random`, `pass`, `heuristic`, the
  remote bot HTTP protocol), integration with the game UI (bot picker, replay of recorded games).
- **this repository**: the `arena` harness (`@asl-rl/arena`: parallel bot-vs-bot games, Bradley-Terry leaderboard,
  reports, full provenance and trajectory of every game, MLflow tracking, a bot server and a model manifest), and the
  Python trainer (from the RL stage on).

## Flow

```text
train  ->  compare  ->  leaderboard  ->  manifest  ->  pick in the game
          arena run    arena report     arena manifest   Open ASL bot picker
                                        arena serve      (loads the manifest and
                                                          calls the served bots)
```

1. **Compare**: `pnpm arena run` plays every pair of the listed bots on the listed scenarios, both side
   assignments, plain and mirrored dice, in worker threads. It writes one record per game, `run.json` (the run
   manifest), `leaderboard.md` and `leaderboard.html`. `pnpm arena report` rebuilds the leaderboard from stored records.
2. **Manifest**: `pnpm arena manifest` writes the leaderboard as the bot list (`bots.json`) the game's bot picker loads.
3. **Serve**: `pnpm arena serve` serves bots over the remote bot HTTP protocol (and the manifest at `/manifest.json`),
   so the game, or another `arena run`, can play them (`--bots random,remote:http://127.0.0.1:8787/heuristic`).
4. `pnpm arena verify` replays stored records on the current rules; `pnpm arena export` writes one record as the
   one-line JSON file the game's replay page reads.

## Requirements and setup

- Node >= 22.2 (the harness uses `zlib.crc32`), pnpm 10.33.2.
- Git with submodule support. The fork is a submodule, so clone with it:

```sh
git clone --recurse-submodules <this repo>   # or, in an existing clone: git submodule update --init
pnpm install --ignore-scripts
pnpm test        # vitest run
pnpm typecheck   # tsc --noEmit in every @asl-rl/* package
pnpm arena --help
```

Optional, for experiment tracking: [uv](https://docs.astral.sh/uv/) (to run a local MLflow server without installing it).

## Using the arena

`pnpm arena <command> [options]` (`pnpm arena --help` prints the full usage). Exit codes: 0 success, 1 runtime
failure, 2 bad invocation.

### `arena run`

```sh
pnpm arena run --bots random,pass,heuristic --scenarios r1 --games 20 --los grid --out experiments/runs/smoke
```

- `--bots <id,id,...>`: bot ids from the `@asl/bots` registry (`random`, `pass`, `heuristic`), or served bots as
  `remote:<url>/<id>` (see `arena serve`). Every pair is played, and every bot also against itself.
- `--scenarios <all|r1|id,id,...>`: `all` is the 27 playable starter-kit scenarios, `r1` the 10 scenarios the R1 verdict
  is measured on (`sk-s7`, `sk-s8`, `sk-s18`, `sk-s19`, `sk-s29`, `sk-s31`, `lma-6`, `lma-7`, `lma-9`, `demo-crossroads`),
  or a comma-separated list of scenario ids.
- `--out <dir>` (required): where the run goes. Running again with the same `--out` resumes: only games without a
  record are played. **Reuse guard**: an `--out` that already holds games of another `--los` mode or rules version is
  refused (exit code 2) unless you pass `--allow-mixed`, in which case the leaderboard merges them (read the warning
  below before comparing such numbers).
- `--games <n>`: games per pair and side assignment; positive and even (each seed is played plain and mirrored).
  Default 100.
- `--los <grid|pixel>`: line-of-sight mode; default `grid`. Part of every record and every run.
- `--record <trajectory|events|actions>`: how much of a game a record keeps (default `trajectory`: actions plus
  per-action state patches).
- `--seed-prefix <p>`, `--max-steps <n>` (default 6000; a game stopped there is a complete "capped" record, not rated),
  `--workers <n>` (default: CPU count - 2).
- `--anchor <bot>`: the bot fixed at Elo 1000 in the rating (default `random`, if present).
- `--mlflow`: log the run to MLflow at `$MLFLOW_TRACKING_URI` (default `http://127.0.0.1:5000`); setting
  `MLFLOW_TRACKING_URI` alone also enables it. A tracking failure never fails the run: the data is kept in
  `mlflow-pending.json` in the run directory.

A run directory holds `run.json` (id, command, git commits of this repo and of the engine, host, parameters),
`diffs/<hash>.patch` (uncommitted changes at the time of the run; made with fixed `git diff` options, so it applies with
`git apply` whatever the user's git config says), `games-NNNN.jsonl.gz` (one gzip member per record) and the leaderboards.

**Game files and the replay page.** The writer starts a new `games-NNNN.jsonl.gz` after 2000 records or 128 MiB of
*uncompressed* data, whichever comes first: the game's replay page decompresses a whole file into one string, and a
browser (V8) cannot hold more than about 512 MiB in one. A record with a trajectory is about 240 KB, so the byte limit
is what rotates a baseline run (about 500 records per file). **After a crash** the next run never appends to a file that
has a damaged last member (the replay page reads a file as one gzip stream and stops at the first damaged member, so
everything behind the damage would be invisible to it): it starts the next file number and replays only the game that was
cut. The damaged file is left as it is; `report`, `verify` and `manifest` skip the damage and read the rest of it.

**Memory.** Every command that reads a run (`report`, `verify`, `export`, `manifest`, `serve --manifest-from`, the
post-processing of `run`) streams the files and keeps only a light summary of each record (key, run, scenario, bots,
result, progress; no actions, trajectory or events). A record with a trajectory is close to 1 MB of heap, so loading the
records themselves would run out of memory near 5,000 games; the summaries of the 24,000-game baseline fit in a few
hundred MB.

### `arena report`, `verify`, `export`

```sh
pnpm arena report --in <dir> [--out <dir>] [--allow-mixed] [--anchor <bot>] [--r1-bot <key>]
pnpm arena verify --in <dir> [--sample <n>]
pnpm arena export --in <dir> --key <key> --out <file> [--standalone] [--strip-trajectory]
```

- `report` rebuilds `leaderboard.md` / `leaderboard.html` from `games-*.jsonl.gz` (into `--out`, default `<dir>`).
  `--r1-bot` picks the heuristic variant to judge when several `heuristic` variants occur.
- `verify` replays every record (or `--sample <n>` of them, spread evenly) on the **current** rules and checks that
  it ends the same way, one record at a time; it exits 1 when a record fails or a file is damaged.
- `export` writes one record (by its key or a unique key prefix) as ONE compact line of JSON, which is the file format
  of the game's replay page (a pretty-printed file would not be readable: the page parses it line by line).
  `--standalone` adds the run manifest and the local diff as extra fields of that line (the page ignores them);
  `--strip-trajectory` drops the state trajectory, which the page does not use, to make the file small.

### `arena manifest` and `arena serve`

```sh
pnpm arena manifest --in experiments/runs/baseline-grid --base-url http://127.0.0.1:8787 \
  --out experiments/runs/baseline-grid/bots.json [--levels heuristic=hard,random=easy] [--allow-mixed] [--anchor <bot>]

pnpm arena serve --bots heuristic,random --port 8787 [--host 127.0.0.1] [--los grid] \
  --manifest-from experiments/runs/baseline-grid --base-url http://127.0.0.1:8787 [--levels ...]
```

- `manifest` writes the bot list of a run's leaderboard (rating, level, endpoint under `--base-url`) as the manifest
  JSON that the game's bot picker loads (`loadManifest` in `@asl/bots`). `--levels id=easy|medium|hard,...` sets the
  difficulty labels; without it, levels come from the terciles of the rating when at least 3 bots are rated.
- `serve` serves the named bots at `http://<host>:<port>/<id>` until interrupted (Ctrl-C). `--port 0` picks a free
  port. With `--manifest-from <dir> --base-url <url>` (both together) the leaderboard of that run is served at
  `/manifest.json`, listing the served bots only. Anyone who can reach the server can play against the bots, so keep
  the default host `127.0.0.1` unless you mean to expose them.
- The line-of-sight mode of a served bot is `serve --los` (default `grid`); it is reported in `/describe` under
  `params.los`, so it is part of the fingerprint a run records for the bot. The protocol itself does not carry it.

## Game record format

One game is one `GameRecord` (`packages/arena/src/record.ts`): format version `v`, `key`, the `run` it belongs to,
`rulesVersion`, `los`, `scenarioId`, `balance`, `seed`, `mirror`, the `bots` per side (`BotSpec`: id, version, name,
params, `paramsHash`, endpoint or model for remote and trained bots), the `actions`, the `result`, goal `progress`, and
(by `--record`) a state trajectory or the event log. The records are JSON Lines, gzip members appended as games finish.
The subset of fields the game's replay page reads is the contract described in
[`vendor/open-asl/packages/bots/README.md`](vendor/open-asl/packages/bots/README.md) ("Recorded game file contract");
`arena export` produces such a file.

## Comparing results

**Compare only results with the same `los` and the same `rulesVersion`.** A game played with the grid line of sight is
not comparable with a pixel one, and a rules change shifts every win rate. `report` and `manifest` refuse to mix them
unless you pass `--allow-mixed`, and the leaderboard lists the rules versions and LOS modes it contains. The rules
version is a hash that differs from scenario to scenario, so a leaderboard over many scenarios lists several; what must
not happen is one scenario played under two versions. To compare across a rules or LOS change, rerun with a new `--out`.

### How to read `leaderboard.md`

- **Rating**: a Bradley-Terry fit on the decided games, anchored at Elo 1000 for the anchor bot, with a bootstrap
  interval. Capped and undecided games are counted but not rated. The header says "Rating based on k of N scenarios":
  see "Limits" below for why some scenarios are left out.
- **Side term**: scenarios are not balanced, so the model has a per-scenario side advantage (`h`, plus bot-specific
  per-side deviations). Read "Rating by scenario and side", not only the global rating, and look at the self-play side
  balance (a bot against itself) to see how lopsided a scenario is.
- **Head to head** tables give win rates with Wilson 95% intervals, per pair and per scenario and side. With few games
  the intervals are wide: 20 games per cell cannot separate two similar bots. They always show every game, flagged
  scenarios included.
- **R1 verdict** (the heuristic bot against random on the 10 `r1` scenarios). In each scenario the "hard side" is the side
  that loses at least 60% of the decided random-vs-random games (and at least a minimum number of them). The verdict is
  one of five states, decided in this order:
  - `INCOMPLETE`: an R1 scenario has no heuristic-vs-random games (it was not played; run with `--scenarios r1`).
  - `UNDERPOWERED`: a scenario with an easy side has fewer than 35 decided easy-side games. With fewer, even 0 losses has
    a Wilson upper bound above 10%, so the easy check cannot pass whatever the bot does. The design asks for 200 games
    per cell (see the R1 command below).
  - `INCONCLUSIVE`: fewer than 7 of the 10 scenarios are feasible, that is, have a hard side that any pairing (self-play
    and random included) ever won in these records. If nobody wins the hard side, no bot can show that it does; the
    scenarios, not the bot, are the limit. The per-row column "Hard side won by any pairing" shows the numbers.
  - `PASS` or `FAIL`: the thresholds are applied. Hard side: the heuristic's win rate has a Wilson lower bound of at
    least 0.75 in at least 7 of the 10 scenarios; easy side: its loss rate has a Wilson upper bound of at most 0.10 in
    all 10 (a balanced scenario has no easy side and counts as passing).

  The verdict is informational; the leaderboard prints the exact criteria it applied and the reasons for a state that is
  not PASS or FAIL. It needs random-vs-random and heuristic-vs-random games, so run the three bots `random,pass,heuristic`.

### Limits: what the numbers can and cannot say

Many scenarios are decided by the side alone: in the 14-scenario run that this was written against, 11 were won by the
same side in 179 to 180 of 180 games whoever played. A win or a loss there says nothing about the bots, and a rating
fitted on such games is the model's prior, not a measurement (on perfectly separated results the Elo of the winner
moves by hundreds of points between ridge strength x0.25 and x4). So the leaderboard analyses every scenario (the "Scenario flags" table) and flags it as

- `side-determined`: the other side never won, or the dominant side's win share has a Wilson 95% lower bound of at least
  0.95 (needs at least 10 decided games); or
- `non-discriminating`: on neither side do two bots differ in their win rate against the other bots (pooled two-proportion
  z-test at 95%, bots with at least 10 such games on that side).

Flagged scenarios are **left out of the global rating** (they carry no information about the bots), show `side-determined`
or `-` instead of a number in "Rating by scenario and side" and in the side advantage column, and are left out of
`rating.perScenario` of `bots.json` (which feeds the game's bot picker). Head-to-head tables still list their games.
If every scenario is flagged the global Elo is "not estimable" and says so. The rating also prints the range of each
bot's Elo when the prior strength is changed (ridge x0.25 and x4) next to the bootstrap interval, and warns when that
range is wider than the interval: then the number is mostly the prior. A rating from a run with perfectly separated
results (a bot that wins every game) is always prior-dominated. Treat the global Elo as meaningful only for the
scenarios it names, and for per-scenario claims read the Wilson intervals of the head-to-head cells.

## Local MLflow

MLflow is optional. A local server (needs `uv`; run it in its own terminal or in the background):

```sh
uv run --with mlflow mlflow server --host 127.0.0.1 --port 5000 \
  --backend-store-uri sqlite:///experiments/mlflow/mlflow.db \
  --artifacts-destination ./experiments/mlflow/artifacts --serve-artifacts
```

`--serve-artifacts` is required: the harness uploads `run.json`, the diff patch and `leaderboard.md` through the
tracking server. `--artifacts-destination` keeps the uploaded files under `experiments/mlflow/` (without it MLflow
writes them to `./mlartifacts` in the directory the server was started from). Then run
`pnpm arena run ... --mlflow` (or set `MLFLOW_TRACKING_URI=http://127.0.0.1:5000`). The experiment is `open-asl/arena`,
with one MLflow run per `arena run` invocation, named by the run id; the UI is at `http://127.0.0.1:5000`.

**macOS note:** on recent macOS versions the AirPlay Receiver listens on port 5000 (`ControlCenter`), and a request to
`127.0.0.1:5000` then answered `403` here even though MLflow was started on that port. Use another free port, for example
`--port 5055` for the server and `MLFLOW_TRACKING_URI=http://127.0.0.1:5055 pnpm arena run ... --mlflow` for the run.
If tracking fails the run still succeeds and keeps the data in `mlflow-pending.json`.

`experiments/runs/` and `experiments/mlflow/` are git-ignored; `experiments/` is tracked only for notes
(`experiments/.gitkeep`). Never commit run directories.

## Baseline commands

Smoke test of the pipeline (any machine; 20 games per cell is a pipeline test, not a result):

```sh
pnpm arena run --bots random,pass,heuristic --scenarios r1 --games 20 --los grid --out experiments/runs/smoke
pnpm arena verify --in experiments/runs/smoke
```

Full baseline on the 32-core / GPU machine (the CPU does the work; the GPU is not used by the arena):

```sh
# 27 scenarios, 3 bots, 100 games per pair and side assignment, grid line of sight
pnpm arena run --bots random,pass,heuristic --scenarios all --games 100 --los grid \
  --out experiments/runs/baseline-grid --workers 30 --mlflow
pnpm arena verify --in experiments/runs/baseline-grid --sample 200

# R1 verdict: 200 games per cell (the design's number; fewer than 35 decided easy-side games is UNDERPOWERED)
pnpm arena run --bots random,pass,heuristic --scenarios r1 --games 200 --los grid \
  --out experiments/runs/r1-grid --workers 30 --mlflow
pnpm arena verify --in experiments/runs/r1-grid --sample 200

# pixel line-of-sight validation on the R1 set, separate --out (never mix LOS modes in one run)
pnpm arena run --bots random,pass,heuristic --scenarios r1 --games 40 --los pixel \
  --out experiments/runs/baseline-pixel-r1 --workers 30 --mlflow
```

The arena plays on worker threads, so `--workers 30` leaves two cores for the main thread and the OS. A run can be
interrupted and resumed with the same command. Then publish the heuristic to the game:

```sh
pnpm arena manifest --in experiments/runs/baseline-grid --base-url http://127.0.0.1:8787 \
  --out experiments/runs/baseline-grid/bots.json
pnpm arena serve --bots heuristic,random --manifest-from experiments/runs/baseline-grid --base-url http://127.0.0.1:8787
```

### Example output (smoke run, 20 games per cell)

This is the (abridged) output of the smoke command above on a 10-core Apple Silicon Mac (8 worker threads, a machine that was also
busy with other work): 1800 games on the 10 `r1` scenarios in about 3 minutes, `verify` replayed all 1800 records with
0 failures. It is a test of the pipeline, **not a result**: with 20 games per cell the Wilson intervals are wide (for
0 of 20 the upper bound is already 16.1%), so the numbers below say nothing about the strength of any bot.

```text
| Bot       | Elo  | Elo 95% CI    |
| heuristic | 1326 | 1262 to 1386  |
| random    | 1000 | 1000 to 1000  |   (anchor)
| pass      |  850 | 794 to 906    |

heuristic vs random: 233/400 wins, 58.3% (53.4% to 63.0%)
R1 verdict: UNDERPOWERED for heuristic against random (fewer than 35 decided easy-side games in ...)
```

The R1 verdict of such a short run is UNDERPOWERED (before the verdict had states it printed FAIL): with 20 decided games
the Wilson upper bound for 0 losses on the easy side is 16.1%, above the 10% limit, so no scenario can pass the easy check
with fewer than 35 decided games. The smoke run also shows
that most scenarios are lopsided (one side wins almost every game whichever bots play, see "Self-play side balance"); the
report flags those (see "Limits") and rates on the rest. Run the full baseline before drawing any conclusion about the heuristic bot.

## Python / model training

A model trained in Python (from step R4 of `experiments/PLAN.md` in the game repository) does not need the TypeScript
harness to be played or rated: it only has to expose the same four endpoints of the remote bot protocol (version 1)
described in [`vendor/open-asl/packages/bots/README.md`](vendor/open-asl/packages/bots/README.md): `GET /describe`,
`POST /start`, `POST /choose`, `POST /end`. `arena serve` is just the reference implementation in TypeScript. A Python
server is then rated with `arena run --bots random,heuristic,remote:http://127.0.0.1:9000/<id>` and listed in the
manifest like any other bot.

- A bot never sees the full state: `/choose` receives the redacted `view` of its own side and the `legal` actions, and
  answers with an index into `legal`.
- The protocol has no line-of-sight field. The mode a served bot evaluates in is reported by the bot itself in the
  `params` of `/describe` (`arena serve --los`, default `grid`); a Python server should do the same, because
  `params` and `paramsHash` fingerprint the bot in every record.
- The `seed` field of `/start` and `/choose` is not the game's seed: it is already a per-bot value derived from it
  (a SHA-256 hash of game seed, side and `remote:<bot id>`), so it differs per side and per bot. It is not a random stream
  either: a bot that needs randomness seeds its own generator from it (`arena serve` does so with
  `rngFor(seed, side, botId)` from `@asl/bots`) rather than use an unseeded one, so that games stay reproducible. A served
  bot therefore does not replay a game exactly as the same bot does in a local run. The derivation has no secret key, so
  a guessable game seed (such as the default `--seed-prefix arena`) can be brute-forced by a hostile remote bot, which
  could then recover the dice. For bots you do not trust, pass a random `--seed-prefix`; see "Trust and limits" in
  [`vendor/open-asl/packages/bots/README.md`](vendor/open-asl/packages/bots/README.md).
- `BotSpec.model` (`mlflowRunId`, `artifact`, `sha256`) in a record is the place to tie a game to the training run and
  the weights file that produced the bot.

## Workspace layout

`pnpm-workspace.yaml` includes both `packages/*` (this repo) and `vendor/open-asl/packages/*` (the engine
submodule), so `@asl/engine`, `@asl/rules`, `@asl/content` and `@asl/bots` resolve as `workspace:*` dependencies
of `@asl-rl/arena`. The engine packages export TypeScript sources directly, so no build step is needed.

Notes on the submodule workspace:

- Only the submodule's `packages/*` are part of this workspace. Its own `pnpm-workspace.yaml` (apps, functions,
  security `overrides`) and `pnpm-lock.yaml` are ignored here, as pnpm only reads the root ones. Nothing under
  `vendor/open-asl` is modified by `pnpm install` (it only adds ignored `node_modules` directories).
- The root `vitest.config.ts` only runs projects under `packages/*`; the engine's own tests are not run here.
- `tsconfig.base.json` is a copy of `vendor/open-asl/tsconfig.base.json`.

## Submodule pin

`vendor/open-asl` is pinned to commit `bb6ec33` of the `feat/rl-training` branch of
`https://github.com/adamwawrzynski/open-asl.git` (`.gitmodules` carries that URL and branch). Until that branch is
pushed to GitHub, the pinned commit exists only in the local fork checkout, so a fresh clone cannot fetch the
submodule from GitHub yet. To work locally, point the submodule at the local fork in your own config only:

```sh
git config submodule.vendor/open-asl.url /path/to/local/open-asl
git -c protocol.file.allow=always submodule update --init
```

To bump the pin:

```sh
git -C vendor/open-asl pull                  # or: git -C vendor/open-asl fetch && git -C vendor/open-asl checkout <sha>
pnpm install --ignore-scripts
pnpm typecheck && pnpm test
pnpm arena verify --in experiments/runs/<stored run>   # do the stored games still replay on the new rules?
git add vendor/open-asl && git commit
```

A rules change makes the old records fail `verify` (or changes their `rulesVersion`); that is the signal to rerun a
baseline instead of comparing across versions. A bot change changes its `paramsHash`, so it appears as a new variant
on the leaderboard and old games keep their keys.

## Licence

Code here that imports the Open ASL engine is a combined work with it, so assume the Open ASL licence
(GNU AGPL-3.0 with the Commons Clause: no selling) applies. A licence file is not added yet.

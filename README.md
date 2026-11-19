# open-asl-rl

Bots, evaluation harness and reinforcement-learning experiments for
[Open ASL](https://github.com/Open-ASL/open-asl) (Advanced Squad Leader in the browser).

This is a separate repository from the game. The game engine and the bot interface live in a fork of
Open ASL, which this repository will pull in as a pinned git submodule (`vendor/open-asl`):

- **fork** (`adamwawrzynski/open-asl`): `@asl/bots` (bot interface, registry, `random`, `pass`, `heuristic`),
  integration with the game UI, replay of recorded games.
- **this repository**: the `arena` harness (parallel bot-vs-bot games, Bradley-Terry leaderboard, reports,
  full provenance and trajectory of every game), MLflow tracking, and the Python trainer (from the RL stage on).

Status: workspace skeleton only (submodule plus a smoke test); the arena itself is not implemented yet.

## Setup

```sh
git clone --recurse-submodules <this repo>   # or: git submodule update --init
pnpm install --ignore-scripts
pnpm test        # vitest run
pnpm typecheck   # tsc --noEmit in every @asl-rl/* package
pnpm arena <cmd> # tsx packages/arena/src/cli.ts (CLI lands in a later task)
```

Requires Node >= 22.2 (zlib.crc32) and pnpm 10.33.2.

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

`vendor/open-asl` is pinned to commit `690cd5c` of the `feat/rl-training` branch of
`https://github.com/adamwawrzynski/open-asl.git` (`.gitmodules` carries that URL and branch). Until that branch is
pushed to GitHub, the pinned commit exists only in the local fork checkout, so a fresh clone cannot fetch the
submodule from GitHub yet. To work locally, point the submodule at the local fork in your own config only:

```sh
git config submodule.vendor/open-asl.url /path/to/local/open-asl
git -c protocol.file.allow=always submodule update --init
```

Bump the pin with `git -C vendor/open-asl fetch && git -C vendor/open-asl checkout <sha>`, then commit the
updated gitlink.

## Licence

Code here that imports the Open ASL engine is a combined work with it, so assume the Open ASL licence
(GNU AGPL-3.0 with the Commons Clause: no selling) applies. A licence file is not added yet.

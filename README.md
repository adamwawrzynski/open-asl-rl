# open-asl-rl

Bots, evaluation harness and reinforcement-learning experiments for
[Open ASL](https://github.com/Open-ASL/open-asl) (Advanced Squad Leader in the browser).

This is a separate repository from the game. The game engine and the bot interface live in a fork of
Open ASL, which this repository will pull in as a pinned git submodule (`vendor/open-asl`):

- **fork** (`adamwawrzynski/open-asl`): `@asl/bots` (bot interface, registry, `random`, `pass`, `heuristic`),
  integration with the game UI, replay of recorded games.
- **this repository**: the `arena` harness (parallel bot-vs-bot games, Bradley-Terry leaderboard, reports,
  full provenance and trajectory of every game), MLflow tracking, and the Python trainer (from the RL stage on).

Status: just created. Nothing is implemented yet; the plan is being written first.

## Licence

Code here that imports the Open ASL engine is a combined work with it, so assume the Open ASL licence
(GNU AGPL-3.0 with the Commons Clause: no selling) applies. A licence file is not added yet.

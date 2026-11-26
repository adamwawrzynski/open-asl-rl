# heuristic2-defender-tuning — Code Paths

Diagram of `packages/arena/src/tune/space.ts`, `packages/arena/src/tune/evaluate.ts`, `packages/arena/src/tune/calibrate.ts`,
`packages/arena/src/tune/calibrateRun.ts`, `packages/arena/src/tune/run.ts`, `packages/arena/src/tune/neutrality.ts`,
`packages/arena/src/validate/plan.ts` and `packages/arena/src/validate/verdicts.ts`, annotated with the requirement IDs from
`spec.md` that cover each path. One diagram per function. Sections follow the order of the source files listed above, and
within a file the order of the functions in the source. Functions that are diagrammed separately appear in other diagrams as
plain call nodes.

## `loadSpace` (tune/space.ts)

```mermaid
flowchart TD
  S(["loadSpace(json)"])
  P["Parse text, or take the parsed value"]
  D1{"Is it an object with only the keys genes and fixed?"}
  D2{"genes is a non-empty array and fixed is an object?"}
  L(["For each gene"])
  D3{"Name is in the default vector, numeric, not listed twice?"}
  D4{"Finite bounds with lo below hi, scale linear or log, log lo positive?"}
  D5{"Any fixed key is also a gene?"}
  D6{"validateOverrides accepts the fixed block?"}
  R["Return genes and a copy of fixed. The three defender genes and the base vector are whatever the file says"]
  E1["Throw: search space malformed"]
  E2["Throw: gene refused, key named"]
  E3["Throw: key is a gene and fixed"]
  E4["Throw: invalid fixed parameters"]
  S --> P --> D1
  D1 -- "no" --> E1
  D1 -- "yes" --> D2
  D2 -- "no" --> E1
  D2 -- "yes" --> L --> D3
  D3 -- "no" --> E2
  D3 -- "yes" --> D4
  D4 -- "no" --> E2
  D4 -- "yes" --> D5
  D5 -- "yes" --> E3
  D5 -- "no" --> D6
  D6 -- "no" --> E4
  D6 -- "yes" --> R
  Q1[["DEF-001: defender space and base vector"]]
  R -.->|"DEF-001<br/>Scenario: Three genes, base held"| Q1
```

## `decode` (tune/space.ts)

```mermaid
flowchart TD
  S(["decode(space, x)"])
  C["checkPoint: one finite coordinate per gene, else throw"]
  O["out = copy of space.fixed (the base vector)"]
  L{"Next gene?"}
  U["u = coordinate clamped to 0..1"]
  D0{"u equals 0 or 1?"}
  B["v = lo (u 0) or hi (u 1) exactly"]
  M{"scale is log?"}
  ML["v = exp(log lo + u x (log hi - log lo))"]
  MN["v = lo + u x (hi - lo)"]
  RD["Round to an integer, or to 12 significant digits"]
  CL["out[gene] = v clamped to the bounds"]
  V{"validateOverrides accepts out?"}
  R["Return out: only the genes differ from the fixed block"]
  E["Throw: decoded vector is invalid"]
  S --> C --> O --> L
  L -- "yes" --> U --> D0
  D0 -- "yes" --> B --> RD
  D0 -- "no" --> M
  M -- "log" --> ML --> RD
  M -- "linear" --> MN --> RD
  RD --> CL --> L
  L -- "no" --> V
  V -- "no" --> E
  V -- "yes" --> R
  Q1[["DEF-001: defender space and base vector"]]
  R -.->|"DEF-001<br/>Scenario: Three genes, base held"| Q1
  R -.->|"DEF-001<br/>Scenario: Centre is the base"| Q1
```

## `encode` (tune/space.ts)

```mermaid
flowchart TD
  S(["encode(space, overrides)"])
  L{"Next gene?"}
  H{"Gene present in overrides?"}
  RV["raw = override value"]
  RD["raw = DEFAULT_PARAMS2 value of the gene (not the base value)"]
  F{"raw is a finite number?"}
  E["Throw: gene needs a finite number"]
  CL["v = raw clamped to the bounds"]
  M{"scale is log?"}
  UL["u = (log v - log lo) / (log hi - log lo)"]
  UN["u = (v - lo) / (hi - lo)"]
  PT["coordinate = u clamped to 0..1"]
  R["Return the point of the unit cube"]
  S --> L
  L -- "yes" --> H
  H -- "yes" --> RV --> F
  H -- "no" --> RD --> F
  F -- "no" --> E
  F -- "yes" --> CL --> M
  M -- "log" --> UL --> PT --> L
  M -- "linear" --> UN --> PT
  L -- "no" --> R
  Q1[["DEF-001: defender space and base vector"]]
  R -.->|"DEF-001<br/>Scenario: Centre is the base"| Q1
```

## `evaluateGeneration` (tune/evaluate.ts)

```mermaid
flowchart TD
  S(["evaluateGeneration(candidates, gen, cfg, outDir)"])
  H["hashes = vectorHash of every candidate (invalid overrides throw here)"]
  U["Unique candidates by hash, one spec each"]
  X["For each opponent: expandGauntlet with the opponent role, 8 plain seeds and mirrors, seeds cfg.seedPrefix(gen)-k"]
  RL{"Opponent role?"}
  RA["Candidate is the scenario defender, opponent is its attacker"]
  RD["Candidate is the scenario attacker, opponent is its defender (Stage A)"]
  CK{"Queued games per group equal gamesPerScenario?"}
  CE["Throw: unsupported pair would shrink the denominator"]
  RS["Read records already on disk (resumed generation) and stored diagnostics"]
  PL["runTasks plays the missing games, onRecord stores winner and swallowed-error counts"]
  FL{"Any game failed, crashed or timed out?"}
  FLOG["Log failed games. They stay in the denominator without a win"]
  SC["For each scenario and opponent: tallyGauntlet wins and games, value += weight x wins / games"]
  DG["Sum dispatchErrors and outcomeThrows of the candidate games"]
  FG{"Any swallowed planner or fire-outcome error?"}
  OM1["objective = -1, flagged = true, logged"]
  OM2["objective = sum of scenario values / number of training scenarios"]
  R["Return one CandidateResult per input candidate, copied for duplicates"]
  S --> H --> U --> X --> RL
  RL -- "attacker" --> RA --> CK
  RL -- "defender" --> RD --> CK
  CK -- "no" --> CE
  CK -- "yes" --> RS --> PL --> FL
  FL -- "yes" --> FLOG --> SC
  FL -- "no" --> SC
  SC --> DG --> FG
  FG -- "yes" --> OM1 --> R
  FG -- "no" --> OM2 --> R
  Q2[["DEF-002: defender objective"]]
  RA -.->|"DEF-002<br/>Scenario: Candidate seated as defender"| Q2
  SC -.->|"DEF-002<br/>Scenario: Wins count the defender"| Q2
  FLOG -.->|"DEF-002<br/>Scenario: Failed game is a loss"| Q2
  OM1 -.->|"DEF-002<br/>Scenario: Flagged candidate"| Q2
```

## `aggregateCalibration` (tune/calibrate.ts)

```mermaid
flowchart TD
  S(["aggregateCalibration(input)"])
  E{"repeats is empty?"}
  EX["Throw: no repeats to aggregate"]
  SD["objectives of the repeats, sample SD (null for fewer than two)"]
  AG["Mean wall seconds, core-seconds, efficiency, per-scenario win rate and SD, binomial model SD"]
  PJ["Projection: multiplier (sd / 0.02) squared, games per scenario for the target, rounded up to even"]
  F1{"Any repeat flagged (objective -1)?"}
  F1R["reason: flagged repeats, the SD is not a noise figure"]
  F2{"Fewer than 5 repeats?"}
  F2R["reason: TUN-005 needs 5 repeats"]
  F3{"SD above 0.03?"}
  F3R["reason: SD above the gate"]
  GP{"No reason collected?"}
  PASS["gate.pass = true, reason null"]
  FAIL["gate.pass = false, reasons joined"]
  CE["campaigns: generations x popSize x mean wall per candidate, in hours (estimate only)"]
  R["Return the aggregate with gate, campaigns, projection and probe"]
  S --> E
  E -- "yes" --> EX
  E -- "no" --> SD --> AG --> PJ --> F1
  F1 -- "yes" --> F1R --> F2
  F1 -- "no" --> F2
  F2 -- "yes" --> F2R --> F3
  F2 -- "no" --> F3
  F3 -- "yes" --> F3R --> GP
  F3 -- "no" --> GP
  GP -- "yes" --> PASS --> CE
  GP -- "no" --> FAIL --> CE
  CE --> R
  Q3[["DEF-003: campaign, calibration gate and stopping"]]
  FAIL -.->|"DEF-003<br/>Scenario: Gate on noise"| Q3
  PROJ["Games per scenario for the target SD (the calibration may change games per scenario)"]
  PJ --> PROJ
  PROJ -.->|"DEF-003"| Q3
```

## `runCalibration` (tune/calibrateRun.ts)

```mermaid
flowchart TD
  S(["runCalibration(opts, deps)"])
  R1{"repeats is a positive integer?"}
  E1["Throw: repeats must be a positive integer"]
  SB{"opts.scenarios given?"}
  SBE{"Every scenario is in the training list and the list is non-empty?"}
  E2["Throw: scenario not in the training list (never a held-out one)"]
  SBA["cfg.train = the subset"]
  GM{"opts.games given?"}
  GME{"One value per opponent?"}
  E3["Throw: games needs one value per opponent"]
  GMA["gamesPerScenario replaced per opponent"]
  V["defaultVector = decode(encode(space, empty)), probeVector = decode(encode(space, ALL_IN_PROBE))"]
  DR{"Any output subdirectory already holds game records?"}
  E4["Throw: calibration needs fresh games, use a new --out"]
  LP["For k in 0..repeats-1: measure default vector under seed prefix tag k, one after the other"]
  PR["measure the ALL_IN probe once under seed prefix tag P"]
  AG["aggregateCalibration(repeats, probe, ...)"]
  W["Write calibration.json, return the result"]
  S --> R1
  R1 -- "no" --> E1
  R1 -- "yes" --> SB
  SB -- "yes" --> SBE
  SBE -- "no" --> E2
  SBE -- "yes" --> SBA --> GM
  SB -- "no" --> GM
  GM -- "yes" --> GME
  GME -- "no" --> E3
  GME -- "yes" --> GMA --> V
  GM -- "no" --> V
  V --> DR
  DR -- "yes" --> E4
  DR -- "no" --> LP --> PR --> AG --> W
  Q3[["DEF-003: campaign, calibration gate and stopping"]]
  LP -.->|"DEF-003<br/>Scenario: Gate on noise"| Q3
  SBA -.->|"DEF-003"| Q3
  GMA -.->|"DEF-003"| Q3
```

## `stopReason` (tune/run.ts)

```mermaid
flowchart TD
  S(["stopReason(history, opts)"])
  E{"History is empty?"}
  N0(["Return null"])
  FS{"Failed games above 5 percent of all games so far?"}
  RF(["Return reason: failed games exceed 5 percent"])
  CV["curve = best objective after each generation"]
  PW{"At least 9 generations done?"}
  PG{"Gain of the best objective over the last 8 generations below 0.01?"}
  RP(["Return reason: plateau"])
  BD{"Generations done reach the budget (12 for Stage B)?"}
  RB(["Return reason: budget"])
  N1(["Return null: go on"])
  S --> E
  E -- "yes" --> N0
  E -- "no" --> FS
  FS -- "yes" --> RF
  FS -- "no" --> CV --> PW
  PW -- "yes" --> PG
  PW -- "no" --> BD
  PG -- "yes" --> RP
  PG -- "no" --> BD
  BD -- "yes" --> RB
  BD -- "no" --> N1
  Q3[["DEF-003: campaign, calibration gate and stopping"]]
  RP -.->|"DEF-003<br/>Scenario: Plateau"| Q3
  RB -.->|"DEF-003"| Q3
  RF -.->|"DEF-003"| Q3
```

## `runTune` (tune/run.ts)

```mermaid
flowchart TD
  S(["runTune(opts, deps)"])
  V{"generations is a positive integer and popSize at least 2?"}
  EV["Throw: invalid generations or popSize"]
  RS{"opts.resume?"}
  RE["Read state.json, refuse a different space, config, seed, popSize, sigma0 or engine commit, cut history back to the state"]
  FN{"State already has a stop reason?"}
  FNR(["Complete best.json, run.json, MLflow, return alreadyFinished"])
  NW{"state.json or history.jsonl already exist?"}
  NWE["Throw: use --resume or a new --out"]
  CM["New CmaEs(x0 = encode(space, empty)), write empty history and initial state"]
  PV["Write run.json provenance, start local MLflow (never fatal)"]
  RR["reason = stopReason(history)"]
  LP{"reason is null?"}
  AK["points = es.ask()"]
  G0{"Generation 0?"}
  PB["Slot 0 = encode(space, empty), slot 1 = encode(space, ALL_IN_PROBE), tagged default and all-in probes"]
  DC["params = decode(space, each point)"]
  EVL["deps.evaluate: evaluateGeneration with the Stage B config"]
  CHK{"Result count, hash and finite objective match?"}
  CE["Throw: evaluator result mismatch"]
  TL["es.tell(objectives), a flagged -1 is part of the update"]
  CMT["Append history lines, then write state.json atomically with the covered line count"]
  ST["statOf: best, mean, median, worst, sigma, failed, flagged, flat = flatCells(entries)"]
  FC{"Fewer than two candidates?"}
  FC0["flat = 0"]
  FCN["flat = scenarios where every candidate has the same wins"]
  RR2["reason = stopReason(history); write state, best.json; log generation; MLflow metrics"]
  FIN(["Write stop reason to state and run.json, finish MLflow, return best"])
  S --> V
  V -- "no" --> EV
  V -- "yes" --> RS
  RS -- "yes" --> RE --> FN
  FN -- "yes" --> FNR
  FN -- "no" --> PV
  RS -- "no" --> NW
  NW -- "yes" --> NWE
  NW -- "no" --> CM --> PV
  PV --> RR --> LP
  LP -- "yes" --> AK --> G0
  G0 -- "yes" --> PB --> DC
  G0 -- "no" --> DC
  DC --> EVL --> CHK
  CHK -- "no" --> CE
  CHK -- "yes" --> TL --> CMT --> ST --> FC
  FC -- "yes" --> FC0 --> RR2
  FC -- "no" --> FCN --> RR2
  RR2 --> LP
  LP -- "no" --> FIN
  Q2[["DEF-002: defender objective"]]
  Q3[["DEF-003: campaign, calibration gate and stopping"]]
  FCN -.->|"DEF-002<br/>Scenario: Flat cells reported"| Q2
  TL -.->|"DEF-002<br/>Scenario: Flagged candidate (history keeps flagged and -1)"| Q2
  CM -.->|"DEF-003<br/>CMA-ES without new search code"| Q3
  PB -.->|"DEF-003<br/>first population probes"| Q3
  RR -.->|"DEF-003<br/>Scenario: Plateau (see stopReason)"| Q3
```

## `checkNeutrality` (tune/neutrality.ts)

```mermaid
flowchart TD
  S(["checkNeutrality(vectorGames, baseGames)"])
  IB["indexGames(base): a game listed twice throws"]
  IV["indexGames(vector): a game listed twice throws"]
  L1{"Next vector game?"}
  B1{"Base has the same scenario, seed and mirror?"}
  M1["difference: fields missing, vector only"]
  W1{"Winner differs?"}
  FW["fields += winner"]
  A1{"Action count differs?"}
  FA["fields += actions"]
  PD{"Any field differs?"}
  D1["difference recorded with scenario and seed"]
  L2{"Next base game?"}
  B2{"Vector has it?"}
  M2["difference: fields missing, base only"]
  RS{"At least one game and no differences?"}
  PASS(["Return pass = true"])
  FAIL(["Return pass = false with the list of differences"])
  S --> IB --> IV --> L1
  L1 -- "yes" --> B1
  B1 -- "no" --> M1 --> L1
  B1 -- "yes" --> W1
  W1 -- "yes" --> FW --> A1
  W1 -- "no" --> A1
  A1 -- "yes" --> FA --> PD
  A1 -- "no" --> PD
  PD -- "yes" --> D1 --> L1
  PD -- "no" --> L1
  L1 -- "no" --> L2
  L2 -- "yes" --> B2
  B2 -- "no" --> M2 --> L2
  B2 -- "yes" --> L2
  L2 -- "no" --> RS
  RS -- "yes" --> PASS
  RS -- "no" --> FAIL
  Q4[["DEF-004: attacker-seat neutrality"]]
  PASS -.->|"DEF-004<br/>Scenario: Identical attacker play"| Q4
  D1 -.->|"DEF-004<br/>Scenario: A difference fails"| Q4
  FAIL -.->|"DEF-004<br/>Scenario: A difference fails"| Q4
```

## `buildPlan` (validate/plan.ts)

```mermaid
flowchart TD
  S(["buildPlan(opts)"])
  SP["assertSeedPrefix: a prefix that starts like tune, cal, gate, scal, sval, arena or d plus digit throws"]
  MD{"mode is defender?"}
  DP{"Prefix equals val (Stage A), or no strong attacker spec?"}
  DPE["Throw: use another prefix (valb), strong attacker needed"]
  AD["defenderArmDefs: W1 vs default H2 attacker 20 seeds, W2 vs stronger attacker 10, W3 canaries 10, W4 held-out 25, W5 attacker seat plain 10, W6 vs random 10"]
  AA["armDefs: Stage A arms V1-V6 with Stage A seeds and roles"]
  BT["bots = default heuristic2 plus each distinct candidate"]
  EX["expandGauntlet per bot and arm with the arm role and seeds"]
  CT{"Games equal scenarios x seeds x mirror factor?"}
  CE["Throw: a bot does not support its side"]
  UQ["Unique games by bots, scenario, seed and mirror: games two arms share are listed once, long scenarios first"]
  ES["Core-second estimates: calibration rate and survey rate"]
  R(["Return the plan"])
  FP["formatPlan: games per arm and bot, total, core-seconds, plays nothing (used by arena validate --plan)"]
  S --> SP --> MD
  MD -- "yes" --> DP
  DP -- "yes" --> DPE
  DP -- "no" --> AD --> BT
  MD -- "no" --> AA --> BT
  BT --> EX --> CT
  CT -- "no" --> CE
  CT -- "yes" --> UQ --> ES --> R
  R -.-> FP
  Q5[["DEF-005: defender acceptance validation"]]
  Q6[["DEF-006: validation tooling mode"]]
  AD -.->|"DEF-005<br/>fresh valb seeds, W1-W6 sizes"| Q5
  AD -.->|"DEF-006<br/>Scenario: Defender plan"| Q6
  AA -.->|"DEF-006<br/>Scenario: Default mode unchanged"| Q6
  UQ -.->|"DEF-006<br/>games shared between arms"| Q6
  FP -.->|"DEF-006<br/>Scenario: Defender plan"| Q6
  AD -.->|"DEF-004<br/>W5 attacker-seat games, prefix valb"| Q4[["DEF-004: attacker-seat neutrality"]]
```

## `verdictW1` (validate/verdicts.ts)

```mermaid
flowchart TD
  S(["verdictW1(paired stats, own casualty VP)"])
  N{"Fewer than 1000 games?"}
  RN(["Return insufficient data"])
  M{"Casualty VP unmeasured in either arm?"}
  RM(["Return insufficient data"])
  G{"Gain below 0.03?"}
  GP["problem: gain below 0.03"]
  C{"Paired 95 percent interval lower end above 0?"}
  CP["problem: interval does not lie above 0"]
  V{"Own casualty VP more than 10 percent above the base?"}
  VP["problem: casualty VP worsened"]
  AN{"Any problem?"}
  FAIL(["Return fail with reasons"])
  PASS(["Return pass"])
  S --> N
  N -- "yes" --> RN
  N -- "no" --> M
  M -- "yes" --> RM
  M -- "no" --> G
  G -- "yes" --> GP --> C
  G -- "no" --> C
  C -- "no" --> CP --> V
  C -- "yes" --> V
  V -- "yes" --> VP --> AN
  V -- "no" --> AN
  AN -- "yes" --> FAIL
  AN -- "no" --> PASS
  Q5[["DEF-005: defender acceptance validation"]]
  PASS -.->|"DEF-005<br/>Scenario: Accept"| Q5
  FAIL -.->|"DEF-005<br/>W1 threshold failed"| Q5
```

## `verdictW5` (validate/verdicts.ts)

```mermaid
flowchart TD
  S(["verdictW5(pair)"])
  FI["failedIds = games without a record in either arm, plus games the base left capped"]
  CN["checkNeutrality on the games that were played in both arms"]
  D{"Any difference in winner or action count?"}
  FAIL(["Return fail, up to 5 differences named by scenario, seed, mirror and field"])
  F{"Any game without a record or capped in the base?"}
  INS1(["Return insufficient data: check unproven"])
  N{"Fewer than 250 games?"}
  INS2(["Return insufficient data: too few games"])
  PASS(["Return pass: winner and action count of the base"])
  S --> FI --> CN --> D
  D -- "yes" --> FAIL
  D -- "no" --> F
  F -- "yes" --> INS1
  F -- "no" --> N
  N -- "yes" --> INS2
  N -- "no" --> PASS
  Q4[["DEF-004: attacker-seat neutrality"]]
  Q5[["DEF-005: defender acceptance validation"]]
  PASS -.->|"DEF-004<br/>Scenario: Identical attacker play"| Q4
  FAIL -.->|"DEF-004<br/>Scenario: A difference fails"| Q4
  PASS -.->|"DEF-005<br/>W5 passes"| Q5
  INS1 -.->|"DEF-005<br/>Scenario: Insufficient data"| Q5
```

## `evaluateDefenderCandidate` (validate/verdicts.ts)

```mermaid
flowchart TD
  S(["evaluateDefenderCandidate(evidence, opts)"])
  PR["paired(): match every candidate game with the base game of the same scenario, seed and mirror, bootstrap the paired difference"]
  W1["w1 = verdictW1: gain 0.03, interval above 0, casualty VP within 10 percent"]
  W2["w2 = verdictV2: defender vs stronger attacker drops by more than 0.02 fails, fewer than 500 games insufficient"]
  W3["w3 = verdictV3: on any defender canary the vector wins more than 2 fewer of 20 games than the base fails"]
  W4["w4 = verdictV4: held-out scenarios below the base fail, fewer than 200 games insufficient"]
  W5["w5 = verdictW5: attacker-seat neutrality"]
  W6["w6 = verdictV6: any swallowed error or capped candidate game fails, drop above 0.03 vs random fails"]
  CP["completeness: failed or capped games of the base, failed games of the candidate"]
  OV["overallVerdict: any fail is rejected, all six pass is accepted, else insufficient data"]
  AC{"Checked verdict is accepted but the games are incomplete?"}
  INS(["verdict = insufficient data (rerun the same --out)"])
  KEEP(["verdict = checked verdict"])
  R["Return W1-W6, completeness, verdict, accepted flag"]
  S --> PR --> W1 --> W2 --> W3 --> W4 --> W5 --> W6 --> CP --> OV --> AC
  AC -- "yes" --> INS --> R
  AC -- "no" --> KEEP --> R
  Q4[["DEF-004: attacker-seat neutrality"]]
  Q5[["DEF-005: defender acceptance validation"]]
  W3 -.->|"DEF-005<br/>Scenario: Reject on a canary"| Q5
  KEEP -.->|"DEF-005<br/>Scenario: Accept (all six pass, report names vector and hash)"| Q5
  INS -.->|"DEF-005<br/>Scenario: Insufficient data"| Q5
  OV -.->|"DEF-005<br/>no vector passes: no accepted improvement"| Q5
  W5 -.->|"DEF-004<br/>W5 runs the neutrality check"| Q4
```

## Known gaps

- DEF-007 (frozen engine and delivery): not applicable to this capability's outcome. No candidate was accepted (the Stage B validation
  verdict is "no accepted improvement"), so nothing was delivered: there is no `heuristic2-t2` registry bot, no registry or vector
  constant change and no leaderboard re-run, and this repository has no code path for it. The only DEF-007 behaviour with code is the
  engine pin: `runTune`'s `checkIdentity` refuses a resume on a different engine commit, and `runValidation` / `checkEnginePin`
  (`validate/run.ts`, not diagrammed) refuses an engine that is not the clean campaign pin. The "Tuned defender bot identity" and
  "No logic edits" scenarios have no code to diagram.
- `loadSpace` (DEF-001): the three-gene set, the bounds and `pDefKeepAchieved` = 1 are enforced only by the content of
  `experiments/tune/stageB.space.json`, not by code. `loadSpace` rejects every key other than `genes` and `fixed`, so the space file
  cannot record the base hash as DEF-001 states; the hash is in `experiments/tune/stageB.base.json` and nothing in the code checks it
  against the `fixed` block.
- `encode` / `runTune` / `runCalibration` (DEF-001, DEF-003): a gene missing from the overrides encodes to the default vector's value,
  not the base vector's. `encode(space, {})` (the CMA start, the generation 0 probe in slot 0 and the calibration vector) is the
  base only while the base's three genes equal the defaults, which holds for the committed base (`"base": "default"`) and would not
  hold after a Stage A vector is accepted. No scenario covers a base that differs from the default.
- `runTune` / `runCalibration` (DEF-003): the spec replaces the default and `ALL_IN` probes of the first population by the base vector.
  The code still tags slot 1 as the `all-in` probe, and `ALL_IN_PROBE` names no gene of the defender space, so that slot encodes to the
  same point as slot 0 (the evaluator plays the vector once, by hash, and the history holds two lines for it). `runCalibration` also
  still plays the `ALL_IN` probe once, which DEF-003 says is not repeated. No scenario covers either branch.
- `aggregateCalibration` / `runCalibration` (DEF-003): the gate result and the campaign wall-time estimate are computed and printed
  (exit code 0 even when the gate fails), but nothing in code stops `runTune` from starting after a failed gate and nothing
  compares the estimate with the 5-hour cap; both are procedural. The gate also fails on a flagged repeat and on fewer than 5
  repeats, which DEF-003 does not state. `Scenario: Gate on noise` therefore covers only the SD rule.
- `evaluateGeneration` (DEF-002): the integrity check that refuses a generation whose queued games differ from `gamesPerScenario`
  (an unsupported pair), the by-hash de-duplication of equal candidates and the resume from stored records and diagnostics have
  no DEF-002 scenario.
- `runTune` (DEF-003): the resume protocol, identity check, atomic state commit and MLflow branches are specified by TUN-004 of the
  Stage A capability, not by this spec, and the stop rule on more than 5 percent failed games (`stopReason`) is only inherited by
  reference to TUN-006; DEF-003 has a scenario for the plateau only.
- `checkNeutrality` (DEF-004): the `missing` difference (a game present in only one arm), the throw on a game listed twice in one arm
  and the rule that an empty sample does not pass have no scenario. The minimum of 250 games is not enforced here but in `verdictW5`.
- `verdictW5` (DEF-004, DEF-005): games without a record, or capped in the base, are removed from the comparison and make the check
  "insufficient data" unless a difference was already found, so a difference fails even when other games are incomplete. The spec states
  neither rule.
- `evaluateDefenderCandidate` (DEF-005): when the base has a failed or capped game, the verdict is "insufficient data" only if every
  check passed; a vector that fails a check stays "rejected". DEF-005 says "insufficient data" for a vector "with any failed or capped
  game of the base", which reads as unconditional. W2, W3, W4 and W6 reuse the Stage A functions `verdictV2`, `verdictV3`, `verdictV4`
  and `verdictV6` (not diagrammed separately here), including the Stage A rule that a swallowed error or a capped game of the vector in
  any arm fails W6, even on fewer than 500 games.
- `buildPlan` (DEF-006): the reserved seed-prefix refusal (`tune`, `cal`, `gate`, `scal`, `sval`, `arena`, `d<digits>`), the refusal of
  the Stage A prefix `val` in defender mode, the throw on an arm with fewer games than planned and the two core-second estimate formulas
  have no DEF-006 scenario. The `--plan` path itself is in `cmdValidate` (`cli.ts`) and `formatPlan`, which are not diagrammed.

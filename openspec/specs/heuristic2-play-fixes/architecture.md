# heuristic2-play-fixes — Code Paths

Diagrams of the code behind `spec.md`, annotated with the requirement IDs and scenarios that cover each path. One diagram per function.

- Fork (`open-asl`, pin `541194a`), `packages/bots/src/heuristic2/`: `move.ts` (`sceneOf`, `chooseCc`), `plan.ts` (`goalHexesFor`, `losFpRangeOf`, `losFpDemand`), `defend.ts` (`defendAssignments`), `fire.ts` (`cannotAffectVehicle`, `targetOutcomes`, `targetsValue`, `scoreFire2`), `params.ts` (`mergeParams2`), `index.ts` (`heuristic2PlayFixesBot`).
- RL repo, `packages/arena/src/`: `validate/fixes-verdicts.ts` (`evaluateFixesCandidate`, `decideFixes`), `matrixReport.ts` (`buildMatrix`).

A fix that is off (flag 0) takes the "as before" branch of every function below (FIX-007); that branch is drawn but only annotated where a scenario names it.

## `sceneOf` (move.ts)

```mermaid
flowchart TD
    S(["sceneOf(ctx)"]) --> E["enemies = enemyStacks(...)"]
    E --> L{"next own piece on a hex,<br/>with a stack hex?"}
    L -- "no more pieces" --> R(["return enemies, enemyAt, ownAt"])
    L -- "not own / not on a hex / no stack" --> L
    L -- "yes" --> V{"fixVehicleInTarget = 1<br/>and the piece is a vehicle?"}
    V -- "yes" --> SKIP["skip: a vehicle does not hold the hex"]
    SKIP --> L
    V -- "no" --> ADD["ownAt.add(hex)"]
    ADD --> L
    SKIP -.->|"FIX-001<br/>Scenario: Tank alone in the target building"| Q1[["FIX-001"]]
    ADD -.->|"FIX-001<br/>Scenario: Infantry already holds the building"| Q1
    V -. "flag 0: as before" .-> ADD
```

## `goalHexesFor` (plan.ts), `losFp` branch

```mermaid
flowchart TD
    S(["goalHexesFor(env, side, leaf, p, range?)"]) --> C{"leaf.verb"}
    C -- "control, exit, clear, presence, guns,<br/>vpTally, together, afv, killCvp, fallback" --> O["other verbs: unchanged"]
    C -- "losFp" --> F{"fixLosFp = 1<br/>and range given?"}
    F -- "yes" --> R1["losFpHexes(area, range): the stack's normal range"]
    F -- "no" --> R6["losFpHexes(area, 6): LOS_FP_RANGE"]
    R1 --> RET(["hexes within range, outside the area,<br/>with a clear LOS to an area hex"])
    R6 --> RET
    O --> RET
    R1 -.->|"FIX-002<br/>Scenario: Goal hexes within normal range"| Q2[["FIX-002"]]
    R6 -. "also the defender's attackerGoals<br/>(always range 6)" .-> RET
```

## `losFpRangeOf` (plan.ts)

```mermaid
flowchart TD
    S(["losFpRangeOf(env, side, leaf, s, p)"]) --> A{"fixLosFp = 1<br/>and leaf.verb = losFp?"}
    A -- "no" --> U(["undefined: one goal-hex set for everybody"])
    A -- "yes" --> B{"a stack given?"}
    B -- "yes" --> R(["stackRange(s)"])
    B -- "no: the union of the plan" --> L(["longestRange: the longest normal range<br/>of the side's unbroken stacks"])
    R -.->|"FIX-002<br/>Scenario: Goal hexes within normal range"| Q2[["FIX-002"]]
    L -.->|"FIX-002<br/>Scenario: Goal hexes within normal range"| Q2
```

## `losFpDemand` (plan.ts)

```mermaid
flowchart TD
    S(["losFpDemand(stacks, leaf, p)"]) --> M["missing = required - current<br/>(0 when required is null)"]
    M --> N{"missing <= 0?"}
    N -- "yes" --> Z(["0: nothing missing, or hidden requirement"])
    N -- "no" --> F["fps = fp of unbroken stacks with fp > 0"]
    F --> E{"fps empty?"}
    E -- "yes" --> P(["pMinDemand"])
    E -- "no" --> D["mean = average fp<br/>demand = ceil(missing / mean)"]
    D --> CL(["max(pMinDemand, min(count of fps, demand))"])
    CL -.->|"FIX-002<br/>Scenario: Demand follows the missing firepower"| Q2[["FIX-002"]]
```

## `chooseCc` (move.ts)

```mermaid
flowchart TD
    S(["chooseCc(ctx, plan, legal)"]) --> D["decls = legal cc.declare"]
    D --> N{"decls empty?"}
    N -- "yes" --> NUL(["null"])
    N -- "no" --> NONE["none = the declaration without attacks"]
    NONE --> EV["everyone = fixCcAttack = 1"]
    EV --> G{"not everyone and<br/>(no CC hex or hex not a plan goal hex)?"}
    G -- "yes" --> RN(["none: no attack"])
    G -- "no" --> LOOP["best = the declaration with the most attackers,<br/>all of them MANEUVER (plan.byUnit role)"]
    LOOP --> B{"best null and everyone?"}
    B -- "yes" --> FIRST["best = first declaration with attacks"]
    B -- "no" --> OUT
    FIRST --> OUT(["best, else none"])
    FIRST -.->|"FIX-005<br/>Scenario: Holding unit in Melee"| Q5[["FIX-005"]]
    RN -.->|"FIX-005<br/>Scenario: Holding unit in Melee (flag 0)"| Q5
    OUT -.->|"FIX-005<br/>Scenario: Unit that may not attack"| Q5
```

## `defendAssignments` (defend.ts), `clear` posture

```mermaid
flowchart TD
    S(["defendAssignments(...)"]) --> A["areaHexes = area of the leaves,<br/>only when posture = clear, fixClearPosture = 1<br/>and EVERY active leaf has verb clear"]
    A --> AP{"areaHexes not empty?"}
    AP -- "no, posture clear" --> IP(["every stack inPlace, goalHexes = attackerGoals,<br/>extraPenalty = wPreserve"])
    AP -- "no, other posture" --> OTH["counterattack / exit / hold as before"]
    AP -- "yes: areaPosture" --> HOLD["hold branch with goals = area hexes"]
    HOLD --> SUP["support role skipped:<br/>a stack outside walks in"]
    SUP --> PAIR["pairs (stack, free area hex) sorted by distance"]
    PAIR --> OK{"path reachable and<br/>threat(goal) - threat(here) <= stopThreshold?"}
    OK -- "yes" --> H["holdAt(stack, hex)"]
    OK -- "no" --> NEXT["next pair"]
    H --> RES(["posture hold, extraPenalty = wPreserve"])
    NEXT --> RES
    IP -.->|"FIX-006<br/>Scenario: Armour-lead condition"| Q6[["FIX-006"]]
    H -.->|"FIX-006<br/>Scenario: Reinforcements outside the area"| Q6
    OTH -.->|"FIX-006<br/>Scenario: Armour-lead condition"| Q6
```

## `cannotAffectVehicle` (fire.ts)

```mermaid
flowchart TD
    S(["cannotAffectVehicle(env, attack, decl, unit)"]) --> P{"piece unknown, decl.vsVehicle set,<br/>or unknown counter def?"}
    P -- "yes" --> F1(["false: keeps its score"])
    P -- "no" --> V{"not a vehicle def, or a wreck?"}
    V -- "yes" --> F2(["false"])
    V -- "no" --> CE{"crew exposed (isCe)?"}
    CE -- "yes" --> F3(["false: the crew takes the result"])
    CE -- "no" --> OT{"otExposedParts non-empty<br/>(open-topped, fired on from its own hex)?"}
    OT -- "yes" --> F4(["false"])
    OT -- "no" --> T(["true: Buttoned Up, no effect"])
    T -.->|"FIX-004<br/>Scenario: Rifle fire at a tank"| Q4[["FIX-004"]]
    F1 -.->|"FIX-004<br/>Scenario: Ordnance at a tank (vsVehicle shots are never judged)"| Q4
```

## `targetOutcomes` (fire.ts)

```mermaid
flowchart TD
    S(["targetOutcomes(env, side, type, decl, p)"]) --> W["whole = attackFor(...)"]
    W --> NT{"no targets and no enemy stand-in?"}
    NT -- "yes" --> E1(["[]"])
    NT -- "no" --> LOS["keep the parts with a clear LOS"]
    LOS --> NP{"no part left?"}
    NP -- "yes" --> E2(["[]"])
    NP -- "no" --> COL["column = iftColumn(attack FP)"]
    COL --> NC{"column null?"}
    NC -- "yes" --> E3(["[]"])
    NC -- "no" --> FS{"fixSmallArmsVsVehicles = 1?"}
    FS -- "yes" --> FILT["targets = targets without cannotAffectVehicle"]
    FS -- "no" --> ALL["targets = all targets"]
    FILT --> EMPTY{"targets empty?"}
    ALL --> EMPTY
    EMPTY -- "yes" --> SI{"enemy stand-in present?"}
    SI -- "yes" --> R1(["one outcome at the Area Fire column, pStandInMorale"])
    SI -- "no" --> E4(["[]"])
    EMPTY -- "no" --> MAP["per target: outcome with its own DRM and morale<br/>own = fixOwnMeleeFire = 1 and the unit is the side's"]
    MAP --> R2(["TargetOutcome list"])
    FILT -.->|"FIX-004<br/>Scenario: Rifle fire at a tank"| Q4[["FIX-004"]]
    MAP -.->|"FIX-003<br/>Scenario: Only own units gain"| Q3[["FIX-003"]]
    R1 -.->|"FIX-003<br/>Scenario: Hex without own units (score unchanged)"| Q3
```

## `targetsValue` (fire.ts)

```mermaid
flowchart TD
    S(["targetsValue(targets, p)"]) --> O{"any target marked own?"}
    O -- "no" --> V1(["value(mean(outcomes)): as before"])
    O -- "yes" --> SUM["sum over targets: +value for an enemy,<br/>-value for an own unit<br/>weighted by wBreak, wPin, wKill"]
    SUM --> V2(["sum / number of all targets"])
    V1 -.->|"FIX-003<br/>Scenario: Hex without own units"| Q3[["FIX-003"]]
    V2 -.->|"FIX-003<br/>Scenario: Only own units gain"| Q3
```

## `scoreFire2` (fire.ts)

```mermaid
flowchart TD
    S(["scoreFire2(ctx, plan, a)"]) --> T{"a.type"}
    T -- "fire / defFire" --> TO["targets = targetOutcomes(...)<br/>(a throw counts in fireDiagnostics, targets = [])"]
    TO --> REL["rel = relevance(plan, hex, enemies)"]
    REL --> OFF["offPlan: own PFPh and a firer that is not SUPPORT or HOLD"]
    OFF --> SC["s = wFire * rel * targetsValue - (offPlan ? wFireOpportunity : 0)"]
    SC --> FIN{"s finite?"}
    FIN -- "yes" --> R1(["s"])
    FIN -- "no" --> R0(["0"])
    T -- "fire.ordnance / defFire.ordnance" --> OR{"vehicle target (VTT or only a vehicle in the hex)?"}
    OR -- "yes" --> KILL["v = wKill * pAfvKillGivenHit: never touched by the fixes"]
    OR -- "no" --> PP{"enemy personnel in the target hex?"}
    PP -- "no" --> R0
    PP -- "yes" --> OWN["own personnel of a Melee hex added as own targets<br/>only with fixOwnMeleeFire = 1"]
    OWN --> VV["v = targetsValue(...)"]
    KILL --> SO["s = wFire * relevance * pHit * v"]
    VV --> SO
    SO --> FIN
    T -- "other" --> NUL(["null"])
    SC -.->|"FIX-003 / FIX-004<br/>Scenario: Only own units gain, Rifle fire at a tank"| Q3[["FIX-003 / FIX-004"]]
    KILL -.->|"FIX-004<br/>Scenario: Ordnance at a tank"| Q4[["FIX-004"]]
    OWN -.->|"FIX-003<br/>Scenario: Only own units gain"| Q3
```

## `mergeParams2` (params.ts)

```mermaid
flowchart TD
    S(["mergeParams2(over)"]) --> M["merged = DEFAULT_PARAMS2 (47 fields, six flags 0)"]
    M --> L{"next key of over"}
    L -- "none left" --> R(["merged"])
    L -- "key" --> K{"key unknown or value undefined?"}
    K -- "yes" --> L
    K -- "no" --> TY{"typeof value differs from the default's?"}
    TY -- "yes" --> L
    TY -- "no" --> FI{"number and not finite?"}
    FI -- "yes" --> L
    FI -- "no" --> SET["merged[key] = value"]
    SET --> L
    M -.->|"FIX-007<br/>Scenario: Identity with the flags off"| Q7[["FIX-007"]]
    SET -.->|"FIX-007<br/>Scenario: One flag at a time"| Q7
```

## `heuristic2PlayFixesBot` (index.ts)

```mermaid
flowchart TD
    S(["heuristic2PlayFixesBot = makeHeuristic2Bot(over, hooks, identity)"]) --> O["over = the six flags at 1"]
    O --> MP["params = mergeParams2(over)"]
    MP --> H["hash = paramsHash(params)"]
    H --> ID["identity: id heuristic2-f1, name Heuristic 2.4 (play fixes), version 2.4"]
    ID --> B(["BotRuntime: start() makes one Heuristic 2 policy per session"])
    ID -.->|"FIX-009<br/>Scenario: Registry order"| Q9[["FIX-009"]]
    MP -.->|"FIX-007<br/>Scenario: Stage B reference stays unfixed (heuristic2 keeps flags 0)"| Q7[["FIX-007"]]
```

## `evaluateFixesCandidate` (arena, `validate/fixes-verdicts.ts`)

```mermaid
flowchart TD
    S(["evaluateFixesCandidate(evidence, opts)"]) --> CH["f1..f5 = checkF1..checkF5<br/>(opts.flag selects the target clauses of a single flag)"]
    CH --> INC["incomplete = defaultFailed + defaultCapped + candidateFailed"]
    INC --> CAP{"cappedGames > 0 (a capped candidate game)?"}
    CAP -- "yes" --> REJ(["rejected"])
    CAP -- "no" --> CMP{"incomplete > 0?"}
    CMP -- "yes" --> INS(["insufficient data (rerun the same --out)"])
    CMP -- "no" --> FAIL{"any check failed?"}
    FAIL -- "yes" --> REJ
    FAIL -- "no" --> ALLP{"all five checks pass?"}
    ALLP -- "yes" --> ACC(["accepted"])
    ALLP -- "no: fewer games than required" --> INS
    REJ -.->|"FIX-008<br/>Scenario: Regression in a scenario / Capped candidate game"| Q8[["FIX-008"]]
    INS -.->|"FIX-008<br/>Scenario: Insufficient data"| Q8
    CH -.->|"FIX-008<br/>Scenario: Flag alone and its target"| Q8
```

## `decideFixes` (arena, `validate/fixes-verdicts.ts`)

```mermaid
flowchart TD
    S(["decideFixes(full, singles?)"]) --> A{"full.verdict"}
    A -- "accepted" --> ACC(["accepted: all six flags"])
    A -- "insufficient data" --> INS(["insufficient data: no fallback"])
    A -- "rejected" --> SG{"singles given?"}
    SG -- "no" --> FB(["fallback needed: validate each flag alone"])
    SG -- "yes" --> OPEN{"any single insufficient?"}
    OPEN -- "yes" --> INS2(["insufficient data"])
    OPEN -- "no" --> ANY{"any single accepted?"}
    ANY -- "no" --> NONE(["no accepted improvement"])
    ANY -- "yes" --> SUB(["accepted subset becomes heuristic2-f1"])
    ACC -.->|"FIX-009<br/>Scenario: Registry order"| Q9[["FIX-009"]]
    NONE -.->|"FIX-009<br/>Scenario: Nothing accepted"| Q9
    INS -.->|"FIX-008<br/>Scenario: Insufficient data"| Q8[["FIX-008"]]
    FB -.->|"FIX-008<br/>Scenario: Flag alone and its target"| Q8
```

## `buildMatrix` (arena, `matrixReport.ts`)

```mermaid
flowchart TD
    S(["buildMatrix(input, opts)"]) --> SC["keep records of the scenarios in scope; count the rest as ignored"]
    SC --> NR{"no played and no carried record?"}
    NR -- "yes" --> ERR(["throw: no records"])
    NR -- "no" --> MODE["assertSingleMode: one LOS mode, one rules version per scenario"]
    MODE --> BOTS["resolveBots: names by label aliases, one bot per name over several hashes"]
    BOTS --> DD["dedupe each of played, carried and previous by the logical game key; warn on repeats"]
    DD --> RP{"a carried game also played now?"}
    RP -- "yes" --> CMPR["replay check: same winner and number of actions?<br/>the played record counts"]
    RP -- "no" --> USED["keep the carried game (marked as carried over)"]
    CMPR --> MIS{"any different?"}
    MIS -- "yes" --> WM["warning: REPLAY MISMATCH"]
    MIS -- "no" --> CNT
    WM --> CNT["count cells: failed, capped, draws stay in the denominators"]
    USED --> CNT
    CNT --> PAD["pad the current matrix with empty cells up to the expected games"]
    PAD --> INC{"cells with fewer than expected games?"}
    INC -- "yes" --> WI["warning: INCOMPLETE, missing games count as failed"]
    INC -- "no" --> OV{"cells above the expected?"}
    WI --> OV
    OV -- "yes" --> WO["warning: OVER-FULL"]
    OV -- "no" --> PT
    WO --> PT["buildPassTable: attacker versus pass per scenario with the earlier numbers"]
    PT --> OUT(["MatrixData: cells with Wilson intervals, previous cells, pass table, warnings"])
    OUT -.->|"FIX-010<br/>Scenario: Matrix includes the new bots"| Q10[["FIX-010"]]
    CNT -.->|"FIX-010<br/>Scenario: Comparison with the previous matrix"| Q10
    USED -. "carried over marks" .-> Q10
```

## Known gaps

- `defendAssignments` / `areaHexOk` (a stack whose path does not reach a free area hex, or whose entry draws more fire than `stopThreshold`, is skipped and falls back to `inPlace` or `holdAt` the nearest goal) has no scenario in `spec.md`; the requirement text names the exposure rule, the scenarios do not test it.
- `defendAssignments` / a mix of `clear` and other verbs (for example `clear` with `afv`) keeps the old `clear` posture; only the pure `afv` condition has a scenario.
- `losFpDemand` / the branch "no unbroken stack with firepower" (returns `pMinDemand`) and the hidden-requirement branch (0) have no scenario.
- `goalHexesFor` / the defender's read of the attacker's goal hexes stays at range 6 even with `fixLosFp` 1; this is a ruling of the implementation, not a requirement or scenario.
- `chooseCc` / the "no declaration with attacks" fallback to `none` under `fixCcAttack` has no scenario of its own (only the broken-unit case).
- `mergeParams2` / the rejected-input branches (unknown key, wrong type, non-finite number) are not covered by a FIX-007 scenario.
- `decideFixes` / the "accepted subset" and the "some single flag still insufficient" outcomes have no scenario (FIX-008 and FIX-009 name only "no accepted improvement" and "insufficient data").
- `buildMatrix` / the replay check, the dedupe by logical game key, the single-mode refusal (mixed LOS or rules version) and the OVER-FULL warning are not in FIX-010; its scenarios name only the new bots and the comparison with the previous matrix.

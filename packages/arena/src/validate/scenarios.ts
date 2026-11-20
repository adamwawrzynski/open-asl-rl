import { HELD_OUT_SCENARIOS, TRAIN_SCENARIOS } from '../tune/config';

/**
 * The 25 rated scenarios of TUN-007 V1: the 27 playable Starter Kit scenarios minus `lma-5` and `sk-s32`, which is the 20
 * training scenarios, the long canary `sk-s28` and the 4 held-out scenarios.
 */
export const RATED_SCENARIOS: readonly string[] = [...TRAIN_SCENARIOS, 'sk-s28', ...HELD_OUT_SCENARIOS];

/**
 * The 16 canary scenarios of TUN-007 V3, pre-registered before any candidate was validated: the scenarios in which the
 * default Heuristic 2 as attacker already won 10 of 10 games against `pass` ("No headroom" list of the survey,
 * `open-asl/experiments/M1-r2b-survey.md`, section 4, 16 entries). A list derived again from a small sample of games is
 * not stable (10 games decide it), so it never replaces this one; V3 itself compares each candidate with the default on
 * the same fresh seeds.
 */
export const SURVEY_CANARIES: readonly string[] = [
  'demo-armor', 'demo-gun-line', 'demo-jungle', 'demo-pacific', 'lma-2', 'lma-6', 'lma-7', 'lma-8', 'lma-9',
  'sk-s8', 'sk-s17', 'sk-s18', 'sk-s19', 'sk-s29', 'sk-s34', 'sk-s36',
];

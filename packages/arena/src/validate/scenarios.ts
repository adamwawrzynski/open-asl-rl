import { HELD_OUT_SCENARIOS, TRAIN_SCENARIOS } from '../tune/config';

/**
 * The 25 rated scenarios of TUN-007 V1: the 27 playable Starter Kit scenarios minus `lma-5` and `sk-s32`, which is the 20
 * training scenarios, the long canary `sk-s28` and the 4 held-out scenarios.
 */
export const RATED_SCENARIOS: readonly string[] = [...TRAIN_SCENARIOS, 'sk-s28', ...HELD_OUT_SCENARIOS];

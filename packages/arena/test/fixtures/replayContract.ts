/**
 * The reading rules of the game's replay page, for the contract tests of `arena export`.
 *
 * A faithful copy of `toRecord` and `parseReplayFile` from `vendor/open-asl/apps/web/src/match/replayFile.ts` (fork
 * commit 2475c0e, the one pinned at bb6ec33), reduced to the types it needs. The fork's module itself cannot be
 * imported here: it pulls in the web app (`./scenarios`, `@asl/platform`) and `fflate`, none of which the harness
 * has. Differences, all on purpose:
 *  - gzip is read with `node:zlib` (`gunzipSync`, which reads concatenated members and, like the fork's streaming
 *    decoder, gives up at the first damaged one) instead of fflate;
 *  - `Action` and `GameResult` are loose types.
 * If the fork's parser changes, update this copy; the contract is documented in `vendor/open-asl/packages/bots/README.md`
 * ("Recorded game file contract").
 */
import { gunzipSync } from 'node:zlib';

export interface ReplayRecord {
  scenarioId: string;
  seed: string;
  mirror: boolean;
  los: 'grid' | 'pixel';
  rulesVersion: string;
  balance: string[];
  botNames: Record<string, string>;
  actions: { type: string }[];
  result: { winner: string | null; reason: string } | null;
  capped: boolean;
}

export interface ParsedReplayFile {
  records: ReplayRecord[];
  errors: string[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Why a parsed JSONL line is not a replayable record, or the record. */
export function toRecord(raw: unknown): ReplayRecord | string {
  if (!isObject(raw)) return 'not a JSON object';
  if (raw.v !== 1) return `unsupported version ${JSON.stringify(raw.v)}`;
  const { scenarioId, seed, mirror, los, rulesVersion, bots, actions, result, balance } = raw;
  if (typeof scenarioId !== 'string' || typeof seed !== 'string') return 'missing scenarioId or seed';
  if (typeof mirror !== 'boolean') return 'missing mirror';
  if (los !== 'grid' && los !== 'pixel') return 'los must be "grid" or "pixel"';
  if (typeof rulesVersion !== 'string') return 'missing rulesVersion';
  if (!Array.isArray(actions) || !actions.every((a) => isObject(a) && typeof a.type === 'string')) return 'missing or malformed actions';
  if (balance !== undefined && balance !== null && !(Array.isArray(balance) && balance.every((b) => typeof b === 'string'))) return 'balance must be a list of strings';
  const noResult = result === null || result === undefined;
  if (!noResult && (!isObject(result) || (result.winner !== null && typeof result.winner !== 'string') || typeof result.reason !== 'string')) return 'malformed result';
  const botNames: Record<string, string> = {};
  if (isObject(bots)) for (const [side, bot] of Object.entries(bots)) if (isObject(bot) && typeof bot.name === 'string') botNames[side] = bot.name;
  return {
    scenarioId,
    seed,
    mirror,
    los,
    rulesVersion,
    balance: Array.isArray(balance) ? (balance as string[]) : [],
    botNames,
    actions: actions as { type: string }[],
    result: noResult ? null : { winner: (result as Record<string, unknown>).winner as string | null, reason: (result as Record<string, unknown>).reason as string },
    capped: raw.capped === true,
  };
}

/** Reads a recorded-games file: JSON Lines, plain or gzipped (recognised by the `1f 8b` header). Never throws. */
export function parseReplayFile(bytes: Uint8Array): ParsedReplayFile {
  const records: ReplayRecord[] = [];
  const errors: string[] = [];
  let data = bytes;
  let gzipError: string | null = null;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      data = gunzipSync(bytes);
    } catch (e) {
      data = new Uint8Array(0);
      gzipError = `could not read the gzip file to its end (truncated or damaged): ${(e as Error).message}`;
      errors.push(gzipError);
    }
  }
  const lines = new TextDecoder().decode(data).split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && lines[last]!.trim() === '') last--;
  let any = false;
  lines.forEach((text, i) => {
    if (text.trim() === '') return;
    any = true;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      if (!(gzipError && i === last)) errors.push(`line ${i + 1}: not valid JSON${i === last ? ' (the file looks cut off)' : ''}`);
      return;
    }
    const rec = toRecord(raw);
    if (typeof rec === 'string') errors.push(`line ${i + 1}: ${rec}`);
    else records.push(rec);
  });
  if (!any && !gzipError) errors.push('empty file');
  return { records, errors };
}

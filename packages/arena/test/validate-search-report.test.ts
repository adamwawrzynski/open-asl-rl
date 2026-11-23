import { describe, expect, it } from 'vitest';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import { renderSearchReport } from '../src/validate/search-report';
import { evidenceOf, gamesOf, searchFileOf } from './fixtures/search-file';

describe('[SEA-004] the report: the accepted result', () => {
  const md = renderSearchReport(searchFileOf());

  it('[SEA-004] Accept: marks the bot accepted and names its configuration and its parameter hash', () => {
    expect(md).toMatch(/\*\*accepted: mcts2 at 32 simulations/);
    expect(md).toContain('mcts2+eyJzaW1zIjozMn0');
    expect(md).toContain('a1b2c3d4e5f6');
    expect(md).toMatch(/Accepted by the checks SV1 to SV5/);
    expect(md).not.toContain('no accepted improvement');
  });

  it('[SEA-004] lists the five checks with their numbers, thresholds, games and verdicts', () => {
    for (const id of ['SV1', 'SV2', 'SV3', 'SV4', 'SV5']) expect(md).toContain(`| ${id} `);
    expect(md).toMatch(/\| SV1[^\n]*gain \+0\.0700[^\n]*\[0\.0200[^\n]*\| 616 \| PASS \|/);
    expect(md).toMatch(/\| SV2[^\n]*above -0\.02[^\n]*\| 392 \| PASS \|/);
    expect(md).toMatch(/\| SV4[^\n]*above -0\.03[^\n]*\| 392 \| PASS \|/);
    expect(md).toMatch(/\| SV3[^\n]*at most 2[^\n]*PASS \|/);
    expect(md).toMatch(/\| SV5[^\n]*PASS \|/);
  });

  it('[SEA-004] Compute is reported: median and p90 core-seconds per game next to the win rate of every arm', () => {
    expect(md).toMatch(/\| Arm \| Bot \| Games \| Wins \| Win rate \| Median core-s \| p90 core-s \| Total core-s \|/);
    for (const arm of ['SV1', 'SV2', 'SV4']) for (const bot of ['default', 'mcts2']) expect(md).toMatch(new RegExp(`\\| ${arm} \\| ${bot} \\| \\d+ \\| \\d+ \\| 0\\.\\d{4} \\| \\d+\\.\\d \\| \\d+\\.\\d \\| \\d+`));
    expect(md).toMatch(/nearest-rank/);
    expect(md).toMatch(/Core-seconds per check, all bots: SV1 \d+, SV2 \d+, SV4 \d+/);
  });

  it('[SEA-004] has the SV1 table per scenario (44 games each) and the canary table with the first 20 games', () => {
    for (const s of SEARCH_SCENARIOS) expect(md).toMatch(new RegExp(`\\| ${s} \\| 44 \\|`));
    for (const c of searchCanaries()) expect(md).toMatch(new RegExp(`\\| ${c} \\| 20 \\|`));
    expect(md).toMatch(/Canary scenarios among the 14: demo-armor, lma-6/);
    expect(md).toMatch(/pre-registered survey/);
  });

  it('[SEA-004] has the exploratory curve with a note that it is reported only and never grants acceptance', () => {
    expect(md).toMatch(/## Exploratory curve/);
    expect(md).toMatch(/never (grant|part of)/i);
    expect(md).toMatch(/\| Bot \| Spec \| Games \| Win rate \| Gain over the default \| Median core-s \| p90 core-s \|/);
    for (const label of ['greedy2', 'mcts2@8', 'mcts2@128']) expect(md).toContain(`| ${label} |`);
    expect(md).toMatch(/196 games/);
  });

  it('[SEA-004] says the comparison with tuned Heuristic 2 was not possible when there is no heuristic2-t1', () => {
    expect(md).toMatch(/comparison with tuned Heuristic 2 was not possible/);
  });

  it('[SEA-004] states the protocol: seeds, plain and mirrored, grid LOS, 3000 steps, the watchdog, the pin, the bootstrap, the first-20 rule and the precedence', () => {
    expect(md).toMatch(/sval-0/);
    expect(md).toMatch(/plain and mirrored/);
    expect(md).toMatch(/grid/);
    expect(md).toMatch(/3000/);
    expect(md).toMatch(/1800000 ms/);
    expect(md).toContain('078a6ff674d93cf7109f9d547703fc45845ba19d');
    expect(md).toMatch(/pooled paired percentile bootstrap/);
    expect(md).toMatch(/first 20 games/);
    expect(md).toMatch(/insufficient data \(rerun the same --out\)/);
    expect(md).toMatch(/200 games.*196|196.*200/s);
  });

  it('[SEA-004] is deterministic: no clock, no random numbers', () => {
    expect(renderSearchReport(searchFileOf())).toBe(md);
  });
});

describe('[SEA-004] the report: no accepted improvement', () => {
  it('[SEA-004] a rejection says "no accepted improvement" with the numbers and names the failing check', () => {
    const md = renderSearchReport(searchFileOf({ table: { SV1: { diff: 0.03, lo: -0.01 } } }));
    expect(md).toContain('**no accepted improvement**');
    expect(md).toMatch(/\| SV1[^\n]*FAIL \|/);
    expect(md).toMatch(/gain \+0\.0300/);
    expect(md).not.toMatch(/Accepted by the checks/);
    expect(md).not.toMatch(/parameter hash a1b2c3d4e5f6\b[^\n]*accepted/);
    expect(md).toMatch(/heuristic2.*(registry|unchanged)|nothing is registered/i);
  });

  it('[SEA-004] Reject on a canary: the canary table names the scenario that lost more than 2 wins', () => {
    const canary = searchCanaries()[0]!;
    const e = evidenceOf({
      sv2: {
        def: gamesOf(14, () => true),
        cand: gamesOf(14, (s, k, m) => !(s === canary && 2 * k + (m ? 1 : 0) < 4)),
      },
    });
    const md = renderSearchReport(searchFileOf({ evidence: e }));
    expect(md).toContain('**no accepted improvement**');
    expect(md).toMatch(/\| SV3[^\n]*FAIL \|/);
    expect(md).toMatch(new RegExp(`\\| ${canary} \\| 20 \\| 16 \\| 20 \\| 4 \\| FAIL \\|`));
    expect(md).toMatch(/Canary scenarios that regress[^\n]*`demo-armor`/);
  });

  it('[SEA-004] insufficient data says to rerun the same --out and lists the failed games', () => {
    const md = renderSearchReport(
      searchFileOf({
        evidence: evidenceOf({ candidateFailed: 2 }),
        failures: [{ bot: 'mcts2', stage: 'primary', scenario: 'sk-s28', seed: 'sval-3', mirror: true, reason: 'timeout', error: 'no result within 1800000 ms' }],
      }),
    );
    expect(md).toContain('**insufficient data (rerun the same --out)**');
    expect(md).toMatch(/sk-s28[^\n]*sval-3[^\n]*timeout/);
    expect(md).toMatch(/Completeness/);
    expect(md).not.toMatch(/Accepted by the checks/);
  });
});

describe('[SEA-004] the report: heuristic2-t1 and the exploratory-only report', () => {
  it('[SEA-004] with heuristic2-t1 it shows the comparison with its interval and its arm in the tables', () => {
    const t1 = gamesOf(22, (_, k) => k % 10 < 4, 3);
    const md = renderSearchReport(searchFileOf({ evidence: evidenceOf({ t1 }) }));
    expect(md).toMatch(/the search bot exceeds heuristic2-t1/);
    expect(md).toMatch(/\| SV1 \| t1 \|/);
    expect(md).not.toMatch(/comparison with tuned Heuristic 2 was not possible/);
  });

  it('[SEA-004] the exploratory-only report has the curve and no verdict', () => {
    const md = renderSearchReport(searchFileOf({ exploratoryOnly: true }));
    expect(md).toMatch(/Exploratory curve/);
    expect(md).toMatch(/no acceptance is judged|primary validation was not part/i);
    expect(md).not.toMatch(/\| SV1 \|/);
    expect(md).not.toMatch(/Accepted by/);
  });

  it('[SEA-004] a file without a curve (the primary stage written before the exploratory one) says it is pending', () => {
    const md = renderSearchReport(searchFileOf({ curve: false }));
    expect(md).toMatch(/not played yet|pending/i);
  });
});

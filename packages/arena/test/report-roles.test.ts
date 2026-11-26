import { describe, expect, it } from 'vitest';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData, type LeaderboardOptions } from '../src/report';
import { fakeSeries } from './fixtures';

const STRENGTH: Record<string, number> = { pass: 0, random: 1, mid: 2, top: 3, late: 2 };
const skilled = (x: string, y: string): 'a' | 'b' => ((STRENGTH[x] ?? 0) >= (STRENGTH[y] ?? 0) ? 'a' : 'b');

function roundRobin(scenarioId: string, bots: string[], perCell = 20) {
  return bots.flatMap((x) =>
    bots
      .filter((y) => y !== x)
      .flatMap((y) => fakeSeries(scenarioId, x, y, perCell, (i) => (i % 10 === 9 ? (skilled(x, y) === 'a' ? 'b' : 'a') : skilled(x, y)))),
  );
}

const BOTS = ['pass', 'random', 'mid', 'top'];
const attackerOf = (): string => 'a';
const RESAMPLES = 5;
const build = (recs: ReturnType<typeof roundRobin>, opts: LeaderboardOptions = {}): LeaderboardData =>
  buildLeaderboard(recs, { resamples: RESAMPLES, attackerOf, ...opts });
const records = () => ['sk-a', 'sk-b', 'sk-c'].flatMap((c) => roundRobin(c, BOTS));

/** The body rows of the table that follows the heading `title`, each split into its cells. */
function mdTable(md: string, title: string): { head: string[]; rows: string[][] } {
  const lines = md.split('\n');
  const at = lines.findIndex((l) => /^#{2,3} /.test(l) && l.replace(/^#+ /, '') === title);
  expect(at, `heading "${title}"`).toBeGreaterThanOrEqual(0);
  const table: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (l.startsWith('|')) table.push(l);
    else if (table.length > 0) break;
  }
  const cells = (l: string): string[] => l.replace(/^\| /, '').replace(/ \|$/, '').split(' | ');
  return { head: cells(table[0] as string), rows: table.slice(2).map(cells) };
}

/** The role setup section of a rendered report: from its heading to the next section heading (Markdown or HTML). */
function setupOf(out: string): string {
  const at = Math.max(out.indexOf('## Role leaderboards setup'), out.indexOf('<h2>Role leaderboards setup</h2>'));
  expect(at, 'setup heading').toBeGreaterThanOrEqual(0);
  const rest = out.slice(at);
  const next = rest.slice(1).search(/\n## |<h2>/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

const ROLE_HEAD = ['Bot', 'Name', 'Elo vs pass', 'Elo 95% CI', 'Elo range, prior x0.25 to x4', 'Scenarios', 'Note'];
const REL_HEAD = ['Scenario', 'Bot', 'Side', 'Elo vs pass', 'Elo 95% CI', 'Note'];
const DASH = '—';

describe('role leaderboards in the report', () => {
  it('RBL-003 RBL-004 Markdown has the attack and defence tables, the relative table and the setup lines', () => {
    const d = build(records());
    const md = renderMarkdown(d);
    expect(mdTable(md, 'Attack leaderboard').head).toEqual(ROLE_HEAD);
    expect(mdTable(md, 'Defence leaderboard').head).toEqual(ROLE_HEAD);
    expect(mdTable(md, 'Per-(scenario, side) ratings relative to pass').head).toEqual(REL_HEAD);
    expect(md).toContain('## Role leaderboards setup');
    expect(setupOf(md)).toContain('Anchor: pass; the role leaderboards and the relative table are relative to pass');
    expect(md).toContain('attackerOfScenario');
    expect(md).toContain('first victory condition that names a side');
    expect(md).toMatch(/at least 3 scenarios/);
    expect(md).toMatch(/equal weight per scenario/);
    expect(md).toContain('ridge x0.25 and x4');
    expect(md).toContain(`${RESAMPLES} resamples`);
    expect(md).toContain('seed 1');
    expect(md).toContain('bounded only by the prior');
    expect(md).toContain('better than not moving');
    expect(md).toContain('separate scales relative to the same baseline');
    // rows follow data.roles order, one per bot
    const attack = mdTable(md, 'Attack leaderboard').rows.map((r) => r[0]);
    expect(attack).toEqual(d.roles.attack.map((r) => r.bot));
    const defence = mdTable(md, 'Defence leaderboard').rows.map((r) => r[0]);
    expect(defence).toEqual(d.roles.defence.map((r) => r.bot));
  });

  it('RBL-003 RBL-004 HTML has the same sections', () => {
    const html = renderHtml(build(records()));
    for (const h of ['Attack leaderboard', 'Defence leaderboard', 'Per-(scenario, side) ratings relative to pass', 'Role leaderboards setup']) {
      expect(html).toContain(`<h2>${h}</h2>`);
    }
    expect(setupOf(html)).toContain('<p>Anchor: pass; the role leaderboards and the relative table are relative to pass');
    expect(html).toContain('<th>Elo vs pass</th>');
    expect(html).toContain('<th>Elo range, prior x0.25 to x4</th>');
    expect(html).toContain('attackerOfScenario');
    expect(html).toMatch(/at least 3 scenarios/);
    expect(html).toContain('ridge x0.25 and x4');
    expect(html).toContain('bounded only by the prior');
    expect(html).toContain('separate scales relative to the same baseline');
    expect(html).not.toContain('<script');
  });

  it('RBL-003 pass is 1000 with dashes for the interval and the range in both role tables', () => {
    const md = renderMarkdown(build(records()));
    for (const title of ['Attack leaderboard', 'Defence leaderboard']) {
      const row = mdTable(md, title).rows.find((r) => r[0] === 'pass')!;
      expect(row).toEqual(['pass', 'pass', '1000', DASH, DASH, '3', '']);
    }
    const html = renderHtml(build(records()));
    expect(html).toContain(`<tr><td>pass</td><td>pass</td><td>1000</td><td>${DASH}</td><td>${DASH}</td><td>3</td><td></td></tr>`);
  });

  it('RBL-003 prints the numbers of data.roles (Elo, interval, range, scenarios) in the same order', () => {
    const d = build(records());
    const md = renderMarkdown(d);
    for (const role of ['attack', 'defence'] as const) {
      const rows = mdTable(md, role === 'attack' ? 'Attack leaderboard' : 'Defence leaderboard').rows;
      d.roles[role].forEach((r, i) => {
        const row = rows[i]!;
        expect(row[2]).toBe(r.elo === null ? DASH : r.elo.toFixed(0));
        expect(row[3]).toBe(r.ci === null ? DASH : `${r.ci[0].toFixed(0)} to ${r.ci[1].toFixed(0)}`);
        expect(row[4]).toBe(r.ridgeRange === null ? DASH : `${r.ridgeRange[0].toFixed(0)} to ${r.ridgeRange[1].toFixed(0)}`);
        expect(row[5]).toBe(String(r.scenarios));
      });
    }
    // top beats pass in every scenario: above 1000 in both roles
    const top = mdTable(md, 'Attack leaderboard').rows.find((r) => r[0] === 'top')!;
    expect(Number(top[2])).toBeGreaterThan(1000);
  });

  it('RBL-003 a bot with fewer than 3 contributing scenarios shows a dash and the reason', () => {
    const recs = [...records(), ...['sk-a', 'sk-b'].flatMap((c) => roundRobin(c, [...BOTS, 'late']).filter((r) => Object.values(r.bots).some((b) => b.id === 'late')))];
    const d = build(recs);
    const late = d.roles.attack.find((r) => r.bot === 'late')!;
    expect(late.elo).toBeNull();
    expect(late.reason).not.toBeNull();
    const md = renderMarkdown(d);
    for (const title of ['Attack leaderboard', 'Defence leaderboard']) {
      const row = mdTable(md, title).rows.find((r) => r[0] === 'late')!;
      expect(row.slice(2, 5)).toEqual([DASH, DASH, DASH]);
      expect(row[5]).toBe('2');
      expect(row[6]).toBe(late.reason);
    }
    expect(renderHtml(d)).toContain(`<td>late</td><td>late</td><td>${DASH}</td>`);
  });

  it('RBL-002 the relative table lists pass at 1000 per group and keeps the note of a group without pass', () => {
    const recs = [...records(), ...roundRobin('sk-d', ['random', 'mid', 'top'])];
    const d = build(recs);
    const md = renderMarkdown(d);
    const { rows } = mdTable(md, 'Per-(scenario, side) ratings relative to pass');
    expect(rows).toHaveLength(d.relativeGroups.length);
    d.relativeGroups.forEach((g, i) => {
      expect(rows[i]).toEqual([
        g.scenarioId,
        g.bot,
        g.side,
        g.elo.toFixed(0),
        g.ci === null ? DASH : `${g.ci[0].toFixed(0)} to ${g.ci[1].toFixed(0)}`,
        g.note ?? '',
      ]);
    });
    const passRows = rows.filter((r) => r[1] === 'pass');
    expect(passRows.length).toBeGreaterThan(0);
    for (const r of passRows) expect(r.slice(3)).toEqual(['1000', DASH, '']);
    const raw = rows.filter((r) => r[0] === 'sk-d');
    expect(raw.length).toBeGreaterThan(0);
    for (const r of raw) expect(r[5]).toBe('no pass baseline');
    expect(renderHtml(d)).toContain('no pass baseline');
  });

  it('RBL-003 without a pass rating there are no role tables, the reason is a plain paragraph and no warning', () => {
    const d = build(['sk-a', 'sk-b', 'sk-c'].flatMap((c) => roundRobin(c, ['random', 'mid', 'top'])));
    expect(d.roles.built).toBe(false);
    const md = renderMarkdown(d);
    const html = renderHtml(d);
    for (const out of [md, html]) {
      expect(out).not.toContain('Attack leaderboard');
      expect(out).not.toContain('Defence leaderboard');
      expect(out).not.toContain('WARNING');
    }
    expect(md.split('\n')).toContain(d.roles.reason);
    expect(md).toContain('## Role leaderboards setup');
    expect(html).toContain(`<p>${d.roles.reason}</p>`.replace(/"/g, '&quot;'));
    expect(mdTable(md, 'Per-(scenario, side) ratings relative to pass').rows.every((r) => r[5] === 'no pass baseline')).toBe(true);
  });

  it('RBL-003 prints the left-out scenarios as a paragraph under the tables when the roles are built', () => {
    const recs = ['sk-a', 'sk-b', 'sk-c', 'sk-d'].flatMap((c) => roundRobin(c, BOTS));
    const d = build(recs, { attackerOf: (id) => (id === 'sk-d' ? undefined : 'a') });
    expect(d.roles.built).toBe(true);
    expect(d.roles.reason).toContain('sk-d');
    const md = renderMarkdown(d);
    expect(md.split('\n')).toContain(d.roles.reason);
    expect(md.indexOf(d.roles.reason as string)).toBeGreaterThan(md.indexOf('## Defence leaderboard'));
    expect(md).not.toContain('WARNING');
  });

  it('RBL-004 rendering twice, or building twice from the same records, is byte-identical', () => {
    const d = build(records());
    expect(renderMarkdown(d)).toBe(renderMarkdown(d));
    expect(renderHtml(d)).toBe(renderHtml(d));
    const again = build(records());
    expect(renderMarkdown(again)).toBe(renderMarkdown(d));
    expect(renderHtml(again)).toBe(renderHtml(d));
    expect(JSON.stringify(again.roles)).toBe(JSON.stringify(d.roles));
    expect(JSON.stringify(again.relativeGroups)).toBe(JSON.stringify(d.relativeGroups));
  });

  it('RBL-004 the data carries the same numbers as JSON (no NaN, Infinity, undefined or Map)', () => {
    const d = build(records());
    expect(JSON.parse(JSON.stringify(d.roles))).toEqual(d.roles);
    expect(JSON.parse(JSON.stringify(d.relativeGroups))).toEqual(d.relativeGroups);
    expect(JSON.parse(JSON.stringify(d.bootstrap))).toEqual(d.bootstrap);
    expect(d.bootstrap).toEqual({ resamples: RESAMPLES, seed: 1 });
    const numbers = (v: unknown): number[] => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(numbers) : []);
    for (const n of [...numbers(d.roles), ...numbers(d.relativeGroups)]) expect(Number.isFinite(n)).toBe(true);
  });

  it('RBL-004 the setup lines are printed also without attackerOf, with the reason', () => {
    const d = buildLeaderboard(records(), { resamples: RESAMPLES });
    const md = renderMarkdown(d);
    expect(d.roles.built).toBe(false);
    expect(md).toContain('## Role leaderboards setup');
    expect(md).toContain('attackerOfScenario');
    expect(md.split('\n')).toContain(d.roles.reason);
  });

  it('RBL-002 RBL-003 the setup says pass is 1000 in every group and both leaderboards only when that is true', () => {
    const built = build(records());
    const partial = build([...records(), ...roundRobin('sk-d', ['random', 'mid', 'top'])]);
    const none = build(['sk-a', 'sk-b', 'sk-c'].flatMap((c) => roundRobin(c, ['random', 'mid', 'top'])));
    expect(built.roles.built && built.relativeGroups.every((g) => g.note === null)).toBe(true);
    expect(partial.roles.built && partial.relativeGroups.some((g) => g.note === 'no pass baseline')).toBe(true);
    expect(none.roles.built).toBe(false);
    const EVERY = 'which is 1000 in every group and in both leaderboards';
    for (const render of [renderMarkdown, renderHtml]) {
      const full = setupOf(render(built));
      expect(full).toContain(`relative to pass, ${EVERY}.`);
      expect(full).not.toContain('raw ratings');

      const some = setupOf(render(partial));
      expect(some).toContain('which is 1000 in both leaderboards and in every group where it is rated');
      expect(some).toContain('groups without a pass rating keep raw ratings (marked no pass baseline)');
      expect(some).not.toContain(EVERY);

      const unbuilt = setupOf(render(none));
      expect(unbuilt).toContain('Anchor: random; no pass baseline exists, so no role leaderboards were built (the reason is given above)');
      expect(unbuilt).toContain('keeps raw ratings');
      expect(unbuilt).not.toContain('which is 1000');
    }
  });

  it('RBL-003 the setup does not claim a missing pass baseline when pass is rated but the roles are not built', () => {
    const noFn = buildLeaderboard(records(), { resamples: RESAMPLES });
    const noAttacker = build(records(), { attackerOf: () => undefined });
    for (const d of [noFn, noAttacker]) {
      expect(d.roles.built).toBe(false);
      expect(d.anchor).toBe('pass');
      expect(d.relativeGroups.every((g) => g.note === null)).toBe(true);
      for (const render of [renderMarkdown, renderHtml]) {
        const setup = setupOf(render(d));
        expect(setup).toContain('Anchor: pass; the role leaderboards were not built for the reason given above (');
        expect(setup).toContain(`${d.roles.reason as string})`);
        expect(setup).toContain('the relative table above is relative to pass, which is 1000 where it is rated');
        expect(setup).not.toContain('no pass baseline');
        expect(setup).not.toContain('keeps raw ratings');
      }
    }
  });

  it('RBL-004 the setup helper takes the section only', () => {
    const md = setupOf(renderMarkdown(build(records())));
    expect(md.startsWith('## Role leaderboards setup')).toBe(true);
    expect(md).not.toMatch(/\n## /);
    expect(md).toContain('bounded only by the prior');
    const html = setupOf(renderHtml(build(records())));
    expect(html.match(/<h2>/g)).toHaveLength(1);
    expect(html).toContain('bounded only by the prior');
  });
});

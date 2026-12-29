// Recompute routing decisions from paired observations. No model calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const median = (values) => {
  const v = [...values].sort((a, b) => a - b);
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2;
};

function compare(rows, baseline, candidate, confirmation) {
  const times = [],
    ratios = [];
  let wins = 0,
    losses = 0,
    passes = 0,
    tokens = 0,
    baselineTokens = 0,
    complete = true;
  for (const { observations } of rows) {
    const [before, a, costA] = observations[baseline];
    const [after, b, costB] = observations[candidate];
    assert.ok(typeof before === 'boolean' && typeof after === 'boolean');
    assert.ok([a, b].every((x) => Number.isFinite(x) && x > 0));
    assert.ok([costA, costB].every((x) => x === null || (Number.isSafeInteger(x) && x >= 0)));
    wins += Number(after && !before);
    losses += Number(before && !after);
    passes += Number(after);
    times.push(b);
    ratios.push(b / a);
    complete &&= costA !== null && costB !== null;
    tokens += costB ?? 0;
    baselineTokens += costA ?? 0;
  }
  const ratio = median(ratios);
  const faster =
    complete &&
    passes === rows.length &&
    !wins &&
    ratio <= (confirmation ? 0.9 : 0.8) &&
    tokens <= 1.05 * baselineTokens;
  const qualified = !losses && (wins >= (confirmation ? 1 : 2) || faster);
  return {
    candidate,
    passes,
    total: rows.length,
    wins,
    losses,
    medianMs: median(times),
    ratio,
    tokens,
    complete,
    qualified,
  };
}

export function score(groups) {
  const seen = new Set();
  const output = {};
  for (const [group, { baseline, fit, hold }] of Object.entries(groups)) {
    assert.ok(fit.length >= 4, 'At least four selection tasks per group');
    const arms = Object.keys(fit[0].observations).sort();
    assert.ok(arms.includes(baseline) && arms.length > 1);
    for (const row of [...fit, ...hold]) {
      assert.ok(row.id && !seen.has(row.id), 'Every task must be distinct');
      seen.add(row.id);
    }
    for (const row of fit) assert.deepEqual(Object.keys(row.observations).sort(), arms);
    const ranking = arms
      .map((arm) => compare(fit, baseline, arm, false))
      .sort(
        (a, b) =>
          b.passes - a.passes ||
          a.ratio - b.ratio ||
          a.tokens - b.tokens ||
          a.candidate.localeCompare(b.candidate),
      );
    const challenger = ranking.find((x) => x.qualified)?.candidate;
    let validation;
    if (hold.length) {
      assert.ok(challenger && hold.length >= 3, 'Only evaluate the selected challenger on fresh tasks');
      for (const row of hold)
        assert.deepEqual(Object.keys(row.observations).sort(), [baseline, challenger].sort());
      validation = compare(hold, baseline, challenger, true);
    }
    output[group] = {
      baseline,
      ranking,
      challenger,
      validation,
      selected: validation?.qualified ? challenger : baseline,
    };
  }
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.argv[2] ?? new URL('../docs/calibration.json', import.meta.url);
  const data = JSON.parse(readFileSync(input, 'utf8'));
  console.log(JSON.stringify(score(data.groups), null, 2));
}

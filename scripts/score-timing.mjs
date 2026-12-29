// Observation = [exact, critical path in milliseconds, reported tokens, model calls].
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function median(numbers) {
  const sorted = numbers.toSorted((a, b) => a - b);
  const n = sorted.length;
  return (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2;
}

function metrics(rows, arm) {
  const observations = rows.map((r) => r[arm]);
  for (const row of observations) {
    assert.ok(Array.isArray(row) && row.length === 4);
    const [pass, time, tokens, calls] = row;
    assert.equal(typeof pass, 'boolean');
    assert.ok(Number.isSafeInteger(time) && time > 0);
    assert.ok(tokens === null || (Number.isSafeInteger(tokens) && tokens >= 0));
    assert.ok(Number.isSafeInteger(calls) && calls > 0);
  }
  return {
    passes: observations.filter(([ok]) => ok).length,
    medianMs: median(observations.map((o) => o[1])),
    tokens: observations.some((o) => o[2] === null) ? null : observations.reduce((n, o) => n + o[2], 0),
    calls: observations.reduce((n, o) => n + o[3], 0),
  };
}

export function compareTiming(rows, arms, confirmation) {
  assert.equal(rows.length, confirmation ? 4 : 5);
  assert.equal(arms.length, 2);
  const [a, b] = arms;
  assert.notEqual(a, b);
  const before = metrics(rows, a);
  const after = metrics(rows, b);
  const wins = rows.filter((r) => !r[a][0] && r[b][0]).length;
  const losses = rows.filter((r) => r[a][0] && !r[b][0]).length;
  const timeRatio = median(rows.map((r) => r[b][1] / r[a][1]));
  const tokenRatio = before.tokens && after.tokens !== null ? after.tokens / before.tokens : null;
  const reasons = [];
  if (!losses && wins >= (confirmation ? 1 : 2)) reasons.push('accuracy');
  if (before.passes === rows.length && after.passes === rows.length && tokenRatio !== null) {
    if (timeRatio <= 0.8 && tokenRatio <= 1.5) reasons.push('time');
    if (tokenRatio <= 0.75 && timeRatio <= 1.1) reasons.push('tokens');
  }
  return { before, after, wins, losses, timeRatio, tokenRatio, reasons };
}

export function scoreTiming(groups) {
  const ids = new Set();
  const result = {};
  for (const [name, { arms, fit, hold }] of Object.entries(groups)) {
    for (const row of [...fit, ...hold]) {
      assert.ok(typeof row.id === 'string' && row.id && !ids.has(row.id), 'Expected unique task IDs');
      ids.add(row.id);
      assert.deepEqual(Object.keys(row).sort(), ['id', ...arms].sort());
    }
    const selection = compareTiming(fit, arms, false);
    const confirmation = hold.length ? compareTiming(hold, arms, true) : undefined;
    if (confirmation) assert.ok(selection.reasons.length, 'Confirm only qualifying alternatives');
    const confirmed = selection.reasons.filter((reason) => confirmation?.reasons.includes(reason));
    result[name] = { arms, selection, confirmation, confirmed, supported: confirmed.length ? arms[1] : null };
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] ?? new URL('../docs/timing.json', import.meta.url);
  console.log(JSON.stringify(scoreTiming(JSON.parse(readFileSync(file, 'utf8')).groups), null, 2));
}

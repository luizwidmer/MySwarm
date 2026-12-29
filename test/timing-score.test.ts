import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const { scoreTiming } = await import(pathToFileURL('scripts/score-timing.mjs').href);
const fixture = () => {
  const make = (n: number) => ({
    id: 'job' + n,
    before: [true, 100, 100, 1] as (boolean | number | null)[],
    after: [true, 70, 120, 2] as (boolean | number | null)[],
  });
  return {
    group: {
      arms: ['before', 'after'],
      fit: [1, 2, 3, 4, 5].map(make),
      hold: [6, 7, 8, 9].map(make),
    },
  };
};

test('timing requires a disjoint confirmation on the same criterion', () => {
  const input = fixture();
  assert.equal(scoreTiming(input).group.supported, 'after');
  for (const trial of input.group.hold) trial.after = [true, 104, 60, 2];
  assert.equal(scoreTiming(input).group.supported, null);
  input.group.hold[0].id = input.group.fit[1].id;
  assert.throws(() => scoreTiming(input), /unique/);
});

test('a loss, incomplete telemetry or an unfinished comparison cannot justify a speed change', () => {
  const input = fixture();
  input.group.hold[0].after[0] = false;
  assert.equal(scoreTiming(input).group.supported, null);
  input.group.hold[0].after = [true, 60, null, 2];
  assert.equal(scoreTiming(input).group.supported, null);
  input.group.hold.pop();
  assert.throws(() => scoreTiming(input));
  input.group.hold.length = 0;
  assert.equal(scoreTiming(input).group.supported, null);
});

test('a quality gain needs two initial wins, fresh confirmation and no regressions', () => {
  const input = fixture();
  input.group.fit[0].before[0] = false;
  assert.throws(() => scoreTiming(input), /qualifying/);
  input.group.fit[1].before[0] = false;
  input.group.hold[0].before[0] = false;
  assert.deepEqual(scoreTiming(input).group.confirmed, ['accuracy']);
  input.group.hold[1].after[0] = false;
  assert.equal(scoreTiming(input).group.supported, null);
});

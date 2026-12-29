import test from 'node:test';
import assert from 'node:assert/strict';
import { readUsage } from '../src/usage.js';
import { cliArgs } from '../src/cli.js';
import { create, begin } from '../src/domain.js';

test('token detail is a breakdown of total usage, preserving missing counters', () => {
  const usage = readUsage(
    { input_tokens: 120, output_tokens: 40, cached_input_tokens: 100, reasoning_output_tokens: 27 },
    2,
  )!;
  assert.deepEqual(usage, { input: 120, output: 40, cachedInput: 100, reasoningOutput: 27, commands: 2 });
  assert.equal(usage.input + usage.output, 160);
  assert.deepEqual(readUsage({ input_tokens: 10, output_tokens: 0 }, 0), {
    input: 10,
    output: 0,
    commands: 0,
  });
  assert.equal(readUsage({ input_tokens: -2, output_tokens: 2 }, 0), undefined);
  assert.equal(readUsage(null, 0), undefined);
});

test('planner only needs its packet, workers retain shell access for their assignments', () => {
  const s = create({ title: 'CLI', goal: 'Check', workspace: process.cwd() });
  const planner = begin(s);
  const p = cliArgs(s, planner);
  const w = cliArgs(s, { ...planner, kind: 'worker' });
  assert.equal(p[p.indexOf('shell_tool') - 1], '--disable');
  assert.ok(!w.includes('shell_tool'));
  for (const args of [p, w]) {
    assert.equal(args[args.indexOf('model_catalog_in_context') - 1], '--disable');
    assert.equal(args[args.indexOf('memories') - 1], '--disable');
  }
});

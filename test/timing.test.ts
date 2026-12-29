import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { begin, control, create, finish, type Assignment, type Swarm } from '../src/domain.js';
import { route } from '../src/manager.js';
import { prompt } from '../src/prompts.js';
import { timingRules } from '../src/timing.js';

const fixture = () => {
  const s = create({
    workspace: process.cwd(),
    title: 'Review',
    goal: 'Read chart.txt and give the result.',
  });
  s.catalog = [
    ['gpt-6-luna', 'Affordable model for simple work'],
    ['gpt-6.2-sol', 'Balanced model for everyday work'],
    ['gpt-6.3-astra', 'Most capable model'],
  ].map(([id, description]) => ({
    id,
    label: id,
    description,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    isDefault: id === 'gpt-6.3-astra',
  }));
  control(s, { id: s.id, action: 'start' });
  return s;
};
const job: Assignment = {
  role: 'Check',
  task: 'Select the requested item.',
  owns: [],
  inputs: ['chart.txt'],
  workload: {
    difficulty: 'routine',
    reasoning: 'direct',
    verification: 'objective',
    highImpact: false,
    visual: false,
    retryOf: '',
    reason: 'Read the source',
  },
};
function report(s: Swarm, caveats: string[] = []) {
  const r = begin(s, job, route(s, job));
  r.attachedInputs = ['chart.txt'];
  finish(s, r, {
    output: { status: 'done', summary: 'red', checks: ['Checked entries'], caveats, artifacts: [] },
  });
  return r;
}

test('timing guidance has a corresponding fresh confirmation for every measured decision', async () => {
  const { scoreTiming } = await import(pathToFileURL('scripts/score-timing.mjs').href);
  const { groups } = JSON.parse(readFileSync('docs/timing.json', 'utf8'));
  const scored = scoreTiming(groups);
  const decisions = Object.keys(scored).filter((name) => scored[name].supported);
  assert.deepEqual(decisions.sort(), Object.keys(timingRules).sort());
  assert.equal(scored.direct.supported, 'inline');
  assert.equal(scored.batch.supported, null);
  assert.equal(scored.verify.supported, 'independent');
  assert.equal(scored.known.supported, 'review');
  assert.equal(scored.split.supported, null);
  assert.equal(scored.escalate.supported, null);
});

test('dispatch guidance is conditional, respects explicit requests and stays out of worker packets', () => {
  const s = fixture(),
    p = begin(s);
  const message = prompt(s, p);
  assert.deepEqual(
    p.timingAdvice?.map((a) => a.rule),
    ['direct'],
  );
  assert.match(message, /Honor explicit requests for workers/);
  for (const a of p.timingAdvice!) assert.ok(message.includes(a.guidance));
  const work = begin(s, job, route(s, job));
  assert.equal(work.timingAdvice, undefined);
  assert.ok(!prompt(s, work, {}).includes(timingRules.direct));
  assert.equal(begin(s).timingAdvice, undefined);
});

test('a single report offers different checks for supplied evidence and an unresolved caveat', () => {
  for (const caveat of [true, false]) {
    const s = fixture();
    report(s, caveat ? ['Missing ranking'] : []);
    const p = begin(s);
    assert.deepEqual(
      p.timingAdvice?.map((a) => a.rule),
      [caveat ? 'verify' : 'known'],
    );
    const message = prompt(s, p);
    assert.match(message, caveat ? /without the earlier proposed answer/ : /recheck the answer/);
    assert.ok(!message.includes(timingRules.direct));
    finish(s, p, {
      output: { action: 'assign', summary: 'Check', assignments: [{ ...job, task: 'Recompute' }] },
    });
    assert.deepEqual(p.plannerDecision, { action: 'assign', assignments: 1 });
    const second = s.runs.at(-1)!;
    finish(s, second, { output: { status: 'done', summary: 'green', checks: ['Matched'], artifacts: [] } });
    assert.equal(begin(s).timingAdvice, undefined);
  }
});

test('unmeasured conditions keep the ordinary planner and preserve handoff checks', () => {
  for (const adjust of [
    (s: Swarm) => {
      s.access = 'workspace-write';
    },
    (s: Swarm) => {
      s.requiredFiles = ['unproduced.txt'];
    },
    (s: Swarm) => {
      s.verbatimInputs = ['chart.txt'];
    },
    (s: Swarm) => {
      s.settings.routing = { routine: { effort: 'high' } };
    },
    (s: Swarm) => {
      s.orders.push({ text: 'New direction', at: Date.now() });
    },
    (s: Swarm) => {
      s.settings.plannerEffort = 'high';
    },
    (s: Swarm) => {
      s.catalog = [];
    },
    (s: Swarm) => {
      report(s).skippedInputs = ['extra.txt'];
    },
    (s: Swarm) => {
      report(s).attachedInputs = [];
    },
    (s: Swarm) => {
      report(s).route!.workload.highImpact = true;
    },
    (s: Swarm) => {
      s.settings.maxWorkers = 1;
      report(s, ['Uncertain']);
    },
  ]) {
    const s = fixture();
    adjust(s);
    const p = begin(s);
    assert.equal(p.timingAdvice, undefined);
    if (s.requiredFiles?.length) {
      finish(s, p, { output: { action: 'complete', summary: 'premature', assignments: [] } });
      assert.equal(p.status, 'failed');
      assert.equal(p.plannerDecision, undefined);
    }
  }
});

test('valid completion with zero workers is recorded separately from invalid or discarded decisions', () => {
  for (const outcome of ['complete', 'invalid', 'stale']) {
    const s = fixture(),
      p = begin(s);
    if (outcome === 'stale') control(s, { id: s.id, action: 'steer', instruction: 'Check another input' });
    finish(s, p, {
      output: { action: outcome === 'invalid' ? 'assign' : 'complete', summary: 'result', assignments: [] },
    });
    assert.deepEqual(
      p.plannerDecision,
      outcome === 'complete' ? { action: 'complete', assignments: 0 } : undefined,
    );
  }
});

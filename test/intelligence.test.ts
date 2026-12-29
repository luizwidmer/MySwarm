import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { cliArgs, prepareInputs } from '../src/cli.js';
import { begin, create, finish, plan, report, type Assignment, type Swarm } from '../src/domain.js';
import { choosePlanner, predecessor, profiles, route, validateSettings } from '../src/manager.js';
import { outputSchemas, prompt } from '../src/prompts.js';

function swarm() {
  const s = create({ title: 'Review', goal: 'Review the brief', workspace: process.cwd() });
  s.status = 'running';
  s.catalog = [
    {
      id: 'deep',
      label: 'deep',
      description: 'Most capable',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
    },
    {
      id: 'swift',
      label: 'swift',
      description: 'Fast and affordable',
      isDefault: false,
      efforts: ['low', 'medium'],
    },
  ];
  return s;
}

const task = (): Assignment => ({
  role: 'Editor',
  task: 'Check copy',
  owns: [],
  workload: { difficulty: 'routine', reason: 'Single check', highImpact: false, visual: false, retryOf: '' },
});
const packet = (s: Swarm) => JSON.parse(prompt(s, begin(s)).split('\n').at(-1)!);

test('strict CLI contracts include exact text limits and new arrays while legacy outputs still parse', () => {
  const { planner, worker } = JSON.parse(JSON.stringify(outputSchemas()));
  const assignment = planner.properties.assignments.items;
  for (const schema of [planner, worker, assignment, assignment.properties.workload]) {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
  }
  assert.ok(planner.properties.action.enum.includes('retrieve'));
  for (const keys of [
    planner.properties.keys,
    assignment.properties.dependsOn,
    assignment.properties.resolves,
  ])
    assert.match('W1', new RegExp(keys.items.pattern));
  assert.equal(planner.properties.summary.maxLength, 8000);
  assert.equal(worker.properties.summary.maxLength, 8000);
  assert.equal(assignment.properties.task.maxLength, 8000);
  assert.equal(assignment.properties.role.maxLength, 64);
  assert.equal(assignment.properties.workload.properties.reason.maxLength, 300);
  assert.equal(assignment.properties.inputs.maxItems, 4);
  assert.equal(worker.properties.artifacts.maxItems, 30);
  assert.ok(plan.safeParse({ action: 'assign', summary: 'Dispatch', assignments: [task()] }).success);
  const long = task();
  long.role = 'R'.repeat(65);
  long.workload.reason = 'A'.repeat(301);
  const recovered = plan.parse({ action: 'assign', summary: 'Dispatch', assignments: [long] }).assignments[0];
  assert.equal(recovered.role.length, 64);
  assert.equal(recovered.workload.reason.length, 300);
  assert.match(recovered.role, /truncated/);
  for (const length of [7999, 8000, 8001]) {
    const summary = 'a'.repeat(length);
    const result = report.parse({ status: 'done', summary, artifacts: ['relat\u00f3rio.md'] });
    assert.deepEqual(result.artifacts, ['relat\u00f3rio.md']);
    assert.equal(result.summary.length, Math.min(length, 8000));
    assert.equal(result.summary.includes('[truncated]'), length > 8000);
  }
});

test('routing records eligible runner-up and decisive rule without changing profile shape or selection', () => {
  const s = swarm();
  const a = task();
  const decision = route(s, a);
  assert.deepEqual(profiles(s.catalog!)[0], { tier: 'routine', model: 'swift', effort: 'low' });
  assert.equal(decision.model, 'swift');
  assert.equal(decision.runnerUp, 'deep');
  assert.ok(decision.ruleVersion);
  assert.match(decision.reason, /Catalog fit/);
  s.settings.routing = { routine: { model: 'deep' } };
  assert.equal(route(s, a).runnerUp, undefined);
  assert.equal(choosePlanner(s).model, 'deep');
});

test('planner switches from dispatch to synthesis, honors independent pins and passes snapshotted effort to CLI', () => {
  const s = swarm();
  s.settings.slots = 2;
  const first = begin(s);
  assert.equal(first.model, 'deep');
  assert.equal(first.plannerEffort, 'medium');
  finish(s, first, { output: { action: 'assign', summary: 'Review', assignments: [task()] } });
  finish(s, s.runs.at(-1)!, { output: { status: 'done', summary: 'Checked', artifacts: [] } });
  const synthesis = begin(s);
  assert.match(synthesis.plannerReason!, /synthesis/i);
  assert.equal(synthesis.model, 'deep');
  assert.equal(synthesis.plannerEffort, 'medium');
  s.settings.plannerModel = 'swift';
  assert.equal(choosePlanner(s).effort, 'medium');
  s.settings.plannerEffort = 'low';
  assert.equal(choosePlanner(s).model, 'swift');
  assert.equal(choosePlanner(s).effort, 'low');
  assert.ok(cliArgs(s, synthesis).includes('model_reasoning_effort="medium"'));
  s.settings.plannerEffort = 'high';
  assert.throws(() => validateSettings(s), /Planner effort unavailable/);
  s.settings.plannerModel = null;
  assert.equal(choosePlanner(s).model, 'deep');
  s.settings.plannerEffort = 'low';
  assert.equal(choosePlanner(s).effort, 'low');
  s.settings.adaptivePlanner = false;
  s.settings.plannerEffort = null;
  assert.equal(choosePlanner(s).model, 'deep');
  assert.equal(choosePlanner(s).effort, undefined);
});

test('implicit retries share predecessor and input selection, while revisions and later orders do not inherit', () => {
  const s = swarm();
  const a = { ...task(), owns: ['page.html'] };
  const prior = begin(s, { ...a, inputs: ['brief.txt'] }, route(s, a));
  finish(s, prior, { output: { status: 'blocked', summary: 'Need a reference', artifacts: [] } });
  assert.equal(predecessor(s, a), prior);
  const decision = route(s, a);
  assert.equal(decision.tier, 'complex');
  assert.equal(decision.workload.retryOf, prior.key);
  const retry = begin(s, a, decision);
  assert.deepEqual(retry.inputs, ['brief.txt']);
  const explicit = { ...a, workload: { ...a.workload, retryOf: prior.key } };
  assert.deepEqual(begin(s, { ...explicit, owns: ['other.html'] }).inputs, []);
  assert.deepEqual(begin(s, explicit).inputs, ['brief.txt']);
  finish(s, retry, { output: { status: 'done', summary: 'Fixed', artifacts: [] } });
  const followUp = { ...a, workload: { ...a.workload, retryOf: retry.key } };
  assert.deepEqual(begin(s, followUp).inputs, []);
  s.orders.push({ at: Date.now(), text: 'Ignore previous inputs.' });
  assert.deepEqual(begin(s, explicit).inputs, []);
  assert.equal(predecessor(s, followUp), undefined);
  assert.equal(predecessor(s, a), undefined);
  assert.equal(route(s, followUp).workload.retryOf, '');
});

test('launch records selected names and skip reasons without persisting source text', () => {
  const s = create({
    title: 'Input check',
    workspace: resolve('plugins/myswarm/skills/myswarm'),
    goal: 'Read SKILL.md and absent.txt.',
  });
  const worker = begin(s, { ...task(), inputs: ['SKILL.md', 'absent.txt', 'unlisted.md'] });
  const sources = prepareInputs(s, worker);
  assert.deepEqual(worker.attachedInputs, ['SKILL.md']);
  assert.deepEqual(worker.skippedInputs, ['absent.txt', 'unlisted.md']);
  assert.ok(s.log.some((e) => /absent.txt.*unavailable/.test(e.text)));
  assert.ok(s.log.some((e) => /unlisted.md.*ineligible/.test(e.text)));
  assert.ok(sources['SKILL.md'].length > 0);
  assert.ok(!JSON.stringify(s).includes(JSON.stringify(sources['SKILL.md'])));
  assert.deepEqual(prepareInputs(s, begin(s)), {});
});

test('five-worker synthesis retains decisions and orders, then retrieves full stored evidence without a new worker', () => {
  const s = swarm();
  const text =
    'A'.repeat(350) +
    '\nDecision: S\u00e3o Lu\u00eds\nUnresolved: Check spacing\nmiddle detail\n' +
    'B'.repeat(350);
  const refs = ['a.md', 'b.md', 'c.md', 'd.md'];
  for (let i = 0; i < 5; ++i) {
    const r = begin(s, task());
    finish(s, r, { output: { status: 'done', summary: i ? 'Done' : text, artifacts: refs } });
  }
  begin(s, task());
  s.orders.push({ at: Date.now(), text: 'Check the new order.' });
  s.grantedSlots = 2;
  const data = packet(s);
  assert.equal(data.available, 1);
  assert.equal(data.orderCount, 1);
  assert.equal(data.running[0].orderCount, 0);
  assert.equal(data.results[0].orderCount, 0);
  assert.equal(data.results[0].omitted, true);
  assert.doesNotMatch(data.results[0].report, /middle detail/);
  assert.deepEqual(data.results[0].decisions, ['S\u00e3o Lu\u00eds']);
  assert.deepEqual(data.results[0].unresolvedChecks, ['Check spacing']);
  const planner = s.runs.at(-1)!;
  assert.match(prompt(s, planner), /retrieve.*one to four.*keys/);
  finish(s, planner, { output: { action: 'retrieve', keys: ['W1'], assignments: [], summary: 'Check W1' } });
  const full = packet(s);
  assert.equal(full.results[0].report, text);
  assert.deepEqual(full.results[0].artifacts, refs);
  assert.equal(full.results[0].omitted, undefined);
  assert.equal(s.runs.filter((r) => r.kind === 'worker').length, 6);
  assert.match(s.runs.at(-1)!.plannerReason!, /Evidence synthesis/);
});

test('spare capacity does not raise planner effort and write ownership raises capability separately', () => {
  const s = swarm();
  const initial = choosePlanner(s);
  assert.equal(initial.demand?.tier, 'standard');
  assert.equal(initial.effort, 'medium');
  s.settings.slots = 1;
  assert.deepEqual(choosePlanner(s), initial);
  s.access = 'workspace-write';
  assert.equal(choosePlanner(s).demand?.tier, 'complex');
  assert.equal(choosePlanner(s).effort, 'medium');
  const text = prompt(s, begin(s));
  assert.match(text, /action assign.*supervisor runs them/i);
  assert.match(text, /Delegate local file reads.*workspace-write.*before a worker checks/);
});

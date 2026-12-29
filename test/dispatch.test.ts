import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  begin,
  control,
  create,
  finish,
  nextPlan,
  workers,
  type Assignment,
  type Swarm,
} from '../src/domain.js';
import { choosePlanner, route, tiers, type Model } from '../src/manager.js';
import { outputSchemas, prompt } from '../src/prompts.js';
import { cliArgs } from '../src/cli.js';
import { inspectManager, managerInput } from '../src/controller.js';
import { Store } from '../src/store.js';

const models: Model[] = [
  'Affordable simple work',
  'Balanced everyday model',
  'Most capable model',
  'Visual understanding',
].map((description, i) => ({
  id: 'model-' + i,
  label: 'Candidate ' + i,
  description,
  efforts: ['low', 'medium', 'high', 'xhigh'],
  isDefault: i === 2,
}));
function fixture() {
  const s = create({ workspace: process.cwd(), title: 'Dispatch', goal: 'Fresh review', slots: 6 });
  s.catalog = structuredClone(models);
  control(s, { id: s.id, action: 'start' });
  return s;
}
type Work = Assignment['workload'];
const job = (extra: Partial<Work> = {}, task = 'Assignment'): Assignment => ({
  task,
  role: 'Reviewer',
  owns: [],
  workload: {
    difficulty: 'routine',
    reasoning: 'direct',
    verification: 'objective',
    retryOf: '',
    highImpact: false,
    visual: false,
    reason: 'Review',
    ...extra,
  },
});
const start = (s: Swarm, a: Assignment) => begin(s, a, route(s, a));
const ok = {
  output: {
    status: 'done',
    blocker: 'none',
    summary: 'Done',
    checks: ['Matched expected result'],
    artifacts: [],
  },
};
const blocked = (blocker: string) => ({
  output: { status: 'blocked', blocker, summary: 'Cannot finish yet', artifacts: [] },
});
const assign = (assignments: Assignment[]) => ({
  output: { action: 'assign', waitForBatch: false, summary: 'First wave', assignments },
});
const pair = ({ model, effort }: { model?: string; effort?: string }) => [model, effort];

test('structured planning separates skill, reasoning and checkability without task keywords', () => {
  const s = fixture();
  const direct = job({ difficulty: 'complex' });
  const coupled = job({ difficulty: 'standard', reasoning: 'coupled' });
  assert.deepEqual(pair(route(s, direct)), ['model-2', 'low']);
  assert.deepEqual(pair(route(s, coupled)), ['model-1', 'high']);
  assert.deepEqual(pair(route(s, job({ visual: true, reasoning: 'sequential' }))), ['model-3', 'medium']);
  assert.deepEqual(pair(route(s, job({ verification: 'judgment' }))), ['model-1', 'medium']);
  assert.deepEqual(pair(route(s, job({ reasoning: 'exploratory' }))), ['model-2', 'high']);
  assert.deepEqual(pair(route(s, job({ highImpact: true }))), ['model-2', 'high']);
  assert.deepEqual(pair(route(s, job({ difficulty: 'critical', reasoning: 'exploratory' }))), [
    'model-2',
    'xhigh',
  ]);
  const renamed = { ...direct, task: 'Unrelated wording', role: 'Different role' };
  assert.deepEqual(route(s, renamed), route(s, direct));
});

test('unavailable prerequisites are different from failed reasoning, including runtime failures', () => {
  for (const cause of ['input', 'access', 'tool', 'runtime', 'reasoning', 'verification']) {
    const s = fixture();
    const w = start(s, job());
    finish(s, w, cause === 'runtime' ? { error: 'Turn failed', blocker: 'runtime' } : blocked(cause));
    assert.equal(w.blocker, cause);
    const hard = ['reasoning', 'verification'].includes(cause);
    const retry = route(s, job({ retryOf: w.key }));
    assert.deepEqual(pair(retry), hard ? ['model-1', 'medium'] : ['model-0', 'low']);
    assert.equal(choosePlanner(s).effort, hard ? 'high' : 'medium');
    assert.equal(begin(s).plannerDemand?.phase, 'Blocker review');
    const replacement = { ...job({}, 'Alternative method'), resolves: [w.key] };
    assert.deepEqual(pair(route(s, replacement)), pair(retry));
    finish(s, start(s, replacement), ok);
    assert.equal(choosePlanner(s).demand?.phase, 'Report synthesis');
    assert.equal(choosePlanner(s).effort, 'medium');
  }
});

test('an independent success cannot cover a quality blocker, in either arrival order', () => {
  for (const order of [true, false]) {
    const s = fixture(),
      first = start(s, job()),
      second = start(s, job({}, 'Separate task'));
    if (order) finish(s, second, ok);
    finish(s, first, { output: { ...ok.output, checks: ['Total = 2*3 = 5'] } });
    if (!order) finish(s, second, ok);
    assert.equal(first.blocker, 'verification');
    assert.equal(choosePlanner(s).demand?.phase, 'Blocker review');
    assert.equal(choosePlanner(s).effort, 'high');
    const packet = JSON.parse(prompt(s, begin(s)).split('\n').at(-1)!);
    assert.equal(packet.results.find((x: { key: string }) => x.key === first.key).blocker, 'verification');
  }
});

test('spare slots alone trigger neither a new turn nor a costlier first decision', () => {
  for (const slots of [1, 2, 3, 6, 12]) {
    const s = fixture();
    s.settings.slots = slots;
    const p = nextPlan(s)!;
    assert.deepEqual([p.model, p.plannerEffort], ['model-1', 'medium']);
    finish(s, p, assign([job()]));
    assert.equal(nextPlan(s), undefined);
    assert.equal(s.runs.length, 2);
    const w = workers(s)[0];
    assert.deepEqual([w.model, w.route?.effort], ['model-0', 'low']);
    finish(s, w, ok);
    const last = nextPlan(s)!;
    assert.deepEqual([last.model, last.plannerEffort], ['model-1', 'low']);
    assert.equal(last.plannerDemand?.phase, 'Report synthesis');
  }
});

test('new direction changes the decision, fresh evidence allows a step back down', () => {
  const s = fixture();
  const old = start(s, job({ difficulty: 'complex', reasoning: 'coupled' }));
  const before = structuredClone(old.route);
  control(s, { id: s.id, action: 'steer', instruction: 'Review only the new information.' });
  finish(s, old, ok);
  const p = nextPlan(s)!;
  assert.equal(p.plannerEffort, 'high');
  assert.match(p.plannerReason!, /revised instructions/i);
  finish(s, p, assign([job({}, 'New scope')]));
  const current = workers(s)[0];
  assert.equal(current.route?.effort, 'low');
  finish(s, current, ok);
  assert.equal(nextPlan(s)?.plannerEffort, 'low');
  assert.deepEqual(old.route, before);
});

test('an effort pin stays exact, a model pin can adapt, and the CLI uses the committed pair', () => {
  const s = fixture();
  s.settings.plannerEffort = 'xhigh';
  assert.equal(choosePlanner(s).effort, 'xhigh');
  s.settings.routing = { standard: { model: 'model-3' } };
  const w = start(s, job({ difficulty: 'standard', reasoning: 'coupled' }));
  assert.deepEqual([w.model, w.route?.effort], ['model-3', 'high']);
  s.settings.routing.standard = { effort: 'medium' };
  assert.deepEqual(pair(route(s, job({ difficulty: 'standard', reasoning: 'coupled' }))), [
    'model-1',
    'medium',
  ]);
  const args = cliArgs(s, w);
  assert.equal(args[args.indexOf('--model') + 1], 'model-3');
  assert.ok(args.includes('model_reasoning_effort="high"'));
});

test('all combinations honor advertised efforts, even when several tiers share one model', () => {
  const s = fixture();
  for (const supported of [
    ['low', 'high'],
    ['medium'],
    ['xhigh', 'high', 'medium'],
    ['low', 'xhigh'],
  ] as Model['efforts'][]) {
    s.catalog = [{ ...models[0], efforts: supported }];
    for (const difficulty of tiers)
      for (const reasoning of ['direct', 'sequential', 'coupled', 'exploratory'] as const)
        for (const verification of ['objective', 'judgment', 'limited'] as const) {
          const selection = route(s, job({ difficulty, reasoning, verification }));
          assert.ok(supported.includes(selection.effort));
          assert.ok(selection.targetEffort);
        }
  }
});

test('read-only manager preview follows saved pins and retry evidence without persisting or dispatching', async () => {
  const store = new Store(':memory:');
  try {
    const s = fixture();
    const w = start(s, job());
    finish(s, w, blocked('reasoning'));
    s.settings.routing = { standard: { model: 'model-3' } };
    store.save(s);
    const load = async () => ({ models, binary: 'unused' });
    const before = store.get(s.id);
    const request = managerInput.parse({ id: s.id, preview: job({ retryOf: w.key }) });
    const info = await inspectManager(store, request, load);
    assert.equal(info.preview?.model, 'model-3');
    assert.equal(info.planner?.reason.includes('Blocker review'), true);
    assert.deepEqual(info.preview, route(before, request.preview!));
    assert.deepEqual(store.get(s.id), before);
    assert.equal((await inspectManager(store, { preview: job() }, load)).preview?.effort, 'low');
    assert.equal(store.rows().length, 1);
  } finally {
    store.close();
  }
});

test('both planner schemas request routing signals, the worker schema requests a blocker type', () => {
  const schemas = JSON.parse(JSON.stringify(outputSchemas()));
  for (const schema of [schemas.planner, schemas['direct-planner']]) {
    const fields = schema.properties.assignments.items.properties.workload.required;
    assert.ok(fields.includes('verification') && fields.includes('reasoning'));
  }
  assert.ok(schemas.worker.required.includes('blocker'));
});

test('waivers and successful substitutes end implicit retry escalation without hiding the prior run', () => {
  for (const waive of [false, true]) {
    const s = fixture();
    const first = start(s, job());
    finish(s, first, blocked('reasoning'));
    assert.equal(route(s, job()).tier, 'standard');
    if (waive) control(s, { id: s.id, action: 'steer', instruction: 'No longer needed', waive: [first.key] });
    else finish(s, start(s, { ...job({}, 'Different approach'), resolves: [first.key] }), ok);
    assert.equal(first.status, 'blocked');
    assert.equal(route(s, job()).tier, 'routine');
    assert.equal(route(s, job()).workload.retryOf, '');
  }
});

test('a self-rated objective task alone cannot lower effort without a reported check', () => {
  const s = fixture();
  finish(s, start(s, job()), { output: { status: 'done', summary: 'Claim only', artifacts: [] } });
  assert.equal(choosePlanner(s).effort, 'medium');
});

test('a new direction is reviewed once and does not keep later input recovery at high effort', () => {
  const s = fixture();
  finish(s, start(s, job()), ok);
  control(s, { id: s.id, action: 'steer', instruction: 'Use the revised source.' });
  const revision = nextPlan(s)!;
  assert.equal(revision.plannerEffort, 'high');
  finish(s, revision, assign([job({}, 'Check revised source')]));
  finish(s, workers(s)[0], blocked('input'));
  const recovery = nextPlan(s)!;
  assert.equal(recovery.plannerDemand?.phase, 'Blocker review');
  assert.equal(recovery.plannerEffort, 'medium');
});

test('an exploratory high-impact decision, controls and the original catalog remain distinct', () => {
  const s = fixture();
  finish(s, start(s, job({ difficulty: 'critical', reasoning: 'exploratory', highImpact: true })), ok);
  assert.deepEqual(pair(choosePlanner(s)), ['model-2', 'xhigh']);
  s.settings.adaptivePlanner = false;
  s.settings.plannerEffort = 'low';
  assert.deepEqual(pair(choosePlanner(s)), ['model-2', 'low']);
  assert.deepEqual(s.catalog, models);
});

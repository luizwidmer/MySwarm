import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { create, active, workers, validateBatch, begin, type Outcome, type Command } from '../src/domain.js';
import { Engine } from '../src/engine.js';
import { prompt } from '../src/prompts.js';
import { cliArgs } from '../src/cli.js';

const input = { title: 'Book launch', goal: 'Prepare the book release', workspace: process.cwd(), slots: 2 };
const a = (task: string, ...owns: string[]) => ({
  role: task,
  task,
  owns,
  workload: {
    difficulty: 'standard' as const,
    reason: 'Single assignment',
    visual: false,
    highImpact: false,
    retryOf: '',
  },
});
const decision = (action: string, ...assignments: ReturnType<typeof a>[]) => ({
  output: { action, assignments, summary: action + ' summary' },
});
const reviews = () => ({
  output: { ...decision('assign', a('Draft'), a('Figures')).output, waitForBatch: true },
});
const singleReview = () => ({
  output: { ...decision('assign', a('Draft')).output, waitForBatch: true },
});
const done = (text: string) => ({ output: { status: 'done', summary: text, artifacts: [] } });
function setup(options: Partial<Parameters<typeof create>[0]> = {}) {
  const store = new Store(':memory:');
  const s = create({ ...input, ...options });
  s.catalog = [{ id: 'fixture', label: 'test', description: 'test', isDefault: true, efforts: ['medium'] }];
  store.save(s);
  const act = (action: Command['action'], extras: Partial<Command> = {}) =>
    store.apply({ action, id: s.id, ...extras });
  const { token } = act('start');
  const jobs = new Map<string, (value: Outcome) => void>();
  const killed = new Set<string>();
  const engine = new Engine(store, s.id, token!, (state, run, resolve) => {
    jobs.set(run.key, resolve);
    return {
      stop() {
        killed.add(run.key);
      },
    };
  });
  const tick = () => engine.tick();
  const get = () => store.get(s.id);
  const complete = (key: string, v: Outcome) => {
    jobs.get(key)!(v);
    tick();
  };
  tick();
  return { store, act, tick, get, complete, jobs, killed, engine };
}

test('the last planner turn can launch accepted work even with an unused slot', () => {
  const f = setup({ slots: 2, maxPlans: 1, maxWorkers: 2 });
  const starts: string[] = [];
  const e = new Engine(f.store, f.get().id, f.engine.token, (_s, r) => ({
    start: () => {
      starts.push(r.key);
    },
    stop: () => {},
  }));
  e.outcomes.set('P1', decision('assign', a('Only one')));
  e.tick();
  assert.deepEqual(starts, ['W1']);
  assert.equal(f.get().status, 'running');
  e.outcomes.set('W1', done('ok'));
  e.tick();
  assert.equal(f.get().status, 'attention');
  assert.match(f.get().summary, /Planner turn limit/);
  assert.equal(f.get().runs.at(-1)?.result, 'ok');
  assert.deepEqual(starts, ['W1']);
  f.store.close();
});

test('rollback prevents a worker from receiving its prompt before PID persistence', () => {
  const f = setup();
  const started: string[] = [],
    stopped: string[] = [];
  const engine = new Engine(f.store, f.get().id, f.engine.token, (_s, r) => ({
    pid: 12345,
    start: () => {
      started.push(r.key);
    },
    stop: () => {
      stopped.push(r.key);
    },
  }));
  engine.outcomes.set('P1', decision('assign', a('New work')));
  const save = f.store.save.bind(f.store);
  f.store.save = (s) => {
    save(s);
    throw Error('Injected save error');
  };
  assert.throws(() => engine.tick(), /Injected save error/);
  assert.deepEqual(started, []);
  // The reservation is rolled back before delivery. No speculative planner was staged.
  assert.deepEqual(stopped, ['W1']);
  assert.equal(f.get().runs.length, 1);
  f.store.close();
});

test('a settings update cannot lose a steering request while all workers are busy', () => {
  const f = setup();
  f.complete('P1', reviews());
  f.act('steer', { instruction: 'Prioritize the corrections.' });
  f.tick();
  f.act('configure', { settings: { timeoutMinutes: 15 } });
  f.complete('P2', decision('wait'));
  const s = f.get();
  assert.equal(workers(s).length, 2);
  assert.equal(s.runs.at(-1)?.key, 'P3');
  assert.match(prompt(s, s.runs.at(-1)!), /Prioritize the corrections/);
  f.complete('P3', decision('wait'));
  assert.equal(f.get().reviewOrder, false);
});

test('the worker report survives long artifact entries and remains bounded', () => {
  const f = setup();
  f.complete('P1', reviews());
  const artifacts = ['A'.repeat(750), 'B'.repeat(600)];
  f.complete('W1', { output: { status: 'done', summary: 'Findings saved', artifacts } });
  assert.deepEqual(f.get().runs[1].artifacts, artifacts);
  f.complete('W2', { output: { status: 'done', summary: 'More findings', artifacts: ['C'.repeat(20000)] } });
  const s = f.get();
  assert.equal(s.runs[2].status, 'done');
  assert.match(s.runs[2].artifacts![0], /truncated/);
  assert.match(prompt(s, s.runs.at(-1)!), /More findings/);
});

test('a planner wait can coalesce later worker returns after a blocker', () => {
  const f = setup({ slots: 3 });
  f.complete('P1', {
    output: { ...decision('assign', a('One'), a('Two'), a('Three')).output, waitForBatch: true },
  });
  f.complete('W1', { error: 'Blocked' });
  f.complete('P2', { output: { ...decision('wait').output, waitForBatch: true } });
  f.complete('W2', done('two'));
  assert.equal(f.jobs.has('P3'), false);
  f.complete('W3', done('three'));
  assert.equal(f.jobs.has('P3'), true);
});

test('a persisted ask stays paired with its answer after restart and later summaries', () => {
  const f = setup({ slots: 1 });
  const question = 'Which release should we use, hardcover or paperback?';
  f.complete('P1', { output: { ...decision('ask').output, summary: question } });
  assert.equal(f.get().status, 'attention');
  assert.equal(f.get().owner, undefined);
  const instruction = 'the second option';
  const { token } = f.act('start', { instruction });
  assert.ok(token);
  assert.notEqual(f.get().summary, question);
  const engine = new Engine(f.store, f.get().id, token, f.engine.launch);
  engine.tick();
  const checkContext = (key: string) => {
    const s = f.get();
    const run = s.runs.at(-1)!;
    assert.equal(run.key, key);
    const packet = JSON.parse(prompt(s, run).split('\n').at(-1)!);
    assert.deepEqual(packet.orders, [{ question, instruction }]);
  };
  checkContext('P2');
  f.jobs.get('P2')!(decision('assign', a('Review the selected release')));
  engine.tick();
  checkContext('W1');
  f.jobs.get('W1')!(done('Review finished'));
  engine.tick();
  checkContext('P3');
});

test('batch waiting suppresses spare-slot refill and combines independently returned reports', () => {
  const f = setup({ slots: 3, maxPlans: 2 });
  f.complete('P1', reviews());
  assert.equal(f.get().waitForBatch, true);
  assert.deepEqual([...f.jobs.keys()], ['P1', 'W1', 'W2']);
  f.complete('W2', { output: { ...done('Figures checked').output, artifacts: ['tables.csv'] } });
  f.tick();
  assert.deepEqual(
    active(f.get()).map((r) => r.key),
    ['W1'],
  );
  assert.equal(f.jobs.has('P2'), false);
  f.complete('W1', done('Draft checked'));
  const s = f.get();
  assert.equal(s.runs.at(-1)?.key, 'P2');
  const packet = prompt(s, s.runs.at(-1)!);
  for (const evidence of ['Figures checked', 'tables.csv', 'Draft checked'])
    assert.ok(packet.includes(evidence));
  f.complete('P2', decision('complete'));
  assert.equal(f.get().status, 'complete');
});

test('an exhausted worker budget saves the last planner turn for all reports', () => {
  const f = setup({ slots: 3, maxWorkers: 3, maxPlans: 2 });
  f.complete('P1', decision('assign', a('Draft'), a('Figures'), a('Sources')));
  f.complete('W2', done('Figures ready'));
  f.tick();
  f.complete('W1', done('Draft ready'));
  f.tick();
  assert.deepEqual([...f.jobs.keys()], ['P1', 'W1', 'W2', 'W3']);
  assert.equal(f.get().wake, false);
  f.complete('W3', done('Sources ready'));
  assert.equal(f.get().runs.at(-1)?.key, 'P2');
  f.complete('P2', decision('complete'));
  assert.equal(f.get().status, 'complete');
});

test('a routine success preserves a pending blocker review at the worker limit', () => {
  const f = setup({ slots: 3, maxWorkers: 3 });
  f.complete('P1', decision('assign', a('Draft'), a('Figures'), a('Sources')));
  f.complete('W1', { output: { status: 'blocked', summary: 'Missing notes', artifacts: [] } });
  assert.ok(f.jobs.has('P2'));
  f.complete('W2', done('Figures ready'));
  assert.equal(f.killed.size, 0);
  f.complete('P2', decision('wait'));
  f.tick();
  assert.equal(f.jobs.has('P3'), false);
  f.complete('W3', done('Sources ready'));
  assert.ok(f.jobs.has('P3'));
});

test('a planner follow-up referencing a completed worker launches a fresh worker', () => {
  const f = setup({ slots: 1, maxWorkers: 2 });
  f.complete('P1', decision('assign', a('Draft')));
  f.complete('W1', done('Draft ready'));
  const followUp = a('Revise draft');
  followUp.workload.retryOf = 'W1';
  f.complete('P2', decision('assign', followUp));
  const s = f.get();
  assert.ok(f.jobs.has('W2'), s.summary);
  assert.equal(workers(s)[0].route?.workload.retryOf, '');
  f.complete('W2', done('Draft revised'));
  f.complete('P3', decision('complete'));
  assert.equal(f.get().status, 'complete');
});

test('omitted and false waitForBatch allow dynamic refill as soon as a slot opens', () => {
  for (const options of [{}, { waitForBatch: false }]) {
    const f = setup();
    f.complete('P1', { output: { ...decision('assign', a('Draft'), a('Figures')).output, ...options } });
    f.complete('W2', done('Checked'));
    f.complete('P2', decision('assign', a('Sources')));
    assert.deepEqual(
      workers(f.get()).map((w) => w.key),
      ['W1', 'W3'],
    );
  }
});

test('worker runs retain selected input names and default omitted inputs to an empty list', () => {
  const f = setup();
  const inputs = ['résumé.md', 'notes.txt'];
  f.complete('P1', {
    output: { ...reviews().output, assignments: [{ ...a('Draft'), inputs }, a('Figures')] },
  });
  assert.deepEqual(
    workers(f.get()).map((w) => w.inputs),
    [inputs, []],
  );
  const g = setup();
  g.complete('P1', {
    output: { ...singleReview().output, assignments: [{ ...a('Draft'), inputs: [42] }] },
  });
  assert.equal(g.get().status, 'attention');
  assert.equal(workers(g.get()).length, 0);
});

test('a single read-only batch persists one 15 second deadline across steers and ticks', (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = setup({ slots: 1 });
  f.complete('P1', singleReview());
  assert.ok(f.jobs.has('W1'));
  f.act('steer', { instruction: 'Check citations' });
  const deadline = now + 15_000;
  assert.equal(f.get().steerDeadline, deadline);
  f.tick();
  now = deadline - 1;
  f.act('steer', { instruction: 'Include page numbers' });
  f.tick();
  assert.equal(f.get().steerDeadline, deadline);
  assert.equal(f.jobs.has('P2'), false);
  now = deadline;
  f.tick();
  const s = f.get();
  assert.equal(s.steerDeadline, undefined);
  assert.equal(s.runs.at(-1)?.key, 'P2');
  assert.deepEqual(
    s.orders.map((o) => o.text),
    ['Check citations', 'Include page numbers'],
  );
  assert.equal(f.killed.size, 0);
  assert.equal(workers(s).length, 1);
});

test('the last report wakes deferred steering immediately, including blockers and failures', () => {
  for (const outcome of [
    done('Review finished'),
    { output: { status: 'blocked', summary: 'Missing notes', artifacts: [] } },
    { error: 'Worker failed' },
  ]) {
    const f = setup();
    f.complete('P1', reviews());
    f.complete('W1', done('Draft ready'));
    f.act('steer', { instruction: 'Summarize both reviews' });
    f.tick();
    assert.equal(f.jobs.has('P2'), false);
    f.complete('W2', outcome);
    const s = f.get();
    assert.equal(s.steerDeadline, undefined);
    assert.equal(s.runs.at(-1)?.key, 'P2');
    const packet = prompt(s, s.runs.at(-1)!);
    assert.ok(packet.includes('Summarize both reviews'));
    assert.ok(packet.includes(s.runs[2].result!));
  }
});

test('pause, stop and interrupt clear deferred steering and keep the order for review', () => {
  for (const action of ['pause', 'stop', 'interrupt'] as const) {
    const f = setup({ slots: 1 });
    f.complete('P1', singleReview());
    f.act('steer', { instruction: 'Use the revised scope' });
    assert.ok(f.get().steerDeadline);
    f.act(action, action === 'interrupt' ? { worker: 'W1' } : {});
    f.tick();
    assert.equal(f.get().steerDeadline, undefined);
    assert.equal(f.jobs.has('P2'), false);
    assert.equal(f.killed.has('W1'), action !== 'pause');
    if (action !== 'interrupt') f.act('start');
    f.tick();
    assert.equal(f.jobs.has('P2'), action === 'pause');
    if (action !== 'pause') {
      f.complete('W1', done('Obsolete'));
      assert.equal(f.get().runs[1].status, 'interrupted');
      assert.ok(f.jobs.has('P2'));
    }
    assert.equal(f.get().orders.at(-1)?.text, 'Use the revised scope');
  }
});

test('writes and implicit worker-budget waits keep steering immediate', () => {
  const f = setup({ access: 'workspace-write', slots: 1 });
  f.complete('P1', { output: { ...singleReview().output, assignments: [a('Draft', 'draft.md')] } });
  f.act('steer', { instruction: 'Review scope' });
  f.tick();
  assert.ok(f.jobs.has('P2'));
  const g = setup({ maxWorkers: 2 });
  g.complete('P1', reviews());
  g.complete('W1', { error: 'Missing source' });
  g.complete('P2', decision('wait'));
  g.act('steer', { instruction: 'Review scope' });
  g.tick();
  assert.ok(g.jobs.has('P3'));
});

test('steering and worker problems break a batch wait without stopping peers', () => {
  const f = setup();
  f.complete('P1', reviews());
  f.act('steer', { instruction: 'Recheck scope' });
  f.tick();
  assert.equal(f.get().runs.at(-1)?.key, 'P2');
  assert.equal(workers(f.get()).length, 2);
  assert.equal(f.killed.size, 0);

  for (const outcome of [
    { output: { status: 'blocked', summary: 'Missing tables', artifacts: [] } },
    { error: 'Missing tables' },
  ]) {
    const g = setup();
    g.complete('P1', reviews());
    g.complete('W2', outcome);
    const s = g.get();
    assert.equal(s.runs.at(-1)?.key, 'P2');
    assert.match(prompt(s, s.runs.at(-1)!), /Missing tables/);
    assert.equal(workers(s)[0].key, 'W1');
    assert.equal(g.killed.size, 0);
  }
});

test('a batch interruption waits for the actual worker exit before planner review', () => {
  const f = setup({ slots: 3 });
  f.complete('P1', reviews());
  f.act('interrupt', { worker: 'W1' });
  f.tick();
  assert.deepEqual([...f.killed], ['W1']);
  assert.equal(f.jobs.has('P2'), false);
  f.complete('W1', done('obsolete'));
  const s = f.get();
  assert.equal(s.runs[1].status, 'interrupted');
  assert.equal(s.runs.at(-1)?.key, 'P2');
  assert.equal(workers(s)[0].key, 'W2');
});

test('planner fans out and synthesizes returned reports, one supervisor owns all turns', () => {
  const f = setup();
  assert.equal(f.get().runs.length, 1);
  assert.throws(() => f.act('start'), /Already/);
  f.complete('P1', decision('assign', a('Review'), a('Edit')));
  assert.equal(workers(f.get()).length, 2);
  assert.equal(f.jobs.size, 3);
  f.complete('W1', done('Release notes'));
  const current = f.get();
  assert.match(prompt(current, current.runs.at(-1)!), /Release notes/);
  f.complete('P2', decision('wait'));
  f.complete('W2', done('Checks passed'));
  f.complete('P3', decision('complete'));
  assert.equal(f.get().status, 'complete');
  assert.equal(f.get().owner, undefined);
  assert.equal(active(f.get()).length, 0);
  assert.equal(f.tick(), false);
});
test('steering invalidates earlier decisions even with a pending result', () => {
  const f = setup();
  f.jobs.get('P1')!(decision('assign', a('Old work')));
  f.act('steer', { instruction: 'New scope' });
  f.tick();
  assert.equal(f.get().runs[0].status, 'discarded');
  assert.equal(workers(f.get()).length, 0);
  assert.match(prompt(f.get(), f.get().runs.at(-1)!), /New scope/);
  f.complete('P2', decision('assign', a('New A'), a('New B')));
  assert.equal(workers(f.get()).length, 2);
});
test('central chat can steer a full swarm without consuming an extra worker slot', () => {
  const f = setup();
  f.complete('P1', decision('assign', a('First'), a('Second')));
  f.act('steer', { instruction: 'Prioritize the final synthesis.' });
  f.tick();
  const s = f.get();
  assert.equal(workers(s).length, 2);
  assert.equal(s.runs.at(-1)?.key, 'P2');
  assert.match(prompt(s, s.runs.at(-1)!), /"available":0/);
  f.complete('P2', decision('wait'));
  assert.equal(f.get().status, 'running');
  assert.equal(f.killed.size, 0);
});

test('pause/resume cannot publish a pre-pause plan', () => {
  const f = setup();
  f.act('pause');
  f.act('start');
  f.tick();
  assert.ok(f.killed.has('P1'));
  f.complete('P1', decision('assign', a('Old')));
  assert.deepEqual(
    active(f.get()).map((r) => r.key),
    ['P2'],
  );
});
test('pause drains workers and does not refill, even with a new direction', () => {
  const f = setup();
  f.complete('P1', decision('assign', a('One'), a('Two')));
  f.act('pause');
  f.act('steer', { instruction: 'After resume' });
  f.tick();
  assert.equal(f.killed.size, 0);
  f.complete('W2', done('ok'));
  f.complete('W1', done('ok'));
  assert.equal(f.get().status, 'paused');
  assert.equal(active(f.get()).length, 0);
  assert.equal(f.get().owner, undefined);
});
test('interrupting a worker retains peer results and triggers planner review', () => {
  const f = setup();
  f.complete('P1', decision('assign', a('One'), a('Two')));
  f.act('interrupt', { worker: 'W1' });
  f.tick();
  assert.deepEqual([...f.killed], ['W1']);
  f.complete('W1', done('stale'));
  assert.equal(f.get().runs[1].status, 'interrupted');
  assert.equal(workers(f.get())[0].key, 'W2');
  assert.equal(f.get().runs.at(-1)?.kind, 'planner');
});
test('pause all waits for actual exits, leaves completed swarms alone', () => {
  const f = setup();
  f.complete('P1', decision('assign', a('One'), a('Two')));
  const b = create(input),
    c = create(input);
  c.status = 'complete';
  f.store.save(b);
  f.store.save(c);
  f.store.stopAll();
  f.tick();
  assert.equal(f.killed.size, 2);
  assert.equal(active(f.get()).length, 2);
  f.complete('W1', {});
  f.complete('W2', {});
  assert.equal(f.store.get(b.id).status, 'paused');
  assert.equal(f.store.get(c.id).status, 'complete');
  assert.ok(f.store.all().every((s) => active(s).length === 0));
});
test('plan, worker and write limits fail atomically', () => {
  for (const p of [
    decision('assign', a('one'), a('two'), a('three')),
    decision('assign', a('same'), a('same')),
    decision('wait'),
    decision('assign'),
    decision('assign', a('writer', 'x')),
    { output: { ...reviews().output, waitForBatch: 'true' } },
    { output: { action: 'bogus' } },
  ]) {
    const f = setup();
    f.complete('P1', p);
    assert.equal(f.get().status, 'attention');
    assert.equal(f.jobs.size, 1);
  }
  const f = setup({ maxPlans: 1, maxWorkers: 1 });
  f.complete('P1', decision('assign', a('ok')));
  f.complete('W1', done('ok'));
  assert.equal(f.get().status, 'attention');
  const g = setup({ maxWorkers: 1 });
  g.complete('P1', decision('assign', a('x'), a('y')));
  assert.equal(g.get().status, 'attention');
});
test('owned paths must be explicit, relative, disjoint and within one writable swarm', () => {
  const f = setup({ access: 'workspace-write' }),
    s = f.get();
  for (const path of ['../bad', 'C:/other', 'folder/*', '.git/HEAD', '.', process.cwd()])
    assert.throws(() => validateBatch(s, [a('x', path)]));
  assert.throws(() => validateBatch(s, [a('x', 'src'), a('y', 'src/app.ts')]), /overlap/);
  validateBatch(s, [a('x', 'src/a.ts'), a('y', 'src/b.ts')]);
  const other = create({ ...input, access: 'workspace-write' });
  f.store.save(other);
  assert.throws(() => f.store.apply({ action: 'start', id: other.id }), /Another/);
  assert.equal(f.store.get(other.id).status, 'ready');
});
test('read-only planner and scoped workers use distinct sandbox settings', () => {
  const s = create({ ...input, access: 'workspace-write' });
  for (const [job, mode] of [
    [begin(s), 'read-only'],
    [begin(s, a('review')), 'read-only'],
    [begin(s, a('write', 'notes.md')), 'workspace-write'],
  ] as const) {
    const args = cliArgs(s, job);
    assert.equal(args[args.indexOf('--sandbox') + 1], mode);
    assert.ok(args.includes('--ignore-user-config'));
    assert.equal(args.at(-1), '-');
  }
});
test('stale lease is surfaced and never auto-replays work', () => {
  const f = setup();
  const s = f.get();
  s.beat = 0;
  f.store.save(s);
  f.store.recover();
  assert.equal(f.get().status, 'attention');
  assert.equal(f.get().runs[0].status, 'interrupted');
  assert.equal(f.tick(), false);
  assert.equal(f.jobs.size, 1);
});
test('capacity changes do not terminate running workers or overbook', () => {
  const f = setup();
  f.complete('P1', decision('assign', a('x'), a('y')));
  f.act('configure', { settings: { slots: 1, plannerModel: null } });
  f.tick();
  assert.equal(f.killed.size, 0);
  f.complete('W1', done('x'));
  assert.equal(f.get().runs.length, 3);
  f.act('configure', { settings: { slots: 3 } });
  f.tick();
  assert.equal(f.get().runs.at(-1)?.key, 'P2');
  f.complete('P2', decision('complete'));
  assert.equal(f.get().status, 'attention');
});

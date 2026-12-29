import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  active,
  begin,
  control,
  count,
  create,
  finish,
  nextPlan,
  validateBatch,
  workers,
  type Assignment,
  type Command,
  type Outcome,
  type Swarm,
} from '../src/domain.js';
import { Engine } from '../src/engine.js';
import { Store } from '../src/store.js';
import { unresolved } from '../src/workflow.js';

function state(options: Partial<Parameters<typeof create>[0]> = {}) {
  const s = create({ title: 'Workflow', goal: 'Review evidence', workspace: process.cwd(), ...options });
  s.catalog = [
    { id: 'fixture', label: 'Fixture', isDefault: true, description: '', efforts: ['low', 'medium', 'high'] },
  ];
  control(s, { id: s.id, action: 'start' });
  return s;
}

function task(task: string, extra: Partial<Assignment> = {}): Assignment {
  return {
    task,
    role: 'Review',
    owns: [],
    workload: { difficulty: 'standard', visual: false, highImpact: false, reason: 'Check', retryOf: '' },
    ...extra,
  };
}

const decision = (action: string, extra = {}) => ({
  output: { action, summary: 'Decision', assignments: [], ...extra },
});
const assign = (...assignments: Assignment[]) => decision('assign', { assignments, waitForBatch: true });
const done = (summary = 'Checked') => ({ output: { summary, status: 'done', artifacts: ['review.md'] } });
const blocked = { output: { summary: 'No evidence', status: 'blocked', artifacts: [] } };
function act(s: Swarm, action: Command['action'], extra: Partial<Command> = {}) {
  control(s, { id: s.id, action, ...extra });
}
function decide(s: Swarm, outcome: Outcome) {
  const planner = nextPlan(s);
  assert.ok(planner);
  finish(s, planner, outcome);
  return planner;
}

test('handoff lists unresolved workers and missing files, and acceptance is explicit and reversible by reopening', () => {
  assert.throws(() => state({ requiredFiles: ['../outside'] }), /relative/);
  const s = state({ requiredFiles: ['src/domain.ts', 'src', 'missing-workflow-output.txt'] });
  decide(s, assign(task('First'), task('Second')));
  finish(s, s.runs[1], blocked);
  finish(s, s.runs[2], { error: 'Input unavailable' });
  decide(s, decision('complete'));
  assert.equal(s.status, 'attention');
  assert.match(s.summary, /W1, W2/);
  assert.match(s.summary, /src, missing-workflow-output.txt/);
  assert.doesNotMatch(s.summary, /domain.ts/);
  assert.throws(() => act(s, 'accept'), /handoff/);
  s.requiredFiles = ['src/domain.ts'];
  act(s, 'start', { waive: ['W1','W2'], instruction: 'Waive W1 and W2. The remaining file is sufficient.' });
  const handoff = decide(
    s,
    decision('complete', { keys: ['W1', 'W2'], summary: 'Central waived W1 and W2.' }),
  );
  assert.deepEqual(handoff.resolves, ['W1', 'W2']);
  assert.equal(s.status, 'complete');
  assert.equal(s.acceptedAt, undefined);
  s.requiredFiles.push('missing-workflow-output.txt');
  assert.throws(() => act(s, 'accept'), /Missing required files/);
  s.requiredFiles.pop();
  act(s, 'accept');
  assert.ok(s.acceptedAt);
  act(s, 'archive');
  assert.equal(s.archived, true);
  assert.throws(() => act(s, 'start', { instruction: 'Revise' }), /Restore/);
  act(s, 'restore');
  act(s, 'steer', { instruction: 'Revise' });
  assert.equal(s.status, 'paused');
  assert.equal(s.acceptedAt, undefined);
  act(s, 'start');
  assert.throws(() => act(s, 'archive'), /Pause/);
  decide(s, decision('complete'));
  act(s, 'accept');
  act(s, 'start', { instruction: 'Revise again' });
  assert.equal(s.acceptedAt, undefined);
});

test('only successful retries and replacements clear earlier blockers, including retry chains', () => {
  const s = state();
  decide(s, assign(task('Check', { inputs: ['brief.txt'] })));
  finish(s, workers(s)[0], blocked);
  decide(s, assign(task('Check')));
  const retry = workers(s)[0];
  assert.deepEqual(retry.inputs, ['brief.txt']);
  assert.deepEqual(retry.resolves, ['W1']);
  finish(s, retry, { error: 'Still unavailable' });
  assert.deepEqual(
    unresolved(s).map((r) => r.key),
    ['W1', 'W2'],
  );
  decide(s, assign(task('Substitute', { resolves: ['W2'] })));
  assert.equal(unresolved(s).length, 2);
  finish(s, workers(s)[0], done());
  assert.deepEqual(unresolved(s), []);
  decide(s, decision('complete'));
  assert.equal(s.status, 'complete');
});

test('dependencies require prior success and invalid references reject a whole batch', () => {
  const s = state();
  decide(s, assign(task('A'), task('B', { dependsOn: ['W1'] })));
  assert.equal(count(s, 'worker'), 0);
  assert.match(s.summary, /Dependency W1/);
  act(s, 'start');
  decide(s, assign(task('A')));
  const dependent = task('B', { dependsOn: ['W1'] });
  assert.throws(() => validateBatch(s, [dependent]), /Dependency/);
  finish(s, workers(s)[0], blocked);
  assert.throws(() => validateBatch(s, [dependent]), /Dependency/);
  assert.throws(() => validateBatch(s, [task('C', { resolves: ['W99'] })]), /W99/);
  decide(s, assign(task('A')));
  finish(s, workers(s)[0], done());
  decide(s, assign(task('B', { dependsOn: ['W2'], resolves: [] })));
  assert.deepEqual(workers(s)[0].dependsOn, ['W2']);
});

test('summaries at 7999/8000/8001, long labels and mixed invalid fields keep bounded evidence', () => {
  for (const length of [7999, 8000, 8001]) {
    const s = state();
    const summary = 'x'.repeat(length - 4) + 'tail';
    const a = task('Review', { role: 'r'.repeat(65) });
    a.workload.reason = 'z'.repeat(301);
    decide(s, assign(a));
    const worker = workers(s)[0];
    assert.match(worker.role, /truncated/);
    assert.match(worker.route!.workload.reason, /truncated/);
    finish(s, worker, done(summary));
    assert.deepEqual(worker.artifacts, ['review.md']);
    const planner = decide(s, decision('complete', { summary }));
    for (const r of [worker, planner]) {
      assert.equal(r.status, 'done');
      assert.equal(r.result!.length, Math.min(length, 8000));
      if (length > 8000) assert.match(r.result!, /truncated.*tail$/);
      else assert.equal(r.result, summary);
    }
  }
  const s = state();
  const w = begin(s, task('Check'));
  finish(s, w, { output: { status: 'invalid', summary: 'Useful text', artifacts: ['a', 42, 'b'] } });
  assert.equal(w.status, 'failed');
  assert.deepEqual(w.artifacts, ['a', 'b']);
  assert.match(w.result!, /Useful text/);
  const refs = begin(s, task('References'));
  finish(s, refs, {
    output: { status: 'done', summary: 'Checked', artifacts: ['x'.repeat(16000), 'short.md'] },
  });
  assert.ok(refs.artifacts?.includes('short.md'));
  assert.ok(refs.artifacts!.join('').length <= 15000);
  assert.match(refs.artifacts!.join(''), /truncated/);
  decide(s, decision('assign', { assignments: [{ ...task('Check'), inputs: [42] }] }));
  assert.match(s.summary, /assignments\.0\.inputs\.0/);
  assert.doesNotMatch(s.summary, /"code":/);
});

test('optimistic checks compare only supplied fields and normalize absent automatic selections', () => {
  const s = state({ routing: { standard: { model: 'fixture' } } });
  assert.equal(s.settings.priority, 5);
  assert.equal(s.settings.adaptivePlanner, true);
  assert.equal(s.settings.tokenBudget, 0);
  const expectedSettings = { routing: { standard: { effort: null } }, plannerModel: null };
  act(s, 'configure', { settings: { priority: 9 }, expectedSettings });
  for (const expected of [{ priority: 5 }, { routing: { standard: { model: null } } }]) {
    const before = structuredClone(s);
    assert.throws(
      () => act(s, 'configure', { expectedSettings: expected, settings: { slots: 1 } }),
      /conflict/,
    );
    assert.deepEqual(s, before);
  }
  assert.throws(() => act(s, 'configure', { settings: { priority: 10 } }));
});

test('future configuration preserves the final planner turn, batch and deferred deadline', () => {
  const s = state({ maxPlans: 1 });
  const p = nextPlan(s)!;
  act(s, 'configure', { settings: { timeoutMinutes: 8 } });
  assert.equal(p.cancel, undefined);
  finish(s, p, decision('complete'));
  assert.equal(s.status, 'complete');
  const batch = state();
  decide(batch, assign(task('A')));
  act(batch, 'configure', { settings: { timeoutMinutes: 9 } });
  assert.equal(nextPlan(batch), undefined);
  act(batch, 'steer', { instruction: 'Review citations' });
  const deadline = batch.steerDeadline;
  assert.ok(deadline);
  act(batch, 'configure', { settings: { priority: 7, timeoutMinutes: 10 } });
  assert.equal(batch.steerDeadline, deadline);
  assert.equal(nextPlan(batch), undefined);
  assert.equal(workers(batch)[0].orderCount, 0);
  finish(batch, workers(batch)[0], done());
  assert.equal(nextPlan(batch)?.orderCount, 1);
});

test('steering modes defer only eligible reports, and urgent changes are immediate', () => {
  for (const steerMode of ['batch', 'immediate', 'adaptive'] as const) {
    const s = state({ steerMode });
    decide(s, assign(task('A')));
    act(s, 'steer', { instruction: 'Update citations' });
    assert.equal(!!s.steerDeadline, steerMode === 'adaptive');
    assert.equal(!!nextPlan(s), steerMode === 'immediate');
    act(s, 'steer', { instruction: 'Urgent correction' });
    assert.equal(s.steerDeadline, undefined);
    assert.equal(s.wake, true);
  }
});

test('a bounded retrieval requests the original evidence for one planner pass without another worker', () => {
  const s = state({ tokenBudget: 2 });
  decide(s, assign(task('Review')));
  finish(s, workers(s)[0], { ...done('Evidence'), tokens: 3 });
  decide(s, decision('retrieve', { keys: ['W1'] }));
  assert.deepEqual(s.evidenceKeys, ['W1']);
  const p = nextPlan(s)!;
  assert.ok(p.plannerReason);
  assert.ok(p.plannerEffort);
  assert.equal(count(s, 'worker'), 1);
  assert.ok(s.log.some((e) => /Soft token budget/.test(e.text)));
  finish(s, p, decision('complete', { keys: [] }));
  assert.equal(s.evidenceKeys, undefined);
  assert.equal(s.status, 'complete');
  for (const keys of [[], ['W99'], ['W1', 'W2', 'W3', 'W4', 'W5']]) {
    const other = state();
    decide(other, decision('retrieve', { keys }));
    assert.equal(other.status, 'attention');
  }
});

function fixture(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = state({ slots: 2 });
  s.owner = 'fixture';
  s.beat = Date.now();
  store.save(s);
  const started: string[] = [];
  const engine = new Engine(store, s.id, s.owner, (_state, run) => ({
    start: () => {
      started.push(run.key);
    },
    stop: () => {},
  }));
  const tick = (key?: string, outcome?: Outcome) => {
    if (key && outcome) engine.outcomes.set(key, outcome);
    engine.tick();
    return store.get(s.id);
  };
  return { store, s, started, tick };
}

test('zero grant and queued batches reserve no phantom runs or turns, then resume in waves', (t) => {
  const { store, started, tick, s } = fixture(t);
  let grant = 0;
  store.grant = () => grant;
  assert.equal(tick().capacityWait, true);
  store.apply({ id: s.id, action: 'steer', instruction: 'Review the new brief' });
  assert.equal(tick().runs.length, 0);
  grant = 2;
  tick();
  grant = 0;
  const queued = tick('P1', assign(task('A'), task('B')));
  assert.equal(active(queued).length, 0);
  assert.equal(queued.capacityWait, true);
  assert.equal(tick().runs.length, 1);
  grant = 1;
  assert.equal(workers(tick()).length, 1);
  assert.deepEqual(started, ['P1', 'W1']);
  assert.equal(workers(tick('W1', done())).length, 1);
  assert.deepEqual(started, ['P1', 'W1', 'W2']);
  tick('W2', done());
  assert.deepEqual(started, ['P1', 'W1', 'W2', 'P2']);
  assert.equal(tick('P2', decision('complete')).status, 'complete');
});

test('lowered slots prevent overbooking and pause cancels queued work before release', (t) => {
  const { store, s, started, tick } = fixture(t);
  tick();
  store.apply({ id: s.id, action: 'configure', settings: { slots: 1 } });
  const first = tick('P1', assign(task('A'), task('B')));
  assert.equal(workers(first).length, 1);
  assert.equal(first.pendingAssignments?.length, 1);
  store.apply({ id: s.id, action: 'pause' });
  const paused = tick('W1', done());
  assert.equal(paused.pendingAssignments, undefined);
  assert.equal(paused.status, 'paused');
  assert.deepEqual(started, ['P1', 'W1']);
});

test('a future edit between reservation and release preserves the prompt, a new direction stops it', (t) => {
  for (const steering of [false, true]) {
    const { store, s, tick, started } = fixture(t);
    tick();
    const tx = store.tx.bind(store);
    let inject = true;
    store.tx = <T>(fn: () => T) => {
      const result = tx(fn);
      if (inject) {
        inject = false;
        store.apply(
          steering
            ? { id: s.id, action: 'steer', instruction: 'Change the scope' }
            : { id: s.id, action: 'configure', settings: { timeoutMinutes: 4 } },
        );
      }
      return result;
    };
    const after = tick('P1', assign(task('A')));
    assert.deepEqual(started, steering ? ['P1'] : ['P1', 'W1']);
    assert.equal(workers(after)[0].status, steering ? 'stopping' : 'running');
  }
});

test('a queued refill with no spare grant never starts a speculative planner', (t) => {
  const { store, tick, started } = fixture(t);
  tick();
  store.grant = () => 0;
  tick('P1', decision('assign', { assignments: [task('A')], waitForBatch: false }));
  store.grant = () => 1;
  const only = tick();
  assert.equal(only.wake, false);
  assert.ok(!only.capacityWait);
  assert.ok(!only.pendingAssignments);
  assert.deepEqual(started, ['P1', 'W1']);
  tick('W1', done());
  assert.deepEqual(started, ['P1', 'W1', 'P2']);
});

test('planner cannot invent a waiver by naming a key or claiming central approval', () => {
  const s=state();
  decide(s,assign(task('Check')));
  finish(s,workers(s)[0],blocked);
  decide(s,decision('complete',{keys:['W1'],summary:'Central waived W1.'}));
  assert.equal(s.status,'attention');
  assert.deepEqual(unresolved(s).map(w=>w.key),['W1']);
  assert.throws(()=>act(s,'start',{waive:['W1']}),/reason/);
  assert.throws(()=>act(s,'steer',{waive:['W7'],instruction:'Remove optional scope'}),/W7/);
  act(s,'start',{waive:['W1'],instruction:'External data is no longer required.'});
  decide(s,decision('complete'));
  assert.equal(s.status,'complete');
  assert.deepEqual(s.orders.at(-1)?.waive,['W1']);
});

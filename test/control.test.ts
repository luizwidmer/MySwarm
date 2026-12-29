import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { brief, conditional, dashboard, handoff, issue } from '../src/controller.js';
import { begin, create, type Assignment } from '../src/domain.js';
import type { Model } from '../src/manager.js';
import { Store } from '../src/store.js';

const input = { title: 'Control', goal: 'Verify the handoff.', workspace: process.cwd() };
const job: Assignment = {
  task: 'Check',
  role: 'Reviewer',
  owns: [],
  workload: { reason: 'Review', difficulty: 'standard', visual: false, highImpact: false, retryOf: '' },
};
const models: Model[] = ['swift', 'deep'].map((id) => ({
  id,
  label: id,
  description: '',
  isDefault: id === 'swift',
  efforts: id === 'swift' ? ['medium', 'high'] : ['low', 'medium', 'high'],
}));
const load = async () => ({ binary: 'fixture', models });
function fixture(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create(input);
  store.save(s);
  return { store, s, id: s.id };
}

for (const first of ['report', 'status', 'start']) {
  test(first + ' first preserves a pending question and quarantines only the surviving PID', async (t) => {
    const { store, s, id } = fixture(t);
    s.owner = 'expired';
    s.beat = 0;
    s.status = 'attention';
    s.summary = 'Which edition?';
    Object.assign(begin(s), { status: 'done', askedAfter: 0, ended: Date.now(), result: s.summary });
    begin(s, job).pid = process.pid;
    begin(s, job);
    store.save(s);
    const start = () =>
      assert.rejects(
        issue(store, { id, action: 'start' }, async () => {
          throw Error('Should not discover models');
        }),
        /disconnected.*surviving/,
      );
    if (first === 'start') await start();
    if (first === 'status') dashboard(store, id);
    const report = handoff(store, id, 'P1');
    assert.match(report.supervisorWarning!, /surviving/);
    assert.equal(report.summary, 'Which edition?');
    const current = dashboard(store, id).current!;
    assert.equal(current.connected, false);
    assert.equal(current.supervisorWarning, report.supervisorWarning);
    assert.deepEqual(
      current.runs.map((r) => r.status),
      ['done', 'stopping', 'interrupted'],
    );
    assert.equal(current.runs[0].askedAfter, 0);
    await start();
    const lost = store.get(id);
    assert.equal(lost.revision, s.revision + 1);
    assert.notEqual(lost.owner, 'expired');
    delete lost.runs[1].pid;
    store.save(lost);
    const after = handoff(store, id);
    assert.equal(after.summary, 'Which edition?');
    assert.equal(after.usageSummary.active, 0);
    assert.match(after.supervisorWarning!, /Review/);
    assert.equal(store.get(id).owner, undefined);
    assert.equal(store.get(id).runs.length, 3);
  });
}

test('stale running start requires review first and explicit resume clears the warning', async (t) => {
  const { store, s, id } = fixture(t);
  Object.assign(s, { status: 'running', owner: 'expired', beat: 0, wake: true, pendingAssignments: [job] });
  begin(s);
  store.save(s);
  await assert.rejects(
    issue(store, { id, action: 'start' }, async () => {
      throw Error('Unexpected discovery');
    }),
    /disconnected/,
  );
  const lost = store.get(id);
  assert.equal(lost.status, 'attention');
  assert.equal(lost.pendingAssignments, undefined);
  assert.equal(lost.runs[0].status, 'interrupted');
  const resumed = store.apply({ id, action: 'start' }, models, lost.revision);
  assert.ok(resumed.token);
  assert.equal(resumed.s.supervisorWarning, undefined);
});

test('independent tier leaves merge during discovery, same-field conflicts roll back', async (t) => {
  const { store, s, id } = fixture(t);
  s.settings.routing = { complex: { model: 'deep', effort: 'high' }, routine: { effort: 'low' } };
  store.save(s);
  const patch = { id, action: 'configure', mergeRouting: true } as const;
  const edit = {
    ...patch,
    settings: { routing: { complex: { effort: 'medium' } } },
    expectedSettings: { routing: { complex: { effort: 'high' } } },
  } as const;
  const concurrent = issue(
    store,
    {
      ...patch,
      settings: { routing: { complex: { model: 'swift' } } },
      expectedSettings: { routing: { complex: { model: 'deep' } } },
    },
    load,
  );
  const pending = issue(store, edit, load);
  await Promise.all([concurrent, pending]);
  const saved = store.get(id);
  assert.deepEqual(saved.settings.routing, {
    complex: { model: 'swift', effort: 'medium' },
    routine: { effort: 'low' },
  });
  await assert.rejects(issue(store, edit, load), /conflict.*complex.effort/i);
  assert.deepEqual(store.get(id), saved);
  await issue(store, {
    id,
    action: 'configure',
    settings: { priority: 8 },
    expectedSettings: { priority: 5 },
  });
  await assert.rejects(
    issue(store, { id, action: 'configure', settings: { priority: 0 }, expectedSettings: { priority: 5 } }),
    /conflict.*priority/i,
  );
  assert.equal(store.get(id).settings.priority, 8);
});

test('a pause still wins during a guarded model change', async (t) => {
  const { store, id } = fixture(t);
  const edit = issue(
    store,
    {
      id,
      action: 'configure',
      settings: { plannerEffort: 'medium' },
      expectedSettings: { plannerEffort: null },
    },
    load,
  );
  store.apply({ id, action: 'pause' });
  await assert.rejects(edit, /changed during model discovery/);
  assert.equal(store.get(id).status, 'paused');
});

test('repair clears all retired pins atomically and preserves supported efforts and limits', async (t) => {
  const { store, s, id } = fixture(t);
  s.settings.plannerModel = 'retired';
  s.settings.plannerEffort = 'low';
  s.settings.routing = {
    routine: { model: 'retired', effort: 'low' },
    standard: { model: 'swift', effort: 'low' },
    complex: { model: 'deep', effort: 'high' },
    critical: { effort: 'xhigh' },
  };
  store.save(s);
  await assert.rejects(
    issue(store, { id, action: 'repair' }, async () => ({ binary: 'fixture', models: [] })),
    /No models/,
  );
  assert.deepEqual(store.get(id), s);
  const state = await issue(store, { id, action: 'repair' }, load);
  assert.deepEqual(state.settings, {
    ...s.settings,
    plannerModel: null,
    routing: {
      routine: { model: null, effort: 'low' },
      standard: { model: 'swift', effort: null },
      complex: { model: 'deep', effort: 'high' },
      critical: { effort: null },
    },
  });
  assert.equal(state.revision, s.revision + 1);
  assert.equal(state.status, 'ready');
  assert.equal(state.runs.length, 0);
});

test('full, compact, report and command projections count missing, live and zero-token turns separately', async (t) => {
  const { store, s, id } = fixture(t);
  Object.assign(begin(s), { status: 'done', ended: 1, tokens: 3 });
  Object.assign(begin(s), { status: 'discarded', ended: 2 });
  Object.assign(begin(s, job), {
    status: 'done',
    ended: 3,
    usage: { input: 9, output: 2, cachedInput: 5, commands: 0 },
  });
  Object.assign(begin(s, job), { status: 'done', ended: 4, tokens: 0 });
  begin(s, job);
  store.save(s);
  const full = dashboard(store, id).current!;
  const compact = brief(dashboard(store, id, true).current!, true);
  const command = await issue(store, { id, action: 'configure', settings: { tokenBudget: 12 } });
  for (const state of [full, compact, handoff(store, id), command]) {
    assert.deepEqual(state.usageSummary, {
      known: 14,
      measured: 3,
      missing: 1,
      active: 1,
      cached: 5,
      planner: 3,
      worker: 11,
    });
    assert.equal(state.tokensLowerBound, true);
  }
  assert.equal(compact.tokens, 14);
  assert.ok(!('runs' in compact));
});

test('indexed polling avoids unrelated histories and picks up legacy SQL writes', (t) => {
  const { store, id } = fixture(t);
  const other = create(input);
  store.db.prepare('INSERT INTO swarms VALUES(?,?)').run(other.id, JSON.stringify(other));
  assert.equal(dashboard(store, id).swarms.length, 2);
  other.title = 'Updated';
  store.db.prepare('UPDATE swarms SET data=? WHERE id=?').run(JSON.stringify(other), other.id);
  assert.equal(dashboard(store, id).swarms.find((r) => r.id === other.id)?.title, 'Updated');
  const get = store.get.bind(store);
  store.get = (key) => {
    assert.equal(key, id);
    return get(key);
  };
  store.all = () => {
    throw Error('Scanned history');
  };
  assert.equal(dashboard(store, id).swarms.length, 2);
  store.rows = () => {
    throw Error('Listed all summaries');
  };
  assert.equal(dashboard(store, id, true).swarms.length, 1);
});

test('opening an existing two-column database backfills once and retains its worker limit', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE swarms (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  const s = create(input);
  delete s.settings.priority;
  db.prepare('INSERT INTO swarms VALUES(?,?)').run(s.id, JSON.stringify(s));
  const first = new Store(db);
  assert.equal(first.rows()[0].priority, 5);
  first.apply({ id: s.id, action: 'limit', globalLimit: 2 });
  const reopened = new Store(db);
  assert.equal(reopened.state(s.id).globalLimit, 2);
  assert.deepEqual(reopened.get(s.id), s);
  assert.equal(reopened.rows().length, 1);
});

test('a failed reservation rolls back both the history and its summary', (t) => {
  const { store, s, id } = fixture(t);
  assert.throws(
    () =>
      store.tx(() => {
        begin(s, job);
        store.save(s);
        throw Error('Abort reservation');
      }),
    /Abort reservation/,
  );
  assert.equal(store.rows()[0].workers, 0);
  assert.equal(store.get(id).runs.length, 0);
});

test('global grants prioritize queued demand, account for draining workers and never preempt', async (t) => {
  const { store, s: low, id } = fixture(t);
  const high = create({ ...input, priority: 9 });
  for (const s of [low, high]) {
    Object.assign(s, { status: 'running', owner: s.id, beat: Date.now(), wake: true });
    store.save(s);
  }
  const limit = (globalLimit: number) => issue(store, { id, action: 'limit', globalLimit });
  assert.equal((await limit(2)).globalLimit, 2);
  assert.equal(store.grant(low), 0);
  assert.equal(store.grant(high), 2);
  high.pendingAssignments = [job];
  store.save(high);
  assert.equal(store.grant(low), 1);
  begin(low, job);
  begin(low, job);
  store.save(low);
  await limit(1);
  assert.equal(store.grant(low), 2);
  assert.equal(store.grant(high), 0);
  assert.equal(dashboard(store, high.id).current?.globalLimit, 1);
  store.apply({ id, action: 'pause' });
  assert.equal(store.grant(high), 0);
  assert.ok(store.get(id).runs.every((r) => !r.cancel));
  await limit(0);
  assert.equal(store.grant(high), high.settings.slots);
  await assert.rejects(limit(-1), /non-negative/);
});

test('accept, archive and restore reach the selected state and index', async (t) => {
  const { store, s, id } = fixture(t);
  s.status = 'complete';
  store.save(s);
  const accepted = await issue(store, { id, action: 'accept' });
  assert.ok(accepted.acceptedAt);
  await issue(store, { id, action: 'archive' });
  assert.equal(dashboard(store, id).swarms[0].archived, true);
  assert.equal((await issue(store, { id, action: 'restore' })).archived, false);
});

test('unchanged history stays local while list, selection and grant changes remain visible', (t) => {
  const { store, id } = fixture(t);
  const first = conditional(dashboard(store, id));
  assert.ok('tag' in first && 'current' in first && first.current);
  const other = create({ ...input, title: 'Other' });
  store.save(other);
  const repeat = conditional(dashboard(store, id), first.tag);
  assert.ok('unchanged' in repeat && repeat.unchanged && !('current' in repeat));
  assert.equal(repeat.swarms.length, 2);
  assert.ok('current' in conditional(dashboard(store, other.id), first.tag));
  store.db.exec('INSERT INTO worker_limit VALUES(1,1)');
  assert.ok('current' in conditional(dashboard(store, id), first.tag));
});

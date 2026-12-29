import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issue } from '../src/controller.js';
import { begin, create, finish, type Settings } from '../src/domain.js';
import type { Model } from '../src/manager.js';
import { Store } from '../src/store.js';

const brief = { title: 'Recovery', goal: 'Review changes', workspace: process.cwd() };
const catalog = (id: string): Model[] => [
  { id, label: id, description: '', efforts: ['medium'], isDefault: true },
];
const loadB = async () => ({ binary: 'fixture', models: catalog('B') });

test('a duplicate start cannot override a new planner question', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create(brief);
  s.status = 'running';
  s.owner = 'test';
  s.beat = Date.now();
  const p = begin(s);
  store.save(s);
  const revision = s.revision;
  const pending = issue(store, { id: s.id, action: 'start' }, loadB);
  finish(s, p, { output: { action: 'ask', summary: 'Which?', assignments: [] } });
  store.save(s);
  await assert.rejects(pending, /Already running/);
  assert.throws(() => store.apply({ id: s.id, action: 'start' }, catalog('B'), revision), /changed during/);
  assert.equal(store.get(s.id).summary, 'Which?');
  assert.equal(store.get(s.id).status, 'attention');
});

test('losing the supervisor without a surviving PID invalidates start during discovery', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create(brief);
  s.status = 'running';
  s.owner = 'old';
  s.beat = Date.now();
  begin(s);
  store.save(s);
  const revision = store.get(s.id).revision;
  s.beat = 0;
  store.save(s);

  const start = { action: 'start', id: s.id } as const;
  assert.throws(() => store.apply(start, catalog('B'), revision), /changed during model discovery/);
  const recovered = store.get(s.id);
  assert.equal(recovered.status, 'attention');
  assert.equal(recovered.revision, revision + 1);
  assert.equal(recovered.owner, undefined);
  assert.equal(recovered.runs[0].status, 'interrupted');
  assert.ok(store.apply(start, catalog('B'), recovered.revision).token);
});

for (const field of ['plannerModel', 'routing'] as const) {
  test(`configure replaces a removed ${field} pin after a failed start`, async (t) => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const pin = (model: string): Partial<Settings> =>
      field === 'plannerModel' ? { plannerModel: model } : { routing: { routine: { model } } };
    const s = create({ ...brief, ...pin('A') });
    s.catalog = catalog('A');
    store.save(s);
    assert.throws(
      () => store.apply({ action: 'start', id: s.id }, catalog('B'), s.revision),
      /unavailable|No supported model/,
    );
    assert.deepEqual(store.get(s.id), s);

    await issue(store, { action: 'configure', id: s.id, settings: pin('B') }, loadB);
    const saved = store.get(s.id);
    assert.deepEqual(saved.settings, { ...s.settings, ...pin('B') });
    assert.deepEqual(saved.catalog, catalog('B'));
    assert.equal(saved.status, 'ready');
    assert.equal(saved.owner, undefined);
    assert.deepEqual(saved.runs, []);
  });
}

test('configure cannot claim an ownerless running swarm for dispatch', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create(brief);
  s.status = 'running';
  store.save(s);
  const { token } = store.apply({ action: 'configure', id: s.id, settings: { slots: 2 } });
  assert.equal(token, undefined);
  assert.equal(store.get(s.id).owner, undefined);
});

for (const action of ['pause', 'stop'] as const) {
  test(`${action} wins during configure discovery`, async (t) => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const s = create(brief);
    store.save(s);
    const pending = issue(store, { action: 'configure', id: s.id, settings: { plannerModel: 'B' } }, loadB);
    await issue(store, { action, id: s.id });
    await assert.rejects(pending, /changed during model discovery/);
    const saved = store.get(s.id);
    assert.equal(saved.status, 'paused');
    assert.deepEqual(saved.settings, s.settings);
    assert.equal(saved.catalog, undefined);
  });
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issue } from '../src/controller.js';
import { create } from '../src/domain.js';
import { Store } from '../src/store.js';
import type { Model } from '../src/manager.js';

test('the dashboard only changes edited tiers, including across sessions', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create({ title: 'Two clients', goal: 'Test routing updates', workspace: process.cwd() });
  const models: Model[] = ['new', 'old'].map((id) => ({
    id,
    label: id,
    description: '',
    isDefault: id === 'new',
    efforts: ['low', 'medium', 'high'],
  }));
  const load = async () => ({ binary: 'fixture', models });
  store.save(s);
  const configure = { id: s.id, action: 'configure' } as const;
  await issue(
    store,
    { ...configure, settings: { routing: { standard: { model: 'new', effort: 'medium' } } } },
    load,
  );
  await issue(
    store,
    { ...configure, mergeRouting: true, settings: { routing: { complex: { effort: 'high' } } } },
    load,
  );
  assert.deepEqual(store.get(s.id).settings.routing, {
    standard: { model: 'new', effort: 'medium' },
    complex: { effort: 'high' },
  });
  await issue(
    store,
    { ...configure, mergeRouting: true, settings: { routing: { complex: { model: null, effort: null } } } },
    load,
  );
  assert.deepEqual(store.get(s.id).settings.routing?.standard, { model: 'new', effort: 'medium' });
  await issue(store, { ...configure, mergeRouting: true, settings: { routing: {} } }, load);
  assert.deepEqual(store.get(s.id).settings.routing?.standard, { model: 'new', effort: 'medium' });
  await issue(store, { ...configure, settings: { routing: {} } }, load);
  assert.deepEqual(store.get(s.id).settings.routing, {});
});

test('concurrent edits during discovery fail visibly instead of replacing the newer rule', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const s = create({ title: 'Race', goal: 'Test configuration', workspace: process.cwd() });
  store.save(s);
  const models: Model[] = [
    { id: 'first', label: 'First', description: '', efforts: ['medium', 'high'], isDefault: true },
  ];
  const stale = issue(
    store,
    {
      id: s.id,
      action: 'configure',
      mergeRouting: true,
      settings: { routing: { complex: { effort: 'high' } } },
    },
    async () => ({ binary: 'fixture', models }),
  );
  store.apply(
    { id: s.id, action: 'configure', settings: { routing: { standard: { model: 'first' } } } },
    models,
  );
  await assert.rejects(stale, /changed during model discovery/);
  assert.deepEqual(store.get(s.id).settings.routing, { standard: { model: 'first' } });
});

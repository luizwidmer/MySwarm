import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, begin, type Assignment } from '../src/domain.js';
import { Store } from '../src/store.js';
import { exactNames, spellingIssue, escapedName } from '../src/inputs.js';
const params = { title: 'Booklet', workspace: process.cwd(), goal: 'Read source.txt and create a page.' };
test('a native selection survives process boundaries and never changes dispatch', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-native-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'test.sqlite');
  const a = new Store(db);
  const one = create(params);
  a.save(one);
  a.save(create(params));
  assert.equal(a.selection(), undefined);
  a.rememberSelection(one.id);
  a.close();
  const b = new Store(db);
  try {
    assert.equal(b.selection(), one.id);
    assert.throws(() => b.rememberSelection('unknown'));
    assert.equal(b.selection(), one.id);
    assert.deepEqual(b.get(one.id), JSON.parse(JSON.stringify(one)));
  } finally {
    b.close();
  }
});
test('retry of the same file inherits selected inputs unless a later order intervenes', () => {
  const state = create({ ...params, access: 'workspace-write' });
  const assignment: Assignment = {
    task: 'Edit',
    role: 'Writer',
    owns: ['page.html'],
    inputs: ['source.txt'],
    workload: {
      retryOf: '',
      highImpact: false,
      difficulty: 'standard',
      visual: false,
      reason: 'Single file',
    },
  };
  const first = begin(state, assignment);
  first.status = 'blocked';
  first.ended = Date.now();
  const retry = { ...assignment, inputs: [], workload: { ...assignment.workload, retryOf: first.key } };
  assert.deepEqual(begin(state, retry).inputs, ['source.txt']);
  assert.deepEqual(begin(state, { ...retry, owns: ['other.html'] }).inputs, []);
  state.orders.push({ text: 'Ignore the earlier file', at: Date.now() });
  assert.deepEqual(begin(state, retry).inputs, []);
});
test('static check catches accent loss in a second occurrence and ignores markup, code and unrelated files', (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'swarm-copy-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = exactNames({ 'source.txt': 'Preserve the exact spelling of “São Luís” and "Málaga".' });
  assert.deepEqual(names, ['São Luís', 'Málaga']);
  assert.equal(escapedName(names[1]), 'M\\u00e1laga');
  const file = join(dir, 'page.html');
  writeFileSync(file, '<header>São Luís</header><p>Sao Luis</p>');
  assert.match(spellingIssue(dir, ['page.html'], names)!, /missing accent/);
  assert.equal(spellingIssue(dir, ['other.html'], names), undefined);
  writeFileSync(
    file,
    '<header title="Sao Luis">São Luís</header><p>Ma\u0301laga</p><script>var city="Sao Luis"</script>',
  );
  assert.equal(spellingIssue(dir, ['page.html'], names), undefined);
});

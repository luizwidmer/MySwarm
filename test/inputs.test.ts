import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readInputs } from '../src/inputs.js';

function workspace(t: TestContext, files: Record<string, string | Buffer>) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'swarm-inputs-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data);
  return root;
}

test('returns only selected sources with their exact UTF-8 spelling, BOM and line endings', (t) => {
  const files = {
    'edição.md': '\uFEFFSão Luís — ação\r\nCafe\u0301\n',
    'data.v2.csv': 'cidade,país\nBelém,Brasil',
    'table.tsv': 'a\tb',
    'notes.txt': '',
  };
  const root = workspace(t, { ...files, 'extra.md': 'unrequested' });
  const names = Object.freeze(Object.keys(files));
  const goal = 'Read `edição.md`, "data.v2.csv", (table.tsv), extra.md and notes.txt.';
  assert.deepEqual(readInputs(root, goal, names), files);
  assert.deepEqual(names, Object.keys(files));
  assert.deepEqual(readInputs(root, goal, []), {});
  assert.deepEqual(readInputs(root, goal, ['table.tsv', 'table.tsv']), { 'table.tsv': 'a\tb' });
});

test('only the first four requested names are considered', (t) => {
  const files = { 'a.md': 'a', 'b.md': 'b', 'c.md': 'c', 'd.md': 'd' };
  const root = workspace(t, { ...files, 'e.md': 'e' });
  const names = [...Object.keys(files), 'e.md'];
  assert.deepEqual(readInputs(root, names.join(' '), names), files);
});

test('requires a literal standalone name, never a path, suffix, URL or different spelling', (t) => {
  const root = workspace(t, { 'data.md': 'text' });
  for (const goal of [
    'DATA.md',
    'dataXmd',
    'metadata.md',
    'édata.md',
    'old-data.md',
    '.data.md',
    'data.md.bak',
    'data.md2',
    'data.md:stream',
    'data.md/child',
    'dir/data.md',
    'dir\\data.md',
    './data.md',
    'https://host/data.md',
    'C:data.md',
    'data.md?query=1',
  ]) {
    assert.deepEqual(readInputs(root, goal, ['data.md']), {}, goal);
  }
  for (const name of ['./data.md', 'sub/../data.md', '.\\data.md', join(root, 'data.md')])
    assert.deepEqual(readInputs(root, name, [name]), {}, name);
});

test('rejects hidden, sensitive, binary and malformed files while skipping missing entries', (t) => {
  const rejected = {
    '.hidden.md': 'hidden',
    'notes.json': '{}',
    'client-Secrets.csv': 'hidden',
    'credentials.txt': 'hidden',
    'access_token.md': 'hidden',
    'api-key.tsv': 'hidden',
    'env.local.txt': 'hidden',
    'notes.txt': 'password=example',
    'settings.txt': 'SECRET_ACCESS_KEY=example',
    'export.csv': 'user,password\nuser,example',
    'raw.csv': Buffer.from([65, 0, 66]),
    'bad.tsv': Buffer.from([0xc3, 0x28]),
  };
  const root = workspace(t, { ...rejected, 'valid.txt': 'ok' });
  for (const name of Object.keys(rejected)) assert.deepEqual(readInputs(root, name, [name]), {}, name);
  const names = ['missing.txt', 'raw.csv', 'bad.tsv', 'valid.txt'];
  assert.deepEqual(readInputs(root, names.join(' '), names), { 'valid.txt': 'ok' });
});

test('skips directories and hard links', (t) => {
  const root = workspace(t, { 'original.txt': 'text' });
  mkdirSync(join(root, 'dir.md'));
  linkSync(join(root, 'original.txt'), join(root, 'alias.txt'));
  assert.deepEqual(readInputs(root, 'dir.md alias.txt', ['dir.md', 'alias.txt']), {});
});

test('skips symbolic links even to regular files in the workspace', (t) => {
  const root = workspace(t, { 'original.txt': 'text' });
  try {
    symlinkSync(join(root, 'original.txt'), join(root, 'link.txt'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM')
      return t.skip('Creating symbolic links requires Windows privileges');
    throw error;
  }
  assert.deepEqual(readInputs(root, 'link.txt', ['link.txt']), {});
});

test('uses a shared byte budget, skipping oversize files without truncation', (t) => {
  const full = 'é'.repeat(4096);
  const files = { 'part.txt': full.slice(1), 'end.md': 'é' };
  const root = workspace(t, { ...files, 'large.txt': full + 'x', 'full.txt': full, 'more.txt': 'x' });
  const names = ['large.txt', 'part.txt', 'end.md', 'more.txt'];
  assert.deepEqual(readInputs(root, names.join(' '), names), files);
  assert.deepEqual(readInputs(root, 'full.txt', ['full.txt']), { 'full.txt': full });
});

test('invalid bytes also consume the read budget', (t) => {
  const root = workspace(t, { 'bad.txt': Buffer.alloc(8192, 0xff), 'next.md': 'x' });
  assert.deepEqual(readInputs(root, 'bad.txt next.md', ['bad.txt', 'next.md']), {});
});

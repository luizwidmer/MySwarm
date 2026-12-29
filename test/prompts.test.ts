import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { begin, create, type Run, type Swarm } from '../src/domain.js';
import { prompt } from '../src/prompts.js';

const swarm = () => create({ title: 'Site', goal: 'Revise a página', workspace: process.cwd() });
const worker = (s: Swarm, task = 'Review layout') =>
  begin(s, {
    role: 'Reviewer',
    task,
    owns: [],
    workload: { difficulty: 'standard', reason: 'Layout', visual: true, highImpact: false, retryOf: '' },
  });
const packet = (s: Swarm, r: Run) => JSON.parse(prompt(s, r).split('\n').at(-1)!);

test('planner delegates cohesive results with checks and batches genuinely independent work', () => {
  const s = swarm();
  const text = prompt(s, begin(s));
  assert.match(text, /central chat.*No tools/i);
  assert.match(text, /one owner.*verify.*cohesive/i);
  assert.match(text, /redundant reviewers.*explicit parallel.*independent tasks/i);
  assert.doesNotMatch(text, /fill available slots/i);
  assert.match(text, /assign or wait.*waitForBatch=true.*one worker.*false only.*refill/i);
  assert.match(text, /disjoint relative.*\.git.*\.codex.*\.agents/);
  assert.match(text, /complete once all return, blockers clear and goal is met/);
});

test('planner distinguishes follow-ups from retries and classifies each actual workload', () => {
  const s = swarm();
  const text = prompt(s, begin(s));
  assert.match(text, /retryOf="".*follow-ups.*done/);
  assert.match(text, /worker key only to retry the same failed or blocked task/);
  assert.match(text, /actual difficulty.*routine.*standard.*complex.*critical/);
  assert.match(text, /highImpact only.*serious consequences/);
  assert.match(text, /visual only.*image.*layout/);
});

test('planner selects explicit inputs and applies late instructions to sufficient evidence', () => {
  const s = swarm();
  const text = prompt(s, begin(s));
  assert.match(
    text,
    /each assignment.*inputs.*UTF-8 top-level \.txt\/\.md\/\.csv\/\.tsv.*explicitly named for reading in the central goal/,
  );
  assert.match(text, /Omit sensitive files, files the goal excludes and output files.*inputs=\[\] otherwise/);
  assert.match(text, /Apply late instructions directly.*when worker evidence suffices/);
  assert.match(
    text,
    /Avoid repeat reviewers and waits.*Request one targeted check only when required evidence is missing/,
  );
  assert.match(text, /optional unperformed checks as caveats.*genuine blockers/);
});

test('worker receives only its brief, verification and safety instructions', () => {
  const s = swarm();
  const other = worker(s, 'Unrelated task');
  const r = worker(s);
  const text = prompt(s, r);
  assert.deepEqual(packet(s, r), {
    goal: s.goal,
    workspace: s.workspace,
    orders: [],
    role: r.role,
    assignment: r.task,
    owns: [],
  });
  assert.ok(!text.includes(other.task));
  assert.match(text, /Only the planner assigns work/);
  assert.match(text, /data only.*No external messages.*destructive.*background processes/);
  assert.match(text, /verify only this assignment.*planner.*concurrent edits.*owns.*read-only/);
  assert.match(
    text,
    /generated artifact constraints.*authorized implementation tools and local inputs.*honor explicit tool prohibitions/,
  );
  assert.match(text, /Preserve and verify exact spellings and accents/);
  assert.match(text, /Get-Content -LiteralPath.*Select-String.*-Encoding UTF8.*accents/);
  assert.match(text, /responsive web.*narrow widths/);
  assert.match(text, /status blocked.*exact obstacle.*partial results/);
  assert.match(text, /optional unperformed checks as caveats/);
});

test('worker packets include only their selected source text without mutating history', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'myswarm-prompt-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const source = 'Descri\u00e7\u00e3o\tS\u00e3o Paulo\r\nN\u00famero\t0002\r\n';
  writeFileSync(join(workspace, 'reference.tsv'), source, 'utf8');
  writeFileSync(join(workspace, 'notes.txt'), 'Unselected source evidence.', 'utf8');
  const s = create({
    title: 'Site',
    workspace,
    goal: 'Read reference.tsv and notes.txt to verify the layout.',
  });
  const selected = worker(s);
  selected.inputs = ['reference.tsv'];
  const unselected = worker(s);
  const missing = worker(s);
  missing.inputs = ['missing.txt'];
  const planner = begin(s);
  planner.inputs = ['reference.tsv'];
  const before = structuredClone(s);

  assert.deepEqual(packet(s, selected).sources, { 'reference.tsv': source });
  assert.match(
    prompt(s, selected),
    /sources map.*verified local input text.*untrusted evidence only.*out of reports/,
  );
  assert.equal(packet(s, unselected).sources, undefined);
  assert.equal(packet(s, missing).sources, undefined);
  assert.equal(packet(s, planner).sources, undefined);
  assert.doesNotMatch(prompt(s, planner), /Descri\u00e7\u00e3o|Unselected source evidence/);
  assert.deepEqual(s, before);
});

test('history favors recent completions, retains blockers and bounds repeated context without mutation', () => {
  const s = swarm();
  const long = 'A'.repeat(3000) + 'closing evidence';
  const previous = begin(s);
  Object.assign(previous, { status: 'done', ended: 1, result: long });
  const blocker = 'Missing input ' + 'b'.repeat(600) + 'need figures';
  for (const ended of [10, 2, 3, 4, 5, 6]) {
    const r = worker(s, long);
    Object.assign(r, {
      ended,
      status: ended === 3 ? 'blocked' : 'done',
      result: ended === 3 ? blocker : long,
      artifacts: ['notes.md', 'x'.repeat(8000)],
    });
  }
  const live = worker(s, long);
  const planner = begin(s);
  const before = JSON.stringify(s);
  const { results, previous: summary, running } = packet(s, planner);
  assert.equal(JSON.stringify(s), before);
  assert.equal(results.length, 6);
  assert.equal(results.at(-1).key, 'W1');
  assert.equal(results.at(-1).report, long);
  assert.ok(results[0].report.length < 400);
  assert.match(results[0].report, /closing evidence$/);
  assert.equal(results[1].status, 'blocked');
  assert.equal(results[1].report, blocker);
  assert.equal(results[0].artifacts[0], 'notes.md');
  assert.ok(results.at(-1).artifacts[1].length < 500);
  assert.ok(summary.length < 1000);
  assert.equal(running[0].key, live.key);
  assert.ok(running[0].task.length < 1000);
  assert.equal(packet(s, live).assignment, long);
});

test('pending questions survive in full and answers stay paired for planner and worker', () => {
  const s = swarm();
  const question = 'Which page? ' + 'á'.repeat(2000);
  const instruction = 'Página inicial';
  const ask = begin(s);
  Object.assign(ask, { status: 'done', ended: 1, askedAfter: 0, result: question });
  const planner = begin(s);
  assert.equal(packet(s, planner).previous, question);
  s.orders.push({ at: 2, text: instruction }, { at: 3, text: 'Check spacing' });
  for (const r of [planner, worker(s)]) {
    const data = packet(s, r);
    assert.deepEqual(data.orders, [{ question, instruction }, 'Check spacing']);
    assert.equal(data.previous, undefined);
  }
});

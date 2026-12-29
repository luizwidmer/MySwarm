import assert from 'node:assert/strict';
import { test } from 'node:test';
import { create, begin, finish, type Assignment } from '../src/domain.js';
import { catalogFrom, profiles, route, validateSettings, type Tier } from '../src/manager.js';
import { Store } from '../src/store.js';
import { cliArgs } from '../src/cli.js';

const model = (id: string, description: string, levels = ['low', 'medium', 'high', 'xhigh']) => ({
  id,
  description,
  isDefault: id === 'flagship',
  supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
});
const catalog = catalogFrom([
  model('flagship', 'Our most capable model.'),
  model('fast', 'Fast, everyday work'),
  model('visual', 'Efficient for visual tasks'),
  model('small', 'Affordable for easier tasks'),
  { ...model('hidden', 'Legacy'), hidden: true },
  { ...model('special', 'Special'), availableAccessPrograms: { cyber: ['other'] } },
]);
function state() {
  const s = create({ title: 'Manager', goal: 'Route tasks', workspace: process.cwd() });
  s.catalog = catalog;
  return s;
}
const task = (difficulty: Tier): Assignment => ({
  role: 'Editor',
  task: 'Read the draft',
  owns: [],
  workload: { difficulty, reason: 'Review a draft.', visual: false, highImpact: false, retryOf: '' },
});
test('manager uses supported models by workload and CLI receives the exact choices', () => {
  const s = state();
  assert.equal(catalog.length, 4);
  const matrix = profiles(catalog);
  assert.deepEqual(
    matrix.map((m) => [m.model, m.effort]),
    [
      ['small', 'low'],
      ['fast', 'medium'],
      ['flagship', 'high'],
      ['flagship', 'xhigh'],
    ],
  );
  for (const m of matrix) {
    const t = task(m.tier);
    const r = begin(s, t, route(s, t));
    const args = cliArgs(s, r);
    assert.equal(args[args.indexOf('--model') + 1], m.model);
    assert.ok(args.includes('model_reasoning_effort="' + m.effort + '"'));
  }
});
test('implicit escalation requires the same role and file scope', () => {
  const s = state();
  const a = task('complex');
  finish(s, begin(s, a, route(s, a)), { error: 'blocked' });
  const unrelated = task('routine');
  unrelated.role = 'Other';
  assert.equal(route(s, unrelated).tier, 'routine');
  unrelated.workload.retryOf = 'W1';
  assert.equal(route(s, unrelated).tier, 'critical');
  assert.equal(route(s, { ...task('routine'), owns: ['other.txt'] }).tier, 'standard');
  assert.equal(route(s, task('routine')).tier, 'critical');
});
test('revision is not a visual model signal', () => {
  const s = state();
  s.catalog = catalogFrom([model('flagship', 'Code revision'), model('image', 'Image analysis')]);
  const a = task('standard');
  a.workload.visual = true;
  assert.equal(route(s, a).model, 'image');
});
test('visual design affinity applies only to visual work and respects model overrides', () => {
  const s = state();
  s.catalog = catalogFrom([
    model('flagship', 'Most capable for complex tasks, designed for coding'),
    { ...model('studio', 'Specialist'), displayName: 'UI design' },
  ]);
  const a = task('complex');
  assert.equal(route(s, a).model, 'flagship');
  a.workload.visual = true;
  assert.equal(route(s, a).model, 'studio');
  s.settings.routing = { complex: { model: 'flagship' } };
  assert.equal(route(s, a).model, 'flagship');
});
test('supported effort outranks marketing and modern equivalents beat legacy defaults', () => {
  const models = catalogFrom([
    model('flagship', 'Previous-generation most capable model for complex tasks'),
    model('quick', 'Most powerful for advanced work', ['low']),
    model('current', 'General purpose', ['medium', 'high', 'max']),
  ]);
  assert.equal(profiles(models)[2].model, 'current');
  assert.equal(profiles(models, { complex: { effort: 'xhigh' } })[2].model, 'flagship');
  const modern = models.slice(1);
  assert.deepEqual(profiles(modern)[3], { tier: 'critical', model: 'current', effort: 'high' });
  assert.equal(profiles(modern, { critical: { model: 'quick' } })[3].effort, 'low');
});
test('visual affinity, scope and impact adjust the planner classification', () => {
  const s = state(),
    a = task('routine');
  a.workload.visual = true;
  assert.equal(route(s, a).model, 'visual');
  a.owns = ['article.md'];
  assert.equal(route(s, a).tier, 'standard');
  a.owns = Array(5).fill('section');
  assert.equal(route(s, a).tier, 'complex');
  a.owns = [];
  a.workload.highImpact = true;
  assert.equal(route(s, a).tier, 'complex');
});
test('explicit completed references record fresh follow-ups without mutating the assignment', () => {
  const s = state();
  const a = task('complex');
  const done = begin(s, a, route(s, a));
  finish(s, done, { output: { status: 'done', summary: 'Reviewed', artifacts: [] } });
  finish(s, begin(s, a, route(s, a)), { error: 'Later failure' });
  const next = task('routine');
  next.workload.retryOf = done.key;
  const input = structuredClone(next);
  const follow = begin(s, next, route(s, next));
  assert.equal(follow.route?.tier, 'routine');
  assert.deepEqual(follow.route?.workload, { ...input.workload, retryOf: '' });
  assert.match(follow.route!.reason, /fresh follow-up.*W1/i);
  assert.deepEqual(next, input);
});
test('explicit retries reject unknown, active and planner runs but preserve interruptions', () => {
  const s = state();
  const a = task('complex');
  const worker = begin(s, a, route(s, a));
  const planner = begin(s);
  planner.status = 'done';
  const next = task('routine');
  for (const key of ['W99', planner.key, worker.key]) {
    next.workload.retryOf = key;
    assert.throws(() => route(s, next), /Invalid retry reference/);
  }
  worker.status = 'stopping';
  worker.cancel = 'Interrupted';
  assert.throws(() => route(s, next), /Invalid retry reference/);
  finish(s, worker, {});
  const decision = route(s, next);
  assert.equal(decision.tier, 'routine');
  assert.equal(decision.workload.retryOf, worker.key);
});
test('blocked retries escalate while active assignments keep their original selection', () => {
  const s = state(),
    a = task('standard'),
    w = begin(s, a, route(s, a));
  finish(s, w, { output: { status: 'blocked', summary: 'Need more context', artifacts: [] } });
  const retry = task('routine');
  retry.workload.retryOf = w.key;
  assert.equal(route(s, retry).tier, 'complex');
  s.settings.routing = { complex: { model: 'visual', effort: 'xhigh' } };
  assert.equal(route(s, retry).model, 'visual');
  assert.equal(route(s, retry).effort, 'xhigh');
  assert.equal(w.model, 'fast');
  assert.equal(w.route!.effort, 'medium');
});
test('a successful same-task retry clears implicit escalation and preserves deliberate retries', () => {
  const s = state();
  const original = task('routine');
  const failed = begin(s, original, route(s, original));
  finish(s, failed, { error: 'Could not read the draft' });
  assert.equal(failed.status, 'failed');
  assert.equal(route(s, task('routine')).tier, 'standard');

  const retry = task('routine');
  retry.workload.retryOf = failed.key;
  const retried = begin(s, retry, route(s, retry));
  assert.equal(retried.route?.tier, 'standard');
  finish(s, retried, { output: { status: 'done', summary: 'Draft reviewed', artifacts: [] } });
  assert.equal(retried.status, 'done');

  const fresh = task('routine');
  const freshRun = begin(s, fresh, route(s, fresh));
  assert.equal(freshRun.route?.tier, 'routine');
  const freshArgs = cliArgs(s, freshRun);
  assert.equal(freshArgs[freshArgs.indexOf('--model') + 1], 'small');
  assert.ok(freshArgs.includes('model_reasoning_effort="low"'));

  const deliberate = begin(s, retry, route(s, retry));
  assert.equal(deliberate.route?.tier, 'standard');
  const deliberateArgs = cliArgs(s, deliberate);
  assert.equal(deliberateArgs[deliberateArgs.indexOf('--model') + 1], 'fast');
  assert.ok(deliberateArgs.includes('model_reasoning_effort="medium"'));
});
test('unsupported overrides fail closed and single-model accounts adapt reasoning effort', () => {
  const s = state();
  s.catalog = catalogFrom([model('only', 'General', ['low', 'high'])]);
  assert.deepEqual(
    profiles(s.catalog).map((x) => x.effort),
    ['low', 'low', 'high', 'high'],
  );
  s.settings.routing = { critical: { model: 'only', effort: 'xhigh' } };
  assert.throws(() => validateSettings(s), /No supported/);
  s.settings.routing = { standard: { model: 'unknown' } };
  assert.throws(() => validateSettings(s), /No supported/);
  assert.throws(() => catalogFrom([]), /No standard/);
});
test('a concurrent pause wins against model discovery during start', () => {
  const store = new Store(':memory:'),
    s = state();
  store.save(s);
  store.stopAll();
  assert.throws(() => store.apply({ id: s.id, action: 'start' }, catalog, s.revision), /changed/);
  assert.equal(store.get(s.id).status, 'paused');
  store.close();
});
test('a malformed retry cannot partially dispatch an otherwise valid batch', () => {
  const s = state();
  s.status = 'running';
  const first = task('standard'),
    second = task('routine');
  second.task = 'Check punctuation';
  second.workload.retryOf = 'W99';
  finish(s, begin(s), { output: { action: 'assign', summary: 'Review', assignments: [first, second] } });
  assert.equal(s.status, 'attention');
  assert.match(s.summary, /Invalid retry reference W99 .*not found/);
  assert.equal(s.runs.length, 1);
});

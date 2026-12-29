import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { comparisons } from '../src/calibration.js';
import { cliArgs } from '../src/cli.js';
import { begin, create, finish, type Assignment } from '../src/domain.js';
import { route, type Model } from '../src/manager.js';

function fixture() {
  const s = create({ workspace: process.cwd(), title: 'Calibration', goal: 'Use the supplied facts' });
  s.catalog = [
    ['gpt-6-luna', 'Affordable model for simple work'],
    ['gpt-6.2-sol', 'Balanced model for everyday work'],
    ['gpt-6.3-astra', 'Most capable model'],
    ['specialist', 'Visual understanding'],
  ].map(([id, description]): Model => ({
    id,
    label: id,
    description,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    isDefault: id === 'gpt-6.3-astra',
  }));
  return s;
}
type Work = Assignment['workload'];
const job = (signals: Partial<Work> = {}): Assignment => ({
  task: 'Review',
  role: 'Reviewer',
  owns: [],
  workload: {
    difficulty: 'routine',
    reasoning: 'direct',
    verification: 'objective',
    highImpact: false,
    visual: false,
    retryOf: '',
    reason: 'Check',
    ...signals,
  },
});

test('the published paired observations reproduce every production change, with no planner change', () => {
  const evidence = JSON.parse(readFileSync('docs/calibration.json', 'utf8'));
  const scored = JSON.parse(
    execFileSync(process.execPath, ['scripts/score-calibration.mjs'], { encoding: 'utf8' }),
  );
  const groups = { direct: 'direct', ordered: 'sequential', coupled: 'coupled', planner: undefined };
  assert.equal(Object.keys(scored).length, 4);
  assert.equal(scored.planner.selected, scored.planner.baseline);
  assert.equal(
    comparisons.length,
    Object.values(scored).filter((g: any) => g.selected !== g.baseline).length,
  );
  for (const [key, reasoning] of Object.entries(groups)) {
    const g = scored[key];
    const rule = comparisons.find((c) => c.reasoning === reasoning);
    if (g.selected === g.baseline) {
      assert.equal(rule, undefined);
      continue;
    }
    assert.ok(rule && g.validation.qualified);
    assert.equal(evidence.arms[g.baseline], rule.original.model + ' / ' + rule.original.effort);
    assert.equal(evidence.arms[g.selected], rule.selected.model + ' / ' + rule.selected.effort);
    assert.equal(g.validation.total, rule.confirmation.tasks);
    assert.equal(g.validation.passes, rule.confirmation.selectedPasses);
    assert.equal(g.validation.passes - g.validation.wins, rule.confirmation.originalPasses);
    assert.equal(g.validation.losses, 0);
    assert.ok(Math.abs(g.validation.ratio - rule.confirmation.medianTimeRatio) < 0.0001);
  }
});

test('fresh objective worker choices are snapshotted, including the original route and confirmation results', () => {
  for (const c of comparisons) {
    const s = fixture();
    const a = job({ reasoning: c.reasoning, difficulty: c.tier });
    const selected = route(s, a);
    assert.equal(selected.model, c.selected.model);
    assert.equal(selected.effort, c.selected.effort);
    assert.equal(selected.targetEffort, selected.effort);
    assert.deepEqual(selected.calibration, c);
    assert.match(selected.reason, /held-out/);
    const r = begin(s, a, selected);
    s.settings.routing = { [c.tier]: c.original };
    const args = cliArgs(s, r);
    assert.equal(args[args.indexOf('--model') + 1], c.selected.model);
    assert.ok(args.includes('model_reasoning_effort="' + c.selected.effort + '"'));
    assert.equal(route(s, a).calibration, undefined);
    assert.equal(route(s, a).effort, c.original.effort);
  }
});

test('manual pins, missing candidates and changed model catalogs retain ordinary selection', () => {
  for (const c of comparisons) {
    const a = job({ reasoning: c.reasoning, difficulty: c.tier });
    for (const pin of [{ model: c.original.model }, { effort: c.original.effort }]) {
      const s = fixture();
      s.settings.routing = { [c.tier]: pin };
      const r = route(s, a);
      assert.equal(r.model, c.original.model);
      assert.equal(r.effort, c.original.effort);
      assert.equal(r.calibration, undefined);
    }
    const s = fixture();
    const target = s.catalog!.find((m) => m.id === c.selected.model)!;
    target.efforts = target.efforts.filter((e) => e !== c.selected.effort);
    const r = route(s, a);
    assert.equal(r.calibration, undefined);
    assert.equal(r.model, c.original.model);
    assert.equal(r.effort, c.original.effort);
    s.catalog!.find((m) => m.id === c.original.model)!.id = 'different-generation';
    assert.equal(route(s, a).calibration, undefined);
  }
});

test('calibration does not generalize to edits, qualitative work, visual tasks, dependencies or retries', () => {
  const s = fixture();
  for (const a of [
    job({ visual: true }),
    job({ highImpact: true }),
    job({ verification: 'judgment' }),
    job({ verification: 'limited' }),
    job({ reasoning: undefined }),
    job({ verification: undefined }),
    job({ difficulty: 'critical', reasoning: 'coupled' }),
    { ...job(), owns: ['draft.txt'] },
    { ...job(), dependsOn: ['W1'] },
    { ...job(), inspect: ['file.csv'] },
    { ...job(), resolves: ['W1'] },
  ])
    assert.equal(route(s, a).calibration, undefined);
  const visual = route(s, job({ visual: true }));
  assert.equal(visual.model, 'specialist');
  const highRisk = route(s, job({ difficulty: 'complex', reasoning: 'coupled', highImpact: true }));
  assert.equal(highRisk.effort, 'high');
  const w = begin(s, job(), route(s, job()));
  finish(s, w, {
    output: { status: 'blocked', blocker: 'verification', artifacts: [], summary: 'Mismatch' },
  });
  const retry = route(s, job({ retryOf: w.key }));
  assert.equal(retry.calibration, undefined);
  assert.equal(retry.tier, 'standard');
  assert.equal(retry.effort, 'medium');
  assert.equal(route(s, job()).calibration, undefined);
  const edit = fixture();
  edit.access = 'workspace-write';
  assert.equal(route(edit, job()).calibration, undefined);
});

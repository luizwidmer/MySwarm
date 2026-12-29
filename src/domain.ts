import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, relative, sep, dirname, parse } from 'node:path';
import { z } from 'zod';
import { eligibleInput, type InputStatus } from './inputs.js';
import { calculationIssue } from './arithmetic.js';
import { WorkerSlots } from './worker-slots.js';
import { timingFor, timingRules, type TimingRule } from './timing.js';
import type { TokenUsage } from './usage.js';

import {
  choosePlanner,
  predecessor,
  efforts,
  modelId,
  policy,
  workload,
  route,
  type Route,
  type PlannerChoice,
  type Model,
} from './manager.js';
import {
  artifactsOf,
  bounded,
  checkExpected,
  checkHandoff,
  unresolved,
  defaults,
  errorText,
  relativeFile,
} from './workflow.js';

const message = z.string().trim().min(1).max(8000);
const resultText = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .transform((value) => bounded(value, limit));
const workerKeys = z.array(z.string().regex(/^W[1-9]\d*$/)).max(100);
export const settings = z.object({
  slots: z.number().int().min(1).max(12),
  plannerModel: modelId.nullish(),
  plannerEffort: z.enum(efforts).nullish(),
  adaptivePlanner: z.boolean().optional(),
  priority: z.number().int().min(0).max(9).optional(),
  tokenBudget: z.number().int().nonnegative().optional(),
  steerMode: z.enum(['adaptive', 'immediate', 'batch']).optional(),
  routing: policy.optional(),
  maxWorkers: z.number().int().min(1).max(100),
  maxPlans: z.number().int().min(1).max(200),
  timeoutMinutes: z.number().int().min(1).max(120),
});
export const createInput = z
  .object({
    title: z.string().trim().min(1).max(100),
    goal: message,
    workspace: z.string().trim().min(1),
    access: z.enum(['read-only', 'workspace-write']).default('read-only'),
    verbatimInputs: z.array(z.string().trim().min(1).max(255)).max(12).optional(),
    requiredFiles: z
      .array(z.string().trim().min(1).max(300).refine(relativeFile, 'Use a relative file path.'))
      .max(100)
      .optional(),
    ...settings.partial().shape,
  })
  .strict();
export const id = z.string().uuid();
export const command = z
  .object({
    id,
    action: z.enum([
      'start',
      'steer',
      'pause',
      'stop',
      'interrupt',
      'configure',
      'accept',
      'archive',
      'restore',
      'repair',
      'limit',
    ]),
    instruction: message.optional(),
    waive: workerKeys.optional(),
    worker: z
      .string()
      .regex(/^W\d+$/)
      .optional(),
    settings: settings.partial().strict().optional(),
    expectedSettings: settings.partial().strict().optional(),
    globalLimit: z.number().int().nonnegative().optional(),
  })
  .strict();
export const assignment = z
  .object({
    role: resultText(64),
    task: message,
    workload: workload.extend({ reason: resultText(300) }),
    owns: z.array(z.string().trim().min(1).max(300)).max(25),
    inputs: z.array(z.string().max(255)).max(4).optional(),
    inspect: z.array(z.string().min(1).max(255)).max(4).optional(),
    verbatimInput: z.string().max(255).optional(),
    dependsOn: workerKeys.optional(),
    resolves: workerKeys.optional(),
  })
  .strict();
export const plan = z
  .object({
    action: z.enum(['assign', 'wait', 'ask', 'complete', 'retrieve']),
    keys: workerKeys.optional(),
    summary: resultText(8000),
    assignments: z.array(assignment).max(12),
    waitForBatch: z.boolean().optional(),
  })
  .strict();
// Keep model-supplied annotations separate from exact-format deliverables.
const annotations = z
  .array(z.string())
  .optional()
  .transform((items) =>
    items
      ?.map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 4)
      .map((item) => bounded(item, 300)),
  );
export const report = z
  .object({
    status: z.enum(['done', 'blocked']),
    blocker: z.enum(['none', 'input', 'access', 'tool', 'reasoning', 'verification', 'other']).optional(),
    checks: annotations,
    caveats: annotations,
    summary: resultText(8000),
    // A long reference must not discard a valid worker report. Bound the
    // aggregate size when persisting instead of rejecting individual entries.
    artifacts: z.array(z.string()),
  })
  .strict();
export type Assignment = z.infer<typeof assignment>;
export type Settings = z.infer<typeof settings>;
export type Command = z.infer<typeof command>;
export type Status = 'ready' | 'running' | 'paused' | 'attention' | 'complete';
export type Run = {
  key: string;
  kind: 'planner' | 'worker';
  revision: number;
  started: number;
  role: string;
  task: string;
  owns: string[];
  inputs?: string[];
  inspect?: string[];
  inputStatus?: InputStatus[];
  verbatimInput?: string;
  blocker?: Exclude<z.infer<typeof report>['blocker'], 'none'> | 'runtime';
  checks?: string[];
  caveats?: string[];
  requestedReports?: string[];
  orderCount?: number;
  attachedInputs?: string[];
  skippedInputs?: string[];
  dependsOn?: string[];
  resolves?: string[];
  plannerEffort?: string;
  plannerReason?: string;
  plannerDemand?: PlannerChoice['demand'];
  timingAdvice?: { rule: TimingRule; guidance: string }[];
  plannerDecision?: { action: z.infer<typeof plan>['action']; assignments: number };
  slotLimit?: number;
  model?: string;
  activity: string;
  route?: Route;
  pid?: number;
  ended?: number;
  cancel?: string;
  result?: string;
  // Index of the next central instruction when this planner asked a question.
  askedAfter?: number;
  artifacts?: string[];
  status: 'running' | 'stopping' | 'done' | 'failed' | 'blocked' | 'interrupted' | 'discarded';
  tokens?: number;
  usage?: TokenUsage;
  waitForBatch?: boolean;
};
export type Swarm = {
  id: string;
  title: string;
  workspace: string;
  goal: string;
  access: 'read-only' | 'workspace-write';
  status: Status;
  revision: number;
  // Oldest valid run revision across future-only configuration changes.
  planRevision?: number;
  settings: Settings;
  requiredFiles?: string[];
  verbatimInputs?: string[];
  reviewedKeys?: string[];
  archived?: boolean;
  acceptedAt?: number;
  supervisorWarning?: string;
  globalLimit?: number;
  capacityWait?: boolean;
  grantedSlots?: number;
  pendingAssignments?: Assignment[];
  evidenceKeys?: string[];
  usageSummary?: {
    known: number;
    measured: number;
    missing: number;
    active: number;
    cached: number;
    planner: number;
    worker: number;
  };
  created: number;
  updated: number;
  orders: { at: number; text: string; waive?: string[] }[];
  log: { at: number; from: string; text: string }[];
  catalog?: Model[];
  runs: Run[];
  summary: string;
  wake: boolean;
  waitForBatch?: boolean;
  steerDeadline?: number;
  reviewOrder?: boolean;
  owner?: string;
  beat?: number;
};

export function create(input: z.input<typeof createInput>): Swarm {
  const { title, goal, access, workspace, requiredFiles, verbatimInputs, ...config } =
    createInput.parse(input);
  if (!isAbsolute(workspace) || !statSync(workspace).isDirectory())
    throw Error('Choose an absolute workspace directory.');
  if (verbatimInputs?.length) {
    if (access !== 'read-only') throw Error('Exact transcripts require a read-only swarm.');
    if (verbatimInputs.some((file) => !eligibleInput(goal, file)))
      throw Error('Only eligible top-level text files named in the goal can be approved for transcription.');
  }
  const canonical = realpathSync.native(workspace);
  if (access === 'workspace-write' && canonical === parse(canonical).root)
    throw Error('Choose a project folder, not a drive root.');
  const now = Date.now();
  return {
    id: randomUUID(),
    title,
    goal,
    workspace: canonical,
    access,
    ...(verbatimInputs?.length && { verbatimInputs: [...new Set(verbatimInputs)] }),
    ...(requiredFiles && { requiredFiles: [...new Set(requiredFiles)] }),
    status: 'ready',
    revision: 0,
    settings: settings.parse({
      slots: 3,
      maxWorkers: 12,
      maxPlans: 24,
      timeoutMinutes: 20,
      ...defaults,
      ...config,
    }),
    created: now,
    updated: now,
    orders: [],
    log: [{ at: now, from: 'Chat', text: 'Brief saved' }],
    runs: [],
    summary: 'Waiting for a start command.',
    wake: false,
  };
}
export const active = (s: Swarm) => s.runs.filter((r) => !r.ended);
export const workers = (s: Swarm) => active(s).filter((r) => r.kind === 'worker');
export const count = (s: Swarm, kind: Run['kind']) => s.runs.filter((r) => r.kind === kind).length;
export function event(s: Swarm, from: string, text: string) {
  s.updated = Date.now();
  s.log.push({ at: s.updated, from, text });
  if (s.log.length > 400) s.log.shift();
}
export function attention(s: Swarm, reason: string) {
  s.status = 'attention';
  s.waitForBatch = false;
  delete s.steerDeadline;
  delete s.pendingAssignments;
  delete s.capacityWait;
  s.wake = false;
  s.summary = reason;
  event(s, 'Control', reason);
}
function interrupt(r: Run, reason: string) {
  r.cancel = reason;
  r.status = 'stopping';
  r.activity = reason;
}
function invalidate(s: Swarm, reason: string) {
  s.revision++;
  delete s.planRevision;
  for (const r of active(s)) if (r.kind === 'planner') interrupt(r, reason);
}
export function currentDecision(s: Swarm, r: Run) {
  return r.revision >= (s.planRevision ?? s.revision) && r.revision <= s.revision;
}
function canWaitForReport(s: Swarm, instruction: string) {
  if (s.status !== 'running' || s.access !== 'read-only' || !s.waitForBatch || s.wake) return false;
  if (
    s.settings.steerMode === 'immediate' ||
    /\b(urgent|immediately|asap|stop|cancel|pause|halt)\b/i.test(instruction)
  )
    return false;
  const runs = active(s);
  if (s.settings.steerMode === 'batch')
    return runs.length > 0 && runs.every((r) => r.kind === 'worker' && !r.cancel && !r.owns.length);
  // Only an earlier deferred order may already be awaiting review.
  if (s.reviewOrder && s.steerDeadline === undefined) return false;
  return runs.length === 1 && runs[0].kind === 'worker' && !runs[0].cancel && !runs[0].owns.length;
}
function endBatchWait(s: Swarm) {
  delete s.steerDeadline;
  s.waitForBatch = false;
  s.wake = s.status === 'running';
}
export function control(s: Swarm, input: Command) {
  const c = command.parse(input);
  if (s.id !== c.id) throw Error('Swarm ID mismatch.');
  if (c.waive?.length) {
    if (!c.instruction || !['start', 'steer'].includes(c.action))
      throw Error('Supply a reason with a start or steer command to waive a blocker.');
    const open = new Set(unresolved(s).map((r) => r.key));
    for (const key of c.waive) if (!open.has(key)) throw Error(key + ' is not an unresolved worker.');
  }
  if (c.expectedSettings) checkExpected({ ...defaults, ...s.settings }, c.expectedSettings);
  if (c.action === 'repair' || c.action === 'limit') throw Error('Use the controller for this command.');
  if (c.action === 'archive' || c.action === 'restore') {
    if (!!s.archived === (c.action === 'archive')) return;
    if (c.action === 'archive' && (s.status === 'running' || active(s).length))
      throw Error('Pause dispatch and wait for active runs before archiving.');
    s.archived = c.action === 'archive';
    s.revision++;
    delete s.planRevision;
    event(s, 'Chat', s.archived ? 'Archived swarm.' : 'Restored swarm.');
    return;
  }
  if (s.archived && (c.action === 'start' || c.action === 'steer'))
    throw Error('Restore the swarm before reopening it.');
  if (c.action === 'accept') {
    if (s.status !== 'complete' || active(s).length)
      throw Error('Wait for the planner handoff before accepting.');
    checkHandoff(s);
    if (s.acceptedAt === undefined) {
      s.acceptedAt = Date.now();
      s.revision++;
      delete s.planRevision;
      event(s, 'Chat', 'Central chat accepted the handoff.');
    }
    return;
  }
  if (c.action === 'steer' && !c.instruction) throw Error('Provide a direction for the planner.');
  if (c.action === 'interrupt' && !workers(s).some((r) => r.key === c.worker))
    throw Error('Choose an active worker.');
  if (c.action === 'start' && s.status === 'running')
    throw Error('Already running. Use steer to change direction.');
  if (c.instruction && s.orders.reduce((n, o) => n + o.text.length, 0) + c.instruction.length > 32000)
    throw Error('Instruction history is full. Start a new swarm with a consolidated brief.');
  if (c.action === 'configure') {
    if (!c.settings || !Object.keys(c.settings).length) throw Error('Choose settings to change.');
    const previous = s.settings;
    s.settings = settings.parse({ ...defaults, ...previous, ...c.settings });
    event(s, 'Chat', 'Updated limits or models for future turns.');
    if (previous.tokenBudget !== s.settings.tokenBudget) warnBudget(s);
    if (!c.instruction) {
      s.planRevision ??= s.revision;
      s.revision++;
      return;
    }
  }
  const defer = c.action === 'steer' && canWaitForReport(s, c.instruction!);
  if (c.instruction) {
    const at = Date.now();
    s.orders.push({ at, text: c.instruction, ...(c.waive?.length && { waive: [...new Set(c.waive)] }) });
    s.reviewOrder = true;
    if (defer && s.settings.steerMode !== 'batch') s.steerDeadline ??= at + 15_000;
    event(s, 'Chat', c.instruction);
  }
  if (c.action === 'start') {
    if (s.status === 'complete' && !c.instruction)
      throw Error('Provide a new instruction to reopen a completed swarm.');
    s.status = 'running';
    s.summary = 'Planner requested.';
    event(s, 'Chat', 'Started dispatch');
  } else if (c.instruction && s.status === 'complete') {
    s.status = 'paused';
    s.summary = 'New direction saved. Resume when ready.';
  } else if (c.action === 'pause' || c.action === 'stop') {
    if (s.status === 'complete') return;
    s.status = 'paused';
    if (c.action === 'stop') for (const w of workers(s)) interrupt(w, 'Stopped by central chat');
    event(
      s,
      'Chat',
      c.action === 'stop'
        ? 'Stopped dispatch and requested interruption of all turns.'
        : 'Paused dispatch. Active workers may finish.',
    );
  } else if (c.action === 'interrupt') {
    interrupt(
      workers(s).find((w) => w.key === c.worker)!,
      'Interrupted by central chat',
    );
    event(s, 'Chat', 'Interrupt requested for ' + c.worker);
  }
  delete s.acceptedAt;
  delete s.pendingAssignments;
  delete s.capacityWait;
  delete s.evidenceKeys;
  delete s.reviewedKeys;
  invalidate(s, 'Superseded by ' + c.action);
  if (!defer) endBatchWait(s);
}

export function overlaps(a: string, b: string) {
  const inside = (root: string, target: string) => {
    const d = relative(root, target);
    return !isAbsolute(d) && d !== '..' && !d.startsWith('..' + sep);
  };
  return inside(a, b) || inside(b, a);
}
function writePath(s: Swarm, path: string) {
  if (s.access !== 'workspace-write') throw Error('This swarm only allows reading.');
  if (
    !relativeFile(path) ||
    path.split(/[\\/]/).some((p) => ['.git', '.codex', '.agents'].includes(p.toLowerCase()))
  )
    throw Error('Ownership must name a specific relative file or folder.');
  const target = resolve(s.workspace, path);
  let parent = target;
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  if (relative(parent, realpathSync.native(parent)) !== '')
    throw Error('A write path passes through a link.');
  return target;
}

// Reserve the entire batch before allowing any CLI process to start.
export function validateBatch(s: Swarm, batch: Assignment[], limit = s.settings.slots) {
  if (!batch.length) throw Error('Planner returned no assignments.');
  if (count(s, 'worker') + batch.length > s.settings.maxWorkers) throw Error('Worker budget exceeded.');
  const slots = new WorkerSlots();
  const running = workers(s).map((w) => ({
    task_id: s.id,
    intent_id: w.key,
    role: 'worker' as const,
    status: 'running',
  }));
  const claimed = workers(s).flatMap((w) => w.owns.map((p) => resolve(s.workspace, p)));
  const tasks = new Set(workers(s).map((w) => w.task.toLowerCase()));
  batch.forEach((a, i) => {
    slots.reserve(s.id, 'new-' + i, 'worker', limit, running);
    if (a.verbatimInput) {
      if (s.access !== 'read-only' || s.orders.length || !s.verbatimInputs?.includes(a.verbatimInput))
        throw Error('Local transcription requires a file approved in the original read-only brief.');
      if (
        a.owns.length ||
        a.inspect?.length ||
        a.inputs?.some((name) => name !== a.verbatimInput) ||
        a.resolves?.length ||
        a.workload.retryOf
      )
        throw Error(
          'A local transcript can only copy one file. It cannot write, retry or resolve a blocker.',
        );
    }
    for (const key of a.dependsOn ?? [])
      if (
        !s.runs.some(
          (r) => r.kind === 'worker' && r.key === key && r.ended !== undefined && r.status === 'done',
        )
      )
        throw Error(`Dependency ${key} must be a prior successful worker.`);
    for (const key of a.resolves ?? [])
      if (
        !s.runs.some(
          (r) =>
            r.kind === 'worker' &&
            r.key === key &&
            r.ended !== undefined &&
            ['failed', 'blocked'].includes(r.status),
        )
      )
        throw Error(`Resolution ${key} must name a prior blocked or failed worker.`);
    if (tasks.has(a.task.toLowerCase())) throw Error('Duplicate assignment.');
    tasks.add(a.task.toLowerCase());
    const targets = a.owns.map((p) => writePath(s, p));
    if (targets.some((t) => claimed.some((p) => overlaps(t, p))))
      throw Error('Write ownership overlaps another worker.');
    claimed.push(...targets);
  });
}
export function begin(s: Swarm, a?: Assignment, decision?: Route): Run {
  const kind = a ? 'worker' : 'planner';
  // Reuse the input names on a retry of the same deliverable. An intervening
  // central order can revoke access, so require a fresh selection in that case.
  const prior = a && !a.verbatimInput ? predecessor(s, a) : undefined;
  const planner = !a ? choosePlanner(s) : undefined;
  const advice = planner ? timingFor(s, planner).map((rule) => ({ rule, guidance: timingRules[rule] })) : [];
  const sameOutput =
    prior &&
    a &&
    (a.owns.some((path) => prior.owns.includes(path)) ||
      (!a.owns.length && !prior.owns.length && a.task === prior.task && a.role === prior.role));
  const unchanged =
    prior &&
    (prior.orderCount === undefined
      ? !s.orders.some((o) => o.at >= prior.started)
      : prior.orderCount === s.orders.length);
  const inspect = [...new Set(a?.inspect)];
  const inherited = prior && sameOutput && unchanged && !inspect.length ? (prior.inputs ?? []) : [];
  const inputs = [...new Set([...(a?.inputs ?? []), ...inherited])].filter(
    (file) => !inspect.some((name) => file.toLowerCase() === name.toLowerCase()),
  );
  const r: Run = {
    key: (a ? 'W' : 'P') + (count(s, kind) + 1),
    kind,
    revision: s.revision,
    orderCount: s.orders.length,
    started: Date.now(),
    role: a?.role ?? 'Planner',
    task: a?.task ?? 'Review progress and decide the next step.',
    owns: a?.owns ?? [],
    inputs: a?.verbatimInput ? [a.verbatimInput] : inputs.slice(0, 4),
    ...(inspect.length && { inspect }),
    ...(a?.verbatimInput && { verbatimInput: a.verbatimInput }),
    route: decision,
    model: a?.verbatimInput
      ? 'Local transcript'
      : (decision?.model ??
        planner?.model ??
        s.settings.plannerModel ??
        s.catalog?.find((m) => m.isDefault)?.id),
    ...(planner && {
      plannerEffort: planner.effort,
      plannerReason: planner.reason,
      plannerDemand: planner.demand,
      ...(advice.length && { timingAdvice: advice }),
      slotLimit: s.settings.slots,
    }),
    ...(a && {
      dependsOn: a.dependsOn,
      resolves: [...new Set([...(a.resolves ?? []), ...(prior ? [prior.key] : [])])],
    }),
    activity: a?.verbatimInput ? 'Preparing local transcript' : 'Starting Codex',
    status: 'running',
  };
  s.runs.push(r);
  if (decision)
    event(s, 'Manager', r.key + ' · ' + decision.tier + ' · ' + decision.model + ' / ' + decision.effort);
  event(s, r.key, r.role + ' started');
  return r;
}
function capacity(s: Swarm) {
  return Math.min(s.settings.slots, s.grantedSlots ?? s.settings.slots);
}

// Validate even the queued portion before committing a single reservation.
// Recheck routing, dependencies, claims and budgets when a grant changes.
function dispatch(s: Swarm, batch: Assignment[], limit: number) {
  validateBatch(s, batch, limit);
  const choices = batch.map((a) => (a.verbatimInput ? undefined : route(s, a)));
  const free = Math.max(0, capacity(s) - workers(s).length);
  batch.slice(0, free).forEach((a, i) => begin(s, a, choices[i]));
  if (free < batch.length) {
    s.pendingAssignments = batch.slice(free);
    s.capacityWait = true;
    s.wake = false;
  } else {
    delete s.pendingAssignments;
    delete s.capacityWait;
    // Capacity alone supplies no new information. With early refill enabled,
    // the first worker return wakes the planner. Steering can still preempt.
    s.wake = false;
  }
}

export function nextPlan(s: Swarm) {
  if (s.steerDeadline !== undefined && Date.now() >= s.steerDeadline) endBatchWait(s);
  if (s.status !== 'running' || active(s).some((r) => r.kind === 'planner' || r.cancel)) return;
  if (s.pendingAssignments?.length) {
    const running = workers(s).length;
    if (capacity(s) <= running) return;
    try {
      dispatch(s, s.pendingAssignments, running + s.pendingAssignments.length);
    } catch (error) {
      attention(s, errorText(error));
      return;
    }
  }
  if (!s.wake) return;
  const running = workers(s).length;
  if (running >= s.settings.slots && !s.reviewOrder && !s.evidenceKeys?.length) return;
  if (count(s, 'planner') >= s.settings.maxPlans) {
    // A refill must not prevent already accepted work from receiving its prompt.
    // The final worker result wakes the planner limit check again.
    if (running) return;
    attention(s, 'Planner turn limit reached. Increase the limit before resuming.');
    return;
  }
  // Central review, retrieval and synthesis do not require a worker slot.
  if (
    capacity(s) <= running &&
    !s.evidenceKeys?.length &&
    (!count(s, 'worker') || (running && !s.reviewOrder))
  ) {
    s.capacityWait = true;
    return;
  }
  delete s.capacityWait;
  s.wake = false;
  return begin(s);
}

function warnBudget(s: Swarm, latest?: Run) {
  const budget = s.settings.tokenBudget;
  if (!budget) return;
  const known = s.runs.reduce((sum, r) => sum + (r.tokens ?? 0), 0);
  if (known >= budget && (!latest || known - (latest.tokens ?? 0) < budget))
    event(
      s,
      'Control',
      `Soft token budget reached. At least ${known} tokens reported against ${budget}. Dispatch continues.`,
    );
}

export type Outcome = { output?: unknown; error?: string; blocker?: Run['blocker']; tokens?: number; usage?: TokenUsage };
export function finish(s: Swarm, r: Run, out: Outcome) {
  if (r.ended) return;
  r.ended = Date.now();
  r.tokens = out.tokens ?? (out.usage && out.usage.input + out.usage.output);
  r.usage = out.usage;
  warnBudget(s, r);
  if (r.cancel || (r.kind === 'planner' && (!currentDecision(s, r) || s.status !== 'running'))) {
    r.status = r.kind === 'planner' ? 'discarded' : 'interrupted';
    r.result = r.cancel || 'Obsolete decision';
  } else {
    const raw = out.output as { artifacts?: unknown; summary?: unknown } | undefined;
    if (r.kind === 'worker') r.artifacts = artifactsOf(raw?.artifacts);
    try {
      if (out.error) throw Error(out.error);
      if (r.kind === 'worker') {
        const w = report.parse(out.output);
        // Only the local transcript path may preserve surrounding whitespace.
        const exact = r.verbatimInput && w.status === 'done' ? raw?.summary : undefined;
        if (typeof exact === 'string' && exact.length > 8000)
          throw Error('Exact transcript exceeds the 8000 character limit.');
        r.result = typeof exact === 'string' ? exact : w.summary;
        if (w.checks?.length) r.checks = w.checks;
        if (w.caveats?.length) r.caveats = w.caveats;
        r.status = w.status;
        if (w.status === 'blocked') {
          r.blocker = w.blocker && w.blocker !== 'none' ? w.blocker : 'other';
        }
        const issue = !r.verbatimInput && calculationIssue(r.checks);
        if (issue) {
          r.status = 'blocked';
          r.blocker = 'verification';
          r.result = bounded(issue + '\nReported summary: ' + r.result, 8000);
        }
      } else {
        const p = plan.parse(out.output);
        const keys = [...new Set(p.keys ?? [])];
        if (p.action !== 'assign' && p.assignments.length) throw Error('Unexpected assignments.');
        if (keys.length && p.action !== 'retrieve' && p.action !== 'complete')
          throw Error('Use keys only to retrieve reports or resolve blockers at completion.');
        if (p.action === 'complete') {
          if (workers(s).length || s.pendingAssignments?.length)
            throw Error('Wait for active and queued workers before completing.');
          checkHandoff(s, keys);
          r.resolves = keys;
        }
        if (p.action === 'retrieve') {
          if (!keys.length || keys.length > 4)
            throw Error('Retrieve one to four finished worker reports by key.');
          for (const key of keys)
            if (!s.runs.some((j) => j.kind === 'worker' && j.key === key && j.ended !== undefined))
              throw Error(`Cannot retrieve ${key}. Choose a finished worker.`);
          // The live CLI only advertises retrieval when a report has missing
          // evidence. Also stop loops from older clients that ignore the schema.
          const seen = new Set(s.reviewedKeys);
          if (keys.every((key) => seen.has(key)))
            throw Error('Those reports were already retrieved. Request new evidence or give a direction.');
          r.requestedReports = keys;
          s.reviewedKeys = [...new Set([...seen, ...keys])];
          s.evidenceKeys = keys;
          s.wake = true;
        } else delete s.evidenceKeys;
        if (p.action === 'wait' && !workers(s).length && !s.wake)
          throw Error('Planner is waiting without active workers. Send new direction.');
        if (p.action === 'assign' || p.action === 'wait') {
          r.waitForBatch = p.waitForBatch === true;
          s.waitForBatch = r.waitForBatch;
        }
        if (p.action === 'assign') dispatch(s, p.assignments, Math.max(r.slotLimit ?? 0, s.settings.slots));
        // Keep a pending full-swarm direction visible when a planner could
        // only defer it under the previous settings. Never retire its result.
        const review =
          p.action === 'wait' &&
          s.reviewOrder &&
          !p.waitForBatch &&
          r.revision !== s.revision &&
          workers(s).length >= s.settings.slots &&
          count(s, 'planner') < s.settings.maxPlans;
        s.reviewOrder = !!review;
        if (review) s.wake = true;
        if (p.action === 'ask') r.askedAfter = s.orders.length;
        // Record accepted decisions only. The count includes queued assignments.
        r.plannerDecision = { action: p.action, assignments: p.assignments.length };
        r.result = p.summary;
        r.status = 'done';
        s.summary = p.summary;
        if (p.action === 'ask' || p.action === 'complete') {
          s.revision++;
          delete s.planRevision;
          delete s.capacityWait;
          s.waitForBatch = false;
          s.status = p.action === 'ask' ? 'attention' : 'complete';
          s.wake = false;
        }
      }
    } catch (e) {
      r.status = 'failed';
      if (r.kind === 'worker') r.blocker = out.blocker ?? (out.error ? 'other' : 'verification');
      const issue = errorText(e);
      r.result =
        typeof raw?.summary === 'string' && raw.summary.trim()
          ? bounded(issue + '\nReported summary: ' + raw.summary.trim(), 8000)
          : issue;
      if (r.kind === 'planner') attention(s, issue);
    }
  }
  r.activity = r.status;
  const detail =
    r.verbatimInput && r.status === 'done'
      ? 'Local transcript of ' + r.verbatimInput
      : (r.result || '').slice(0, 450);
  event(s, r.key, r.status + ' · ' + detail);
  if (r.kind === 'worker') delete s.reviewedKeys;
  if (r.kind === 'worker' && s.status === 'running') {
    if (s.pendingAssignments?.length && r.status === 'done') return;
    delete s.pendingAssignments;
    delete s.capacityWait;
    // With no refill possible, keep any pending review and collect successes until the last worker.
    if (
      r.status === 'done' &&
      workers(s).length &&
      (s.waitForBatch || count(s, 'worker') >= s.settings.maxWorkers)
    )
      return;
    endBatchWait(s);
    if (r.status !== 'done') s.reviewOrder = true;
    // The decision was based on stale results. A fresh pass will see the completed worker.
    invalidate(s, 'Worker returned new information');
  }
}

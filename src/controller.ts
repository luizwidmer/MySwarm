import { createHash } from 'node:crypto';
import { discover } from './catalog.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codexBinary, environment } from './cli.js';
import { z } from 'zod';
import { comparisons } from './calibration.js';
import { choosePlanner, profiles, route } from './manager.js';
import { active, assignment, create, event, id, type Command } from './domain.js';
import { dbPath, Store, indexRow } from './store.js';

export { indexRow };

async function loadCatalog() {
  const binary = codexBinary();
  return { binary, models: await discover(binary) };
}

// A read-only projection. No assignment is scheduled and no swarm is saved.
// Project the active catalog for a saved run, with fresh choices for drafts.
export const managerInput = z.object({
  id: id.optional(),
  preview: assignment.pick({ role: true, task: true, workload: true, owns: true, resolves: true }).optional(),
}).strict();

export async function inspectManager(store: Store, input: z.infer<typeof managerInput>, load = loadCatalog) {
  const { models } = await load();
  const saved = input.id ? store.get(input.id) : undefined;
  const state = saved ?? create({title:'Preview', goal:'Preview', workspace:process.cwd()});
  const current = { ...state, catalog: state.status === 'running' && state.catalog?.length ? state.catalog : models };
  const result = {
    models, routing: state.settings.routing || {}, defaults: profiles(models),
    calibration: comparisons.filter(c => [c.original, c.selected].every(
      pair => current.catalog.some(m => m.id === pair.model && m.efforts.includes(pair.effort)),
    )),
  };
  // Stale saved pins must not prevent the user opening the editor to fix them.
  let planner;
  try {
    planner = choosePlanner(current);
  } catch (error) {
    planner = { reason: error instanceof Error ? error.message : 'Planner unavailable' };
  }
  return { ...result, planner, preview: input.preview ? route(current, input.preview) : undefined };
}

export async function issue(store: Store, c: Command & { mergeRouting?: boolean }, load = loadCatalog) {
  if (c.mergeRouting && (c.action !== 'configure' || !c.settings?.routing))
    throw Error('mergeRouting requires configure with settings.routing.');
  const needsCatalog =
    c.action === 'start' ||
    c.action === 'repair' ||
    (c.action === 'configure' &&
      (c.settings?.plannerModel !== undefined ||
        c.settings?.plannerEffort !== undefined ||
        c.settings?.routing !== undefined));
  const lost = needsCatalog ? store.recover() : undefined;
  const previous = needsCatalog ? store.get(c.id) : undefined;
  if (c.action === 'start' && previous?.supervisorWarning && (previous.owner || lost?.has(c.id)))
    throw Error(previous.supervisorWarning);
  if (c.action === 'start' && previous?.status === 'running')
    throw Error('Already running. Use steer to change direction.');
  const catalog = needsCatalog ? await load() : undefined;
  const { s, token } = store.apply(c, catalog?.models, previous?.revision);
  if (token) {
    try {
      if (!catalog) throw Error('Start the swarm to launch the supervisor.');
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [fileURLToPath(new URL('./supervisor.mjs', import.meta.url)), s.id, token],
          {
            env: { ...environment(), MYSWARM_CODEX: catalog.binary, MYSWARM_DB: dbPath() },
            windowsHide: true,
            detached: true,
            stdio: 'ignore',
          },
        );
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    } catch (e) {
      store.tx(() => {
        const state = store.get(s.id);
        if (state.owner !== token) return;
        delete state.owner;
        delete state.beat;
        state.supervisorWarning = 'Supervisor failed to start. ' + String(e).slice(0, 300);
        state.status = 'attention';
        state.wake = false;
        state.revision++;
        delete state.planRevision;
        event(state, 'Control', state.supervisorWarning);
        store.save(state);
      });
    }
  }
  return store.state(s.id);
}

// Hash the public selection, including file checks and grant changes that
// need not bump the swarm's revision. The list is refreshed independently.
export function conditional(data: ReturnType<typeof dashboard>, ifCurrent?: string) {
  if (!data.current) return data;
  const tag = createHash('sha256').update(JSON.stringify(data.current)).digest('hex');
  return tag === ifCurrent
    ? { swarms: data.swarms, tag, unchanged: true }
    : { ...data, tag };
}

export function dashboard(store: Store, id?: string, compact = false) {
  if (id && compact) {
    const current = store.state(id);
    return { swarms: [indexRow(current)], current };
  }
  store.recover();
  const swarms = store.rows();
  const selected = id ?? swarms.find((s) => !s.archived)?.id ?? swarms[0]?.id;
  return { swarms, current: selected ? store.project(store.get(selected)) : null };
}

type State = ReturnType<Store['state']>;
export function progress(s: State) {
  return {
    id: s.id,
    status: s.status,
    connected: s.connected,
    supervisorWarning: s.supervisorWarning,
    openBlockers: s.openBlockers,
    missingRequired: s.missingRequired,
    acceptedAt: s.acceptedAt,
    archived: s.archived,
    requiredFiles: s.requiredFiles,
    verbatimInputs: s.verbatimInputs,
    capacityWait: s.capacityWait,
    globalLimit: s.globalLimit,
    grantedSlots: s.grantedSlots,
    priority: s.settings.priority ?? 5,
    tokenBudget: s.settings.tokenBudget ?? 0,
    tokens: s.usageSummary.known,
    usageSummary: s.usageSummary,
    tokensLowerBound: s.tokensLowerBound,
    turns: s.runs.length,
    reviewOrder: s.reviewOrder,
    waitForBatch: s.waitForBatch,
  };
}

export function brief(s: State, compact: boolean) {
  return {
    ...progress(s),
    summary: compact ? s.summary.slice(0, 600) : s.summary,
    workspace: s.workspace,
    active: active(s).map((r) => ({
      key: r.key,
      role: r.role,
      status: r.status,
      activity: r.activity,
      model: r.model,
      effort: r.route?.effort ?? r.plannerEffort,
      orderCount: r.orderCount,
    })),
  };
}

export function handoff(store: Store, id: string, run?: string) {
  const s = store.state(id);
  const info = { ...progress(s), summary: s.summary };
  if (run) {
    const selected = s.runs.find((r) => r.key === run);
    if (!selected) throw Error('Unknown run.');
    return { ...info, run: selected };
  }
  return {
    ...info,
    goal: s.goal,
    orders: s.orders,
    evidenceKeys: s.evidenceKeys,
    runs: s.runs.map((r) => ({
      key: r.key,
      role: r.role,
      model: r.model,
      route: r.route,
      tokens: r.tokens,
      usage: r.usage,
      plannerReason: r.plannerReason,
      plannerDemand: r.plannerDemand,
      plannerDecision: r.plannerDecision,
      timingAdvice: r.timingAdvice,
      blocker: r.blocker,
      plannerEffort: r.plannerEffort,
      waitForBatch: r.waitForBatch,
      orderCount: r.orderCount,
      askedAfter: r.askedAfter,
      checks: r.checks,
      caveats: r.caveats,
      requestedReports: r.requestedReports,
      verbatimInput: r.verbatimInput,
      attachedInputs: r.attachedInputs,
      skippedInputs: r.skippedInputs,
      inputStatus: r.inputStatus,
      dependsOn: r.dependsOn,
      resolves: r.resolves,
      status: r.status,
      summary: r.result?.slice(0, 650),
      artifacts: r.artifacts,
    })),
  };
}

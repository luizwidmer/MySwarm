import { missingFiles, unresolved } from './workflow.js';
import { tiers, validateSettings, type Model } from './manager.js';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import {
  active,
  control,
  event,
  overlaps,
  workers,
  type Settings,
  type Swarm,
  type Command,
} from './domain.js';
import { usageSummary } from './usage.js';

const lease = 30_000;
export const dbPath = () => process.env.MYSWARM_DB || join(homedir(), '.myswarm', 'state.sqlite');
export function publicState(s: Swarm, globalLimit = s.globalLimit ?? 0) {
  const { owner, beat, ...data } = s;
  const usage = usageSummary(s.runs);
  return {
    ...data,
    globalLimit,
    openBlockers: unresolved(s).map((r) => r.key),
    missingRequired: missingFiles(s),
    usageSummary: usage,
    tokensLowerBound: usage.missing > 0 || usage.active > 0,
    connected: Boolean(owner && beat && Date.now() - beat < lease),
  };
}

export function indexRow(s: Swarm) {
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    updated: s.updated,
    slots: s.settings.slots,
    active: active(s).length,
    workers: workers(s).length,
    archived: !!s.archived,
    priority: s.settings.priority ?? 5,
    acceptedAt: s.acceptedAt,
    supervisorWarning: s.supervisorWarning,
    capacityWait: !!s.capacityWait,
  };
}

// Keep the two-column swarms table compatible with older supervisors. Their
// writes invalidate just the corresponding summary, rebuilt on the next read.
const schema = `
  CREATE TABLE IF NOT EXISTS swarm_index (
    id TEXT PRIMARY KEY, status TEXT, updated INTEGER, beat INTEGER, active INTEGER,
    demand INTEGER, created INTEGER, summary TEXT
  );
  CREATE INDEX IF NOT EXISTS swarm_updated ON swarm_index(updated DESC);
  CREATE INDEX IF NOT EXISTS swarm_status ON swarm_index(status);
  CREATE INDEX IF NOT EXISTS swarm_lease ON swarm_index(beat) WHERE beat IS NOT NULL;
  CREATE INDEX IF NOT EXISTS swarm_active ON swarm_index(active) WHERE active > 0;
  CREATE TABLE IF NOT EXISTS worker_limit (slot INTEGER PRIMARY KEY CHECK(slot=1), value INTEGER NOT NULL);
  CREATE TRIGGER IF NOT EXISTS swarm_insert AFTER INSERT ON swarms BEGIN
    INSERT OR REPLACE INTO swarm_index(id) VALUES(NEW.id);
  END;
  CREATE TRIGGER IF NOT EXISTS swarm_update AFTER UPDATE OF data ON swarms BEGIN
    UPDATE swarm_index SET status=NULL WHERE id=NEW.id;
  END;
  CREATE TRIGGER IF NOT EXISTS swarm_delete AFTER DELETE ON swarms BEGIN
    DELETE FROM swarm_index WHERE id=OLD.id;
  END;
`;

function repair(settings: Settings, models: Model[]): Partial<Settings> {
  if (!models.length) throw Error('No models available for repair.');
  function fix(model?: string | null, effort?: string | null) {
    const pinned = models.find((m) => m.id === model);
    const choices = pinned ? [pinned] : models;
    return {
      ...(model && !pinned ? { model: null } : {}),
      ...(effort && !choices.some((m) => m.efforts.some((e) => e === effort)) ? { effort: null } : {}),
    };
  }
  const planner = fix(settings.plannerModel, settings.plannerEffort);
  const routing = { ...settings.routing };
  for (const tier of tiers) {
    const rule = routing[tier];
    if (rule) routing[tier] = { ...rule, ...fix(rule.model, rule.effort) };
  }
  return {
    ...settings,
    ...('model' in planner ? { plannerModel: null } : {}),
    ...('effort' in planner ? { plannerEffort: null } : {}),
    ...(settings.routing ? { routing } : {}),
  };
}

function mergeRules(settings: Settings, patch: Partial<Settings>) {
  const routing = { ...settings.routing };
  for (const tier of tiers) {
    const edit = patch.routing?.[tier];
    if (edit) routing[tier] = { ...routing[tier], ...edit };
  }
  return { ...patch, routing };
}
function alive(pid?: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export class Store {
  db: DatabaseSync;
  constructor(path: string | DatabaseSync = dbPath()) {
    if (typeof path === 'string' && path !== ':memory:')
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = typeof path === 'string' ? new DatabaseSync(path) : path;
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS swarms (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
    );
    this.tx(() => {
      const installed = this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='swarm_index'")
        .get();
      this.db.exec(schema);
      if (!installed) this.db.exec('INSERT INTO swarm_index(id) SELECT id FROM swarms');
      this.refreshIndex();
    });
  }
  // The native panel can be remounted in a different process or an opaque iframe.
  rememberSelection(id: string) {
    this.tx(() => {
      this.get(id);
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS dashboard_selection (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL)',
      );
      this.db.prepare('INSERT OR REPLACE INTO dashboard_selection VALUES(1,?)').run(id);
    });
  }
  selection(): string | undefined {
    if (
      !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dashboard_selection'").get()
    )
      return;
    return this.db.prepare('SELECT id FROM dashboard_selection JOIN swarms USING(id) WHERE slot=1').get()
      ?.id as string | undefined;
  }
  close() {
    this.db.close();
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  save(s: Swarm): void {
    if (!this.db.isTransaction) return this.tx(() => this.save(s));
    this.db.prepare('INSERT OR REPLACE INTO swarms(id,data) VALUES(?,?)').run(s.id, JSON.stringify(s));
    this.index(s);
  }
  private index(s: Swarm) {
    const row = indexRow(s);
    const pending =
      s.pendingAssignments?.length || (s.wake || s.capacityWait || row.active > row.workers ? row.slots : 0);
    const remaining = s.settings.maxWorkers - s.runs.filter((r) => r.kind === 'worker').length;
    const demand =
      s.status === 'running' && pending
        ? Math.max(0, Math.min(pending, remaining, row.slots - row.workers))
        : 0;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO swarm_index
      (id,status,updated,beat,active,demand,created,summary) VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(
        s.id,
        s.status,
        s.updated,
        s.owner ? (s.beat ?? 0) : null,
        row.active,
        demand,
        s.created,
        JSON.stringify(row),
      );
  }
  private refreshIndex() {
    for (const { id } of this.db.prepare('SELECT id FROM swarm_index WHERE status IS NULL').all())
      this.index(this.get(String(id)));
  }
  rows() {
    return this.db
      .prepare('SELECT summary FROM swarm_index ORDER BY updated DESC')
      .all()
      .map((r) => JSON.parse(String(r.summary)) as ReturnType<typeof indexRow>);
  }
  globalLimit() {
    return Number(this.db.prepare('SELECT value FROM worker_limit WHERE slot=1').get()?.value ?? 0);
  }
  // Engine calls this under the reservation transaction. Existing workers
  // retain their slots even when the ceiling or their priority is lowered.
  grant(s: Swarm, limit = this.globalLimit()) {
    const own = workers(s).length;
    if (!limit) return Math.max(own, s.settings.slots);
    if (this.db.isTransaction) this.refreshIndex();
    let available = limit - own;
    const priority = s.settings.priority ?? 5;
    for (const row of this.db
      .prepare(
        `SELECT summary, demand, created, beat FROM swarm_index
      WHERE (status='running' OR active>0) AND id<>?`,
      )
      .all(s.id)) {
      const other = JSON.parse(String(row.summary)) as ReturnType<typeof indexRow>;
      available -= other.workers;
      const ahead =
        other.priority > priority ||
        (other.priority === priority &&
          (Number(row.created) < s.created || (row.created === s.created && other.id < s.id)));
      if (ahead && Number(row.beat) > Date.now() - lease) available -= Number(row.demand);
    }
    return own + Math.max(0, Math.min(available, s.settings.slots - own));
  }
  state(id: string) {
    this.recover();
    return this.project(this.get(id));
  }
  project(s: Swarm) {
    const limit = this.globalLimit();
    return publicState({ ...s, grantedSlots: this.grant(s, limit) }, limit);
  }
  get(id: string): Swarm {
    const row = this.db.prepare('SELECT data FROM swarms WHERE id=?').get(id);
    if (!row) throw Error('Swarm not found.');
    return JSON.parse(String(row.data));
  }
  all(): Swarm[] {
    return this.db
      .prepare('SELECT data FROM swarms')
      .all()
      .map((row) => JSON.parse(String(row.data)) as Swarm)
      .sort((a, b) => b.updated - a.updated);
  }
  // Never restart stranded work automatically. A surviving process must exit first.
  recover() {
    const cutoff = Date.now() - lease;
    const stale = this.db.prepare('SELECT id FROM swarm_index WHERE beat<=?');
    if (!stale.get(cutoff) && !this.db.prepare('SELECT 1 FROM swarm_index WHERE status IS NULL').get())
      return;
    return this.tx(() => {
      this.refreshIndex();
      const lost = new Set<string>();
      for (const { id } of stale.all(cutoff)) {
        const s = this.get(String(id));
        let changed = false;
        for (const r of active(s)) {
          if (alive(r.pid)) {
            if (r.status === 'stopping' && r.cancel) continue;
            r.status = 'stopping';
            r.cancel = r.activity = 'Supervisor disconnected';
          } else {
            r.status = 'interrupted';
            r.ended = Date.now();
            r.result = r.activity = 'Supervisor disconnected.';
          }
          changed = true;
        }
        const surviving = active(s).length > 0;
        const warning = surviving
          ? 'Supervisor disconnected with surviving processes. Wait for them to exit before resuming.'
          : 'Supervisor disconnected. Review any files before resuming.';
        if (!changed && s.owner === 'disconnected' && s.supervisorWarning === warning) continue;
        if (surviving) {
          // Revoke the old token even if a stalled supervisor later wakes up.
          s.owner = 'disconnected';
          s.beat = 0;
        } else {
          delete s.owner;
          delete s.beat;
        }
        s.revision++;
        delete s.planRevision;
        if (s.status === 'running') s.status = 'attention';
        s.wake = false;
        delete s.pendingAssignments;
        delete s.capacityWait;
        delete s.steerDeadline;
        s.supervisorWarning = warning;
        event(s, 'Control', warning);
        this.save(s);
        lost.add(s.id);
      }
      return lost;
    });
  }
  apply(request: Command & { mergeRouting?: boolean }, catalog?: Model[], revision?: number) {
    const lost = this.recover();
    return this.tx(() => {
      const { mergeRouting, ...c } = request;
      const s = this.get(c.id);
      // Only field-guarded patches may cross unrelated future-setting edits.
      const patch =
        c.action === 'configure' &&
        c.expectedSettings &&
        !c.instruction &&
        (!c.settings?.routing || mergeRouting);
      if (
        revision !== undefined &&
        s.revision !== revision &&
        !(patch && revision >= (s.planRevision ?? s.revision) && revision < s.revision)
      )
        throw Error('The command changed during model discovery. Check current status.');
      if (c.action === 'limit') {
        if (c.globalLimit === undefined || !Number.isSafeInteger(c.globalLimit) || c.globalLimit < 0)
          throw Error('Choose a non-negative global worker limit. Zero disables it.');
        this.db.prepare('INSERT OR REPLACE INTO worker_limit VALUES(1,?)').run(c.globalLimit);
        return { s, token: undefined };
      }
      if (catalog) s.catalog = catalog;
      if (c.action === 'repair') {
        c.settings = repair(s.settings, catalog ?? []);
        c.action = 'configure';
      } else if (mergeRouting) {
        if (c.action !== 'configure' || !c.settings?.routing)
          throw Error('mergeRouting requires configure with settings.routing.');
        c.settings = mergeRules(s.settings, c.settings);
      }
      if (c.action === 'start') {
        if (lost?.has(s.id) || (s.owner && Date.now() - (s.beat || 0) >= lease))
          throw Error(s.supervisorWarning ?? 'Supervisor disconnected with surviving processes.');
        if (
          s.access === 'workspace-write' &&
          this.db
            .prepare("SELECT id FROM swarm_index WHERE status='running' OR active>0")
            .all()
            .map(({ id }) => this.get(String(id)))
            .some(
              (o) =>
                o.id !== s.id &&
                o.access === 'workspace-write' &&
                (o.status === 'running' || active(o).length) &&
                overlaps(o.workspace, s.workspace),
            )
        )
          throw Error('Another write-enabled swarm is active in this workspace.');
      }
      control(s, c);
      if (c.action === 'start' || c.action === 'configure') validateSettings(s);
      let token: string | undefined;
      if (c.action === 'start' && s.status === 'running' && !s.owner) {
        delete s.supervisorWarning;
        token = randomUUID();
        s.owner = token;
        s.beat = Date.now();
      }
      this.save(s);
      return { s, token };
    });
  }
  stopAll() {
    this.recover();
    return this.tx(() => {
      for (const { id } of this.db.prepare("SELECT id FROM swarm_index WHERE status<>'complete'").all()) {
        const s = this.get(String(id));
        control(s, { id: s.id, action: 'stop' });
        this.save(s);
      }
    });
  }
}

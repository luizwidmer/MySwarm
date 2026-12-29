import { active, currentDecision, finish, nextPlan, type Swarm, type Run, type Outcome } from './domain.js';
import type { Store } from './store.js';

export type Handle = { pid?: number; stop: () => void; start?: () => void };
export type Launch = (
  s: Swarm,
  r: Run,
  done: (result: Outcome) => void,
  progress: (msg: string) => void,
) => Handle;

// One owner per swarm. Commands and dispatch share a SQLite write lock so a
// committed pause or course change cannot race a stale decision into a launch.
export class Engine {
  live = new Map<string, Handle>();
  outcomes = new Map<string, Outcome>();
  progress = new Map<string, string>();
  constructor(
    readonly store: Store,
    readonly id: string,
    readonly token: string,
    readonly launch: Launch,
  ) {}
  tick() {
    const staged = new Map<string, Handle>();
    try {
      const more = this.store.tx(() => {
        const s = this.store.get(this.id);
        if (s.owner !== this.token) {
          for (const handle of this.live.values()) handle.stop();
          return false;
        }
        const before = s.updated;
        const waiting = s.capacityWait;
        const hadOutputs = this.outcomes.size > 0;
        let dirty = false;
        for (const r of active(s)) {
          if (this.outcomes.has(r.key)) {
            if (r.kind === 'planner') s.grantedSlots = this.store.grant?.(s) ?? s.settings.slots;
            finish(s, r, this.outcomes.get(r.key)!);
            this.live.delete(r.key);
            this.outcomes.delete(r.key);
            this.progress.delete(r.key);
          }
        }
        if (
          s.status === 'running' &&
          (s.wake || s.pendingAssignments?.length || s.steerDeadline !== undefined)
        )
          s.grantedSlots = this.store.grant?.(s) ?? s.settings.slots;
        nextPlan(s);
        if (waiting !== s.capacityWait) dirty = true;
        for (const r of active(s)) {
          const handle = this.live.get(r.key);
          if (r.cancel) {
            if (handle) handle.stop();
            else finish(s, r, {});
            continue;
          }
          const info = this.progress.get(r.key);
          if (info && info !== r.activity) {
            r.activity = info;
            dirty = true;
          }
          if (!handle) {
            try {
              const job = this.launch(
                s,
                r,
                (out) => this.outcomes.set(r.key, out),
                (msg) => this.progress.set(r.key, msg),
              );
              this.live.set(r.key, job);
              if (job.start) staged.set(r.key, job);
              r.pid = job.pid;
            } catch (e) {
              this.outcomes.set(r.key, { error: String(e), blocker: 'runtime' });
            }
            dirty = true;
          }
        }
        if (s.status !== 'running' && !active(s).length) {
          delete s.owner;
          delete s.beat;
          this.store.save(s);
          return false;
        }
        if (dirty || hadOutputs || before !== s.updated || Date.now() - (s.beat || 0) > 2000) {
          s.beat = Date.now();
          this.store.save(s);
        }
        return true;
      });
      // Activation is separate from reservation. A failed first transaction has
      // never supplied an assignment. Recheck controls under the same write lock
      // as commands before releasing the prompt for a committed reservation.
      if (staged.size)
        this.store.tx(() => {
          const state = this.store.get(this.id);
          for (const [key, job] of staged) {
            const run = active(state).find((r) => r.key === key);
            if (
              state.owner !== this.token ||
              !run ||
              run.cancel ||
              !currentDecision(state, run) ||
              state.status !== 'running'
            ) {
              if (run && !run.cancel && state.owner === this.token) {
                run.cancel = 'Command changed before dispatch';
                run.status = 'stopping';
                this.store.save(state);
              }
              job.stop();
            } else {
              job.start!();
            }
          }
        });
      return more;
    } catch (error) {
      for (const job of staged.values()) job.stop();
      throw error;
    }
  }
}

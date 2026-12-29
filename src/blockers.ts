import type { Run, Swarm } from './domain.js';

export function constrained(cause: Run['blocker']) {
  return cause === 'input' || cause === 'access' || cause === 'tool' || cause === 'runtime';
}

// A failed replacement leaves its predecessor open. A later successful retry
// closes the entire chain. Preserve the original runs for central review.
export function unresolved(s: Swarm) {
  const resolved = new Set(s.orders.flatMap((o) => o.waive ?? []));
  const open: Run[] = [];
  for (let i = s.runs.length - 1; i >= 0; i--) {
    const r = s.runs[i];
    if (r.kind === 'worker' && (r.status === 'done' || resolved.has(r.key))) {
      for (const key of r.resolves ?? []) resolved.add(key);
      if (r.route?.workload.retryOf) resolved.add(r.route.workload.retryOf);
    } else if (r.kind === 'worker' && (r.status === 'blocked' || r.status === 'failed')) {
      open.push(r);
    }
  }
  return open.reverse();
}

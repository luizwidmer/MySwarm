import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { Run, Swarm } from './domain.js';

export const defaults = {
  priority: 5,
  tokenBudget: 0,
  adaptivePlanner: true,
  plannerEffort: null,
  steerMode: 'adaptive' as const,
};

// Compare just the leaves the editor actually read, including individual tier fields.
export function checkExpected(current: unknown, expected: unknown, path = 'settings') {
  if (expected && typeof expected === 'object') {
    for (const [key, value] of Object.entries(expected))
      checkExpected((current as Record<string, unknown> | undefined)?.[key], value, path + '.' + key);
  } else if ((current ?? null) !== (expected ?? null)) {
    throw Error(`Settings conflict at ${path}. Reload the current value before saving.`);
  }
}

export function relativeFile(path: string) {
  return (
    !isAbsolute(path) &&
    !/[:*?"<>|\x00-\x1f]/.test(path) &&
    !path.split(/[\\/]/).some((p) => !p || p === '.' || p === '..' || /[. ]$/.test(p))
  );
}

export function missingFiles(s: Swarm) {
  return (s.requiredFiles ?? []).filter((name) => {
    if (!relativeFile(name)) return true;
    const file = resolve(s.workspace, name);
    try {
      return relative(file, realpathSync.native(file)) !== '' || !statSync(file).isFile();
    } catch {
      return true;
    }
  });
}

// A failed replacement leaves its predecessor open. A later successful retry
// closes the entire chain. Preserve the original runs for central review.
export function unresolved(s: Swarm) {
  const resolved = new Set(s.orders.flatMap(o => o.waive ?? []));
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

export function checkHandoff(s: Swarm, keys: string[] = []) {
  const open = unresolved(s).map((r) => r.key);
  // A planner may cite an existing resolution, but cannot grant itself a waiver.
  const invalid = keys.find((key) => !s.runs.some(r => r.kind === 'worker' && r.key === key && ['failed','blocked'].includes(r.status)));
  if (invalid) throw Error(invalid + ' is not a blocked or failed worker.');
  const remaining = open;
  const missing = missingFiles(s);
  const problems = [];
  if (remaining.length)
    problems.push(
      `Unresolved workers: ${remaining.join(', ')}. Retry, replace or request an explicit central waiver.`,
    );
  if (missing.length) problems.push('Missing required files: ' + missing.join(', '));
  if (problems.length) throw Error(problems.join(' '));
}

export function bounded(text: string, limit: number) {
  if (text.length <= limit) return text;
  const marker = ' [truncated] ';
  const tail = Math.floor((limit - marker.length) / 3);
  return (
    text.slice(0, limit - marker.length - tail).replace(/[\uD800-\uDBFF]$/, '') +
    marker +
    text.slice(-tail).replace(/^[\uDC00-\uDFFF]/, '')
  );
}

export function artifactsOf(value: unknown) {
  const refs: string[] = [];
  if (!Array.isArray(value)) return refs;
  let remaining = 15000;
  let omitted: string | undefined;
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    if (refs.length >= 30 || entry.length > remaining) {
      omitted ??= entry;
      continue;
    }
    refs.push(entry);
    remaining -= entry.length;
  }
  if (omitted !== undefined) {
    const marker = ' [artifact list truncated]';
    if (refs.length === 30 || remaining < marker.length) {
      omitted = refs.pop()!;
      remaining += omitted.length;
    }
    while (remaining < marker.length) remaining += refs.pop()!.length;
    refs.push(omitted.slice(0, remaining - marker.length) + marker);
  }
  return refs;
}

export function errorText(error: unknown) {
  if (error instanceof z.ZodError)
    return error.issues
      .slice(0, 4)
      .map((issue) => (issue.path.join('.') || 'output') + ': ' + issue.message)
      .join(' / ')
      .slice(0, 1200);
  return (error instanceof Error ? error.message : String(error)).slice(0, 1200);
}

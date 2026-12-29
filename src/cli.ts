import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUsage, type TokenUsage } from './usage.js';
import { plannerEvidence, prompt } from './prompts.js';
import { inspectInputs, readInputs, exactNames, spellingIssue } from './inputs.js';
import type { Launch } from './engine.js';
import { event, type Swarm, type Run } from './domain.js';

const windows = process.platform === 'win32';
export function codexBinary() {
  const explicit = process.env.MYSWARM_CODEX;
  if (explicit) {
    if (isAbsolute(explicit) && existsSync(explicit)) return explicit;
    throw Error('MYSWARM_CODEX must be an existing absolute executable path.');
  }
  const found = spawnSync(windows ? 'where.exe' : 'which', [windows ? 'codex.exe' : 'codex'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3000,
  });
  const path = found.stdout
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => isAbsolute(l) && existsSync(l));
  if (!path) throw Error('Codex CLI not found. Set MYSWARM_CODEX to an absolute executable path.');
  return path;
}
export function environment() {
  const allowed = new Set([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'HOMEDRIVE',
    'HOMEPATH',
    'HOME',
    'USERNAME',
    'USER',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
    'LANG',
    'LC_ALL',
    'CODEX_HOME',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
  ]);
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.has(k.toUpperCase())));
}
export function cliArgs(s: Swarm, r: Run, context?: ReturnType<typeof plannerEvidence>) {
  const write = r.kind === 'worker' && r.owns.length > 0 && s.access === 'workspace-write';
  const effort = r.kind === 'planner' ? r.plannerEffort : r.route?.effort;
  const kind =
    r.kind === 'planner' && !(context ?? plannerEvidence(s)).retrievable.length ? 'direct-planner' : r.kind;
  const schema = fileURLToPath(new URL('./' + kind + '.json', import.meta.url));
  return [
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    // Central chat supplies the brief. Avoid loading personal history on every child turn.
    '--disable',
    'memories',
    '--json',
    '--color',
    'never',
    '--skip-git-repo-check',
    '--disable',
    'plugins',
    '--disable',
    'apps',
    '--disable',
    'hooks',
    '--disable',
    'multi_agent',
    '--disable',
    'multi_agent_v2',
    // The manager already chose the model. The planner relies only on its packet.
    '--disable',
    'model_catalog_in_context',
    '--disable',
    'sleep_tool',
    ...(r.kind === 'planner' ? ['--disable', 'shell_tool'] : []),
    '-c',
    'agents.max_depth=0',
    '-c',
    'approval_policy="never"',
    '-c',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    ...(windows ? ['-c', 'windows.sandbox="unelevated"'] : []),
    '--sandbox',
    write ? 'workspace-write' : 'read-only',
    '--cd',
    s.workspace,
    ...(r.model ? ['--model', r.model] : []),
    ...(effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(effort)] : []),
    '--output-schema',
    schema,
    '-',
  ];
}
// Capture the actual prompt selection once at launch. Only names and skip reasons enter history.
export function prepareInputs(s: Swarm, r: Run): Record<string, string> {
  if (r.kind !== 'worker') return {};
  const requested = r.inputs ?? [];
  const reasons = new Map<string, string>();
  const sources = readInputs(s.workspace, s.goal, requested, (name, reason) => reasons.set(name, reason));
  r.attachedInputs = Object.keys(sources);
  r.skippedInputs = [...new Set(requested)].filter((name) => !Object.hasOwn(sources, name));
  const status = inspectInputs(s.workspace, s.goal, [...(r.inspect ?? []), ...r.skippedInputs]);
  if (status.length) r.inputStatus = status;
  for (const name of r.skippedInputs)
    event(s, r.key, `Skipped input ${name.slice(0, 255)} (${reasons.get(name) ?? 'input limit'}).`);
  return sources;
}
export function launcher(binary: string): Launch {
  return (s, r, done, progress) => {
    if (r.kind === 'worker' && r.verbatimInput) {
      const name = r.verbatimInput;
      // Match the normal reservation lifecycle. A cancelled reservation must
      // settle even when the engine never calls start().
      let settled = false;
      const complete = (output: object) => {
        if (settled) return;
        settled = true;
        done({ output, tokens: 0 });
      };
      return {
        stop: () => complete({}),
        start: () => {
          if (settled) return;
          if (
            s.access !== 'read-only' ||
            s.orders.length ||
            !s.verbatimInputs?.includes(name) ||
            r.owns.length ||
            r.inspect?.length ||
            r.inputs?.length !== 1 ||
            r.inputs[0] !== name
          )
            return complete({ status: 'blocked', blocker: 'access', summary: 'Transcript is not approved.', artifacts: [] });
          let reason = 'unavailable';
          const source = readInputs(s.workspace, s.goal, [name], (_, why) => {
            reason = why;
          })[name];
          if (source === undefined || !source.trim() || source.length > 8000) {
            const issue =
              source === undefined ? reason : !source.trim() ? 'empty file' : 'over 8000 characters';
            return complete({
              status: 'blocked',
              blocker: 'input',
              summary: 'Cannot transcribe ' + name + ' (' + issue + ').',
              artifacts: [],
            });
          }
          complete({
            status: 'done',
            summary: source,
            artifacts: [],
            checks: ['Copied the approved UTF-8 input without truncation.'],
          });
        },
      };
    }
    const context = r.kind === 'planner' ? plannerEvidence(s) : undefined;
    const sources = prepareInputs(s, r);
    const brief = prompt(s, r, sources, context);
    const names = exactNames(sources);
    const child = spawn(binary, cliArgs(s, r, context), {
      cwd: s.workspace,
      env: environment(),
      stdio: 'pipe',
      windowsHide: true,
      detached: !windows,
    });
    let final = '',
      error = '',
      stderr = '',
      usage: TokenUsage | undefined,
      commands = 0,
      closed = false,
      stopping = false;
    const stop = () => {
      if (closed || stopping || !child.pid || child.exitCode !== null) return;
      stopping = true;
      if (windows) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          if (!closed) child.kill();
        });
        killer.on('exit', (code) => {
          if (code && !closed) child.kill();
        });
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timeout = setTimeout(() => {
      error = 'Turn exceeded ' + s.settings.timeoutMinutes + ' minutes.';
      stop();
    }, s.settings.timeoutMinutes * 60_000);
    child.on('error', (e) => {
      error = e.message;
    });
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', (v) => {
      stderr = (stderr + v).slice(-1800);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const e = JSON.parse(line);
        if (e.type === 'item.completed' && e.item?.type === 'command_execution') commands++;
        if (e.type === 'turn.started') progress('Working');
        if (e.type === 'item.started')
          progress(e.item?.type === 'command_execution' ? 'Running a command' : 'Working');
        if (e.type === 'item.completed' && e.item?.type === 'agent_message') final = e.item.text;
        if (e.type === 'turn.failed') error = e.error?.message || 'Codex turn failed.';
        if (e.type === 'turn.completed') usage = readUsage(e.usage, commands);
      } catch {
        /* Only structured CLI events affect a turn. */
      }
    });
    child.on('close', (code) => {
      closed = true;
      clearTimeout(timeout);
      const stats = usage ? { tokens: usage.input + usage.output, usage } : {};
      if (code !== 0 || error) {
        const detail = (error || stderr || 'Codex exited with status ' + code)
          .replace(/(?:Bearer\s+|sk-)[^\s]+/gi, '[redacted]')
          .slice(-800);
        done({ error: detail, blocker: 'runtime', ...stats });
        return;
      }
      try {
        const output = JSON.parse(final);
        if (output?.status === 'done' && r.kind === 'worker' && r.owns.length) {
          const issue = spellingIssue(s.workspace, r.owns, names);
          if (issue) {
            output.status = 'blocked';
            output.blocker = 'verification';
            // The domain applies the same bounded recovery and marker as for other long reports.
            output.summary = issue + ' Worker reported: ' + String(output.summary);
          }
        }
        done({ output, ...stats });
      } catch {
        done({ error: 'Codex returned no valid structured final response.', blocker: 'verification', ...stats });
      }
    });
    // codex exec reads its assignment only from stdin. Do not send the
    // brief until the supervisor has committed the PID and turn to SQLite.
    return {
      pid: child.pid,
      stop,
      start: () => {
        if (!stopping && !closed) child.stdin.end(brief);
      },
    };
  };
}

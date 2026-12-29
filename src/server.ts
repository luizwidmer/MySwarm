import { discover } from './catalog.js';
import { codexBinary } from './cli.js';
import { profiles } from './manager.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { Store } from './store.js';
import { command, create, createInput, id } from './domain.js';
import { brief, conditional, dashboard, handoff, indexRow, issue, progress } from './controller.js';

const store = new Store();
const uri = 'ui://myswarm/dashboard.html';
const html = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8');
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const edit = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const select = z.object({ id: id.optional() });
function result(data: Record<string, unknown>, text?: string) {
  return {
    content: [{ type: 'text' as const, text: text ?? JSON.stringify(data) }],
    structuredContent: data,
  };
}
function snapshot(key?: string, compact = false, ifCurrent?: string) {
  const data = dashboard(store, key, compact);
  const summary = { swarms: data.swarms, current: data.current && brief(data.current, compact) };
  return result(compact ? summary : conditional(data, ifCurrent), JSON.stringify(summary));
}
function server() {
  const mcp = new McpServer(
    { name: 'myswarm', version: '0.1.8' },
    { capabilities: { tools: {}, resources: {} } },
  );
  for (const name of ['myswarm_dashboard', 'myswarm_panel'] as const) {
    const primary = name === 'myswarm_dashboard';
    registerAppTool(
      mcp,
      name,
      {
        title: primary ? 'Open MySwarm dashboard' : 'Open MySwarm panel',
        description: 'Show the live MySwarm command hierarchy, assignments, limits and reports.',
        inputSchema: select,
        annotations: read,
        _meta: {
          ui: { resourceUri: uri },
          ...(primary ? { 'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] } } : {}),
        },
      },
      ({ id }) => snapshot(id ?? store.selection()),
    );
  }
  registerAppTool(
    mcp,
    'myswarm_remember',
    {
      title: 'Remember the selected swarm',
      description: 'Remember only the last swarm ID selected in the native dashboard.',
      inputSchema: z.object({ id }),
      annotations: edit,
      _meta: { ui: { resourceUri: uri, visibility: ['app'] } },
    },
    ({ id }) => {
      store.rememberSelection(id);
      return result({ id });
    },
  );
  // Reopen pinned panels created by older plugin versions.
  for (const [index, resource] of [
    uri,
    'ui://myswarm/control-v4.html',
    'ui://myswarm/control-v3.html',
  ].entries())
    registerAppResource(
      mcp,
      index === 0 ? 'MySwarm' : 'MySwarm (compatibility ' + index + ')',
      resource,
      { description: 'Command the planner and monitor worker reports.' },
      async () => ({
        contents: [
          {
            uri: resource,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { 'openai/ui': { availableDisplayModes: ['fullscreen', 'inline'] } },
          },
        ],
      }),
    );
  mcp.registerTool(
    'myswarm_status',
    {
      title: 'Check swarm status',
      description:
        'Read local swarms and the selected hierarchy. Poll one id with compact=true to omit history. Check supervisorWarning separately from the planner summary. usageSummary counts measured and missing finished turns separately from active turns. Known tokens are a lower bound when tokensLowerBound is true. Complete awaits central review until acceptedAt is set. No work starts.',
      inputSchema: select.extend({ compact: z.boolean().optional(), restore: z.boolean().optional(), ifCurrent: z.string().length(64).optional() }),
      annotations: read,
    },
    ({ id, compact, restore, ifCurrent }) => snapshot(id ?? (restore ? store.selection() : undefined), compact, ifCurrent),
  );
  mcp.registerTool(
    'myswarm_report',
    {
      title: 'Read swarm handoff',
      description:
        'Read supervisor health, planner handoff, required files, central orders, usage coverage and worker evidence. Select run W2 or P1 for its full stored report, dependencies, routing and input delivery.',
      inputSchema: z.object({ id, run: z.string().optional() }),
      annotations: read,
    },
    ({ id, run }) => result(handoff(store, id, run)),
  );
  mcp.registerTool(
    'myswarm_manager',
    {
      title: 'Inspect model manager',
      description:
        'List standard local Codex models, supported reasoning efforts, automatic profiles and current workload routing rules. Does not start any turns.',
      inputSchema: select,
      annotations: read,
    },
    async ({ id }) => {
      const models = await discover(codexBinary());
      const routing = id ? store.state(id).settings.routing || {} : {};
      return result({ models, routing, defaults: profiles(models) });
    },
  );
  mcp.registerTool(
    'myswarm_create',
    {
      title: 'Prepare a swarm',
      description:
        'Save a goal without launching anything. Use an absolute workspace and workspace-relative requiredFiles for handoff checks. Read-only by default. Only with explicit approval, verbatimInputs lists named top-level sources whose full text may be saved in worker reports in read-only mode. Enable workspace-write only for authorized edits. Optional priority runs from 0 to 9 (highest). tokenBudget is a soft warning, zero disables it.',
      inputSchema: createInput,
      annotations: edit,
    },
    (input) => {
      const s = create(input);
      store.save(s);
      return result(store.project(s));
    },
  );
  mcp.registerTool(
    'myswarm_command',
    {
      title: 'Command the planner',
      description:
        'Use start to resume, optionally with an instruction answering a question. Starting consumes local Codex usage. Steer saves direction without resuming paused work. Only when explicitly authorized by central chat, send waive with blocked worker keys and a reason in the start or steer instruction. Pause drains workers. Stop interrupts all turns here. Interrupt targets one worker key. Configure future limits, priority, tokenBudget, steerMode, adaptivePlanner, plannerModel, plannerEffort or routing. Send expectedSettings with original edited values to detect conflicts. mergeRouting=true patches only supplied tier fields (null clears a pin). Otherwise routing replaces the map. Repair clears unavailable pins together. Limit sets the shared worker ceiling via globalLimit (0 disables it) without interrupting workers. Accept after reviewing a complete handoff. Archive inactive swarms or restore them.',
      inputSchema: command.extend({ mergeRouting: z.boolean().optional() }),
      annotations: { ...edit, openWorldHint: true, destructiveHint: true },
    },
    async (c) => {
      const s = await issue(store, c);
      return result(
        s,
        JSON.stringify({ ...indexRow(s), ...progress(s), summary: s.summary, revision: s.revision }),
      );
    },
  );
  mcp.registerTool(
    'myswarm_stop_all',
    {
      title: 'Pause all MySwarm work',
      description:
        'Pause all unfinished MySwarm swarms, invalidate pending plans and request interruption of every active turn. Recheck status until active counts are zero.',
      inputSchema: z.object({}),
      annotations: { ...edit, destructiveHint: true },
    },
    () => {
      store.stopAll();
      return snapshot();
    },
  );
  return mcp;
}
serveStdio(server, { onerror: (e) => console.error(e.message) });

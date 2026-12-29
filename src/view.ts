import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { Run, Settings, Assignment } from './domain.js';
import { route } from './manager.js';
import type { Model, Tier, PlannerChoice } from './manager.js';
import type { dashboard } from './controller.js';
type Snapshot = ReturnType<typeof dashboard> & { tag?: string };
const app = new App(
  { name: 'MySwarm', version: '0.1.11' },
  { availableDisplayModes: ['fullscreen', 'inline'] },
);
const standalone =
  window.parent === window && location.hostname === '127.0.0.1' && location.protocol === 'http:';
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const main = el('main'),
  dialog = document.querySelector('dialog')!,
  form = el<HTMLFormElement>('form');
const submit = el<HTMLButtonElement>('submit');
const switcher = el<HTMLSelectElement>('switcher');
const esc = (x: unknown) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
function fileChecks(s: NonNullable<Snapshot['current']>) {
  return s.requiredFiles?.map((f) => f + ' (' + (!s.missingRequired ? 'unchecked' : s.missingRequired.includes(f) ? 'missing' : 'present') + ')').join(', ') || 'None declared';
}
function reportNotes(runs: Run[], prefix = false) {
  const section = (title: string, field: 'checks' | 'caveats') => {
    const lines = runs.flatMap((r) => (r[field] || []).map((note) => (prefix ? r.key + ' · ' : '') + note));
    return lines.length ? '<h3>' + title + '</h3><p>' + esc(lines.join('\n')) + '</p>' : '';
  };
  return section('Caveats', 'caveats') + section('Reported checks', 'checks');
}
function reviewChecks(s: NonNullable<Snapshot['current']>) {
  const issues = s.runs.filter((r) => r.kind === 'worker' && ['failed','blocked'].includes(r.status));
  const items = issues.map((r) => {
    const by = s.runs.find((j) => j.kind === 'worker' && j.status === 'done' && j.resolves?.includes(r.key));
    const state = s.orders.some(o => o.waive?.includes(r.key)) ? 'waived by central chat' : s.openBlockers?.includes(r.key) ? 'unresolved' : by ? 'resolved by ' + by.key : s.openBlockers ? 'resolved' : 'review required';
    return r.key + ' · ' + state + '\n' + (r.result || r.activity);
  });
  const artifacts = [...new Set(s.runs.flatMap(r=>r.artifacts || []))];
  return reportNotes(s.runs, true) + '<h3>Required files</h3><p>' + esc(fileChecks(s)) + '</p><h3>Reported artifacts</h3><p>' + esc(artifacts.join('\n') || 'None') +
    '</p><h3>Blocked or failed attempts</h3><p>' + esc(items.join('\n\n') || 'None') + '</p>';
}
const status = (s: string) =>
  `<span class="status ${esc(s)}"><i class="dot"></i>${esc(({ attention: 'Needs input', ready: 'Ready', running: 'Running', complete: 'Ready for review', paused: 'Paused' } as Record<string, string>)[s] || s[0].toUpperCase() + s.slice(1))}</span>`;
const date = (n: number) =>
  new Date(n).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const time = (ms: number) =>
  ms < 60000
    ? Math.floor(ms / 1000) + 's'
    : Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's';
const tag = (chat: boolean) =>
  `<span class="tag"><svg viewBox="0 0 24 24">${chat ? '<path d="M5 4H19Q21 4 21 6V15Q21 17 19 17H11L5 21V17Q3 17 3 15V6Q3 4 5 4ZM8 9H16M8 13H13"/>' : '<rect x="9" y="2" width="6" height="6" rx="1"/><path d="M12 8V12M5 16V12H19V16"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="16" y="16" width="6" height="6" rx="1"/>'}</svg></span>`;
const btn = (a: string, label: string, cls = '') =>
  `<button type="button" class="${cls}" data-act="${a}">${label}</button>`;
let data: Snapshot = { current: null, swarms: [] },
  tab = 'activity',
  mode = '',
  target = '',
  worker = '',
  busy = false;
let settingsBefore: Record<string, unknown> = {};
let search = '', activeOnly = false, showArchived = false;
let pending: { selection?: string } | undefined;
function render(next: Snapshot) {
  const previous = data.current?.id;
  const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const rowId = focused?.dataset.id;
  const runKey = focused?.dataset.run;
  const area = focused?.classList.contains('entry') ? '.feed' : '.team';
  data = next;
  const s = data.current;
  const rows = data.swarms.filter((v) => (showArchived || !v.archived) && (!activeOnly || v.active > 0 || v.status === 'running') && v.title.toLocaleLowerCase().includes(search));
  el('total').textContent = String(rows.length);
  el<HTMLButtonElement>('halt').disabled = !data.swarms.some(
    (v) => v.active || !['paused', 'complete'].includes(v.status),
  );
  const options = rows
    .map((v) => `<option value="${v.id}">${esc(v.title)} · ${esc(v.status)}</option>`)
    .join('');
  if (switcher.innerHTML !== options) switcher.innerHTML = options;
  switcher.value = s?.id || '';
  el('list').innerHTML = rows
    .map(
      (v) =>
        `<button data-id="${v.id}" aria-current="${s?.id === v.id}"><span>${esc(v.title)}</span><span class="row">${status(v.acceptedAt ? 'accepted' : v.status)}<small>${v.workers}/${v.slots}</small></span></button>`,
    )
    .join('');
  if (s && previous !== s.id) {
    const nav = el('list'),
      selected = nav.querySelector<HTMLElement>('[aria-current=true]');
    if (selected && nav.clientHeight) {
      const delta = selected.getBoundingClientRect().top - nav.getBoundingClientRect().top;
      if (delta < 0 || delta + selected.offsetHeight > nav.clientHeight)
        nav.scrollTop += delta - nav.clientHeight / 3;
    }
  }
  if (!s) {
    main.innerHTML =
      '<section class="empty">' +
      tag(false) +
      '<h1>Create your first swarm</h1><p>Give the planner a goal and a workspace. Review the brief here before starting any workers.</p>' +
      btn('new', '＋ New swarm', 'solid') +
      '</section>';
    return;
  }
  const scroll = previous === s.id ? document.querySelector('.feed')?.scrollTop : 0;
  const focus =
    document.activeElement instanceof HTMLElement && main.contains(document.activeElement)
      ? document.activeElement.dataset.act
      : null;
  const ws = s.runs.filter((r) => r.kind === 'worker'),
    active = ws.filter((r) => !r.ended),
    plans = s.runs.filter((r) => r.kind === 'planner');
  const live = plans.find((p) => !p.ended);
  const cfg = s.settings,
    running = s.status === 'running',
    done = s.status === 'complete';
  const last = s.orders.at(-1);
  const slots = Math.max(active.length, cfg.slots);
  const usage = s.usageSummary;
  const totalTokens = usage?.known ?? s.runs.reduce((n, r) => n + (r.tokens ?? 0), 0);
  const missing = usage?.missing ?? s.runs.filter((r) => r.ended && r.tokens == null).length;
  const lowerBound = missing > 0 || (usage?.active ?? s.runs.filter((r) => !r.ended).length) > 0;
  const question = !running && !done && !s.archived && [...plans].reverse().find((r) => r.askedAfter !== undefined && r.askedAfter >= s.orders.length);
  const blockers = s.openBlockers ?? ws.filter((r) => ['blocked', 'failed'].includes(r.status)).map(r => r.key);
  const team = Array.from({ length: slots }, (_, i) => {
    const r = active[i],
      wire = i < 3 ? 'wired' : '';
    if (!r) return `<div class="slot ${wire}">Slot ${i + 1} · Idle</div>`;
    return `<button class="worker ${wire}" data-run="${r.key}"><span class="row"><small>${r.key}</small>${status(r.status)}</span><b>${esc(r.role)}</b><span class="task">${esc(r.task)}</span>${r.orderCount !== undefined && r.orderCount < s.orders.length ? '<small>Started before latest direction</small>' : ''}<span class="route">${esc(r.model)}${r.route ? ' · ' + esc(r.route.effort) : ''}</span><span class="meta">${esc(r.activity)} · ${time(Date.now() - r.started)}</span></button>`;
  }).join('');
  const list =
    tab === 'activity'
      ? [...s.log]
          .reverse()
          .map(
            (e) =>
              `<div class="entry"><div class="row"><b>${esc(e.from)}</b><time>${date(e.at)}</time></div><p>${esc(e.text)}</p></div>`,
          )
      : [...s.runs]
          .reverse()
          .map(
            (r) =>
              `<button class="entry" data-run="${r.key}"><span class="row"><b>${r.key} · ${esc(r.role)}</b>${status(r.status)}</span><p>${esc(r.result || r.task)}</p></button>`,
          );
  const stat = (label: string, value: string) =>
    `<div><small>${label}</small><strong>${value}</strong></div>`;
  main.innerHTML = `
  <div class="heading"><div><h1>${esc(s.title)}</h1><div class="meta">${done ? status(s.acceptedAt ? 'accepted' : 'complete') : status(s.status)}<span>${s.access === 'read-only' ? 'Read only' : 'Workspace write'}</span><span>${esc(s.workspace)}</span></div></div>
  <div class="actions">${btn('settings', 'Settings')}${btn('limit', 'Global limit')}${running || active.length || live ? '' : btn(s.archived ? 'restore' : 'archive', s.archived ? 'Restore' : 'Archive')}${done && !s.acceptedAt && !s.archived && !blockers.length && !s.missingRequired?.length ? btn('accept', 'Accept') : ''}${running ? btn('pause', 'Pause dispatch') : done || s.archived || question ? '' : btn('start', s.status === 'ready' ? 'Start swarm' : 'Resume', 'solid')}${running || active.length || live ? btn('stop', 'Stop') : ''}</div></div>
  <section class="stats">${stat('Active workers', active.length + ' <span>/ ' + cfg.slots + '</span>')}${stat('Assignments', ws.length + ' <span>/ ' + cfg.maxWorkers + '</span>')}${stat('Planner turns', plans.length + ' <span>/ ' + cfg.maxPlans + '</span>')}${stat(lowerBound ? 'Tokens · lower bound' : 'Reported tokens', (lowerBound ? '≥ ' : '') + totalTokens.toLocaleString())}</section>
  <div class="notices" aria-live="polite">
    ${usage ? `<p>${usage.measured} measured · ${usage.missing} missing · ${usage.active} active · planner ${usage.planner.toLocaleString()} · workers ${usage.worker.toLocaleString()} · cached ${usage.cached.toLocaleString()}.</p>` : missing ? `<p>${missing} completed turns have no usage counters.</p>` : ''}
    ${s.supervisorWarning ? `<p class="error">Supervisor: ${esc(s.supervisorWarning)}</p>` : ''}
    ${s.capacityWait ? '<p>Waiting for global worker capacity.</p>' : ''}
    ${s.waitForBatch ? '<p>Waiting for the current worker batch.</p>' : ''}
    ${s.reviewOrder ? '<p>Direction pending planner review.</p>' : ''}
    ${question ? `<p>Planner question: ${esc(question.result || s.summary)} ${btn('answer', 'Answer and resume')}</p>` : ''}
    ${cfg.tokenBudget && totalTokens >= cfg.tokenBudget ? '<p>Soft token budget reached. Dispatch continues.</p>' : ''}
    ${s.requiredFiles?.length ? `<p>Required files · ${esc(fileChecks(s))}</p>` : ''}
    ${blockers.length ? `<p>Unresolved workers · ${esc(blockers.join(', '))}. Review reports.</p>` : ''}
    ${s.evidenceKeys?.length ? `<p>Requested evidence: ${esc(s.evidenceKeys.join(', '))}</p>` : ''}
  </div>
  <div class="canvas"><section class="flow">
    <article class="node"><div class="row"><div class="actions" style="border:0;margin:0;padding:0">${tag(true)}<h3>Central chat</h3></div>${btn('brief', 'View brief', 'plain')}</div>
    <p>${esc(last?.text || s.goal)}</p><div class="actions"><small>${last ? 'Latest direction · ' + date(last.at) : 'Original objective'}</small>${s.archived ? '' : btn('steer', 'Direct planner ↗', 'steer')}</div></article>
    <div class="link"></div>
    <article class="node planner"><div class="row"><div class="actions" style="border:0;margin:0;padding:0">${tag(false)}<h3>Planner</h3></div>${live ? status(live.status) : status(running ? 'waiting' : s.acceptedAt ? 'accepted' : s.status)}</div>
    <p>${esc(s.summary)}</p><div class="actions"><small>${esc(live?.model || cfg.plannerModel || s.catalog?.find((m) => m.isDefault)?.id || 'Codex default') + (live?.plannerEffort ? ' / ' + esc(live.plannerEffort) : '') + (live?.plannerReason ? ' · ' + esc(live.plannerReason) : '')}${live ? ' · ' + esc(live.activity) : ''}</small>${btn('summary', done ? 'Final result ↗' : 'View details', 'steer')}</div></article>
    <div class="link"></div>
    <article class="manager row"><div><h3>Model manager</h3><small>${Object.values(cfg.routing || {}).some((v) => v?.model || v?.effort) ? 'Custom rules' : 'Automatic'} · Model and effort per assignment</small></div>${btn('manager', 'Routing', 'steer')}</article>
    <div class="branch"></div><div class="team" style="--columns:${Math.min(slots, 3)}">${team}</div>
    </section>
    <section class="history"><div class="tabs">${['activity', 'reports'].map((t) => `<button data-act="${t}" aria-selected="${tab === t}">${t === 'activity' ? 'Activity' : 'Runs · ' + s.runs.length}</button>`).join('')}</div>
    <div class="feed">${list.join('') || '<p class="muted">No turns yet.</p>'}</div></section></div>`;
  if (scroll) document.querySelector('.feed')!.scrollTop = scroll;
  if (rowId)
    el('list')
      .querySelector<HTMLElement>('[data-id="' + CSS.escape(rowId) + '"]')
      ?.focus({ preventScroll: true });
  else if (runKey && previous === s.id)
    main
      .querySelector<HTMLElement>(area + ' [data-run="' + CSS.escape(runKey) + '"]')
      ?.focus({ preventScroll: true });
  else if (focus)
    main.querySelector<HTMLElement>('[data-act="' + focus + '"]')?.focus({ preventScroll: true });
}
function error(e: unknown) {
  const box = dialog.open ? el('dialog-error') : el('error');
  box.hidden = false;
  box.textContent = e instanceof Error ? e.message : String(e);
}
async function call(name: string, args: Record<string, unknown> = {}) {
  if (standalone) {
    const res = await fetch('/api/' + name, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + (localStorage.getItem('myswarm.session') || ''),
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw Error(await res.text());
    return (await res.json()) as Record<string, unknown>;
  }
  const response = await app.callServerTool({ name: 'myswarm_' + name, arguments: args });
  if (response.isError)
    throw Error(
      response.content?.map((c) => (c.type === 'text' ? c.text : '')).join(' ') || 'Command failed.',
    );
  return response.structuredContent as Record<string, unknown>;
}
function clearRefresh() {
  pending = undefined;
  main.inert = false;
  switcher.value = data.current?.id || '';
}
let saving = Promise.resolve();
async function refresh(selection?: string) {
  // Coalesce slow polls. An explicit selection can always supersede an older request.
  if (!selection && pending) return;
  const request = { selection };
  pending = request;
  const id = selection || data.current?.id;
  main.inert = !!selection && selection !== data.current?.id;
  if (selection) switcher.value = selection;
  try {
    const cached = data;
    const ifCurrent = id && cached.current?.id === id ? cached.tag : undefined;
    const reply = (await call('status', id ? (ifCurrent ? { id, ifCurrent } : { id }) : standalone ? {} : { restore: true })) as
      | Snapshot
      | { unchanged: true; tag: string; swarms: Snapshot['swarms'] };
    if (pending !== request) return;
    if ('unchanged' in reply && (!ifCurrent || reply.tag !== ifCurrent))
      throw Error('Unexpected dashboard cache response.');
    const res = 'unchanged' in reply
      ? { swarms: reply.swarms, tag: reply.tag, current: cached.current }
      : reply;
    if (id && res.current?.id !== id) throw Error('Unexpected swarm in status response.');
    el('error').hidden = true;
    render(res);
    if (standalone && res.current) localStorage.setItem('myswarm.selected', res.current.id);
    if (!standalone && selection && res.current) {
      // Only remember a successful, current choice. Polls never overwrite another panel's choice.
      saving = saving
        .then(async () => {
          await call('remember', { id: selection });
        })
        .catch(error);
    }
  } catch (e) {
    if (pending === request) error(e);
  } finally {
    if (pending === request) clearRefresh();
  }
}
const field = (name: string, label: string, value: unknown = '', props = '') =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${props}></label>`;
const number = (name: string, label: string, value: number, max: number) =>
  field(name, label, value, 'required type="number" min="1" max="' + max + '"');
const area = (name: string, label: string) =>
  `<label>${label}<textarea required name="${name}" maxlength="8000"></textarea></label>`;
function modal(action: string, title: string, body: string, confirm = '') {
  mode = action;
  target = data.current?.id || '';
  el('fields').innerHTML =
    '<h2>' + esc(title) + '</h2>' + body + '<div id="dialog-error" class="error" role="alert" hidden></div>';
  submit.hidden = !confirm;
  submit.textContent = confirm;
  if (!dialog.open) dialog.showModal();
}
function runDetails(r: Run) {
  worker = r.key;
  const details =
    '<div class="detail"><div class="row">' +
    status(r.status) +
    '<small>' +
    time((r.ended || Date.now()) - r.started) +
    ' · ' +
    esc(r.model || 'Codex default') +
    '</small></div>' +
    (r.usage
      ? '<h3>Reported usage</h3><p>' +
        r.usage.input.toLocaleString() +
        ' input' +
        (r.usage.cachedInput !== undefined ? ' (' + r.usage.cachedInput.toLocaleString() + ' cached)' : '') +
        ' · ' +
        r.usage.output.toLocaleString() +
        ' output · ' +
        r.usage.commands +
        ' commands</p>'
      : '') +
    (r.route
      ? '<h3>Model manager</h3><p>' +
        esc(r.route.tier) +
        ' · ' +
        esc(r.route.effort) +
        ' effort' +
        (r.route.targetEffort && r.route.targetEffort !== r.route.effort ? ' · requested ' + esc(r.route.targetEffort) : '') +
        '</p><p>' +
        esc(r.route.reason) +
        '</p>'
      : '') +
    reportNotes([r]) +
    (r.verbatimInput ? '<h3>Local transcript</h3><p>' + esc(r.verbatimInput) + ' · No worker model call</p>' : '') +
    (r.requestedReports?.length ? '<h3>Reports requested</h3><p>' + esc(r.requestedReports.join(', ')) + '</p>' : '') +
    (r.blocker ? '<h3>Blocker type</h3><p>' + esc(r.blocker) + '</p>' : '') +
    (r.plannerDecision ? '<h3>Delegation decision</h3><p>' + esc(r.plannerDecision.action) + ' · ' + esc(r.plannerDecision.assignments) + ' new assignment' + (r.plannerDecision.assignments === 1 ? '' : 's') + '</p>' : '') +
    (r.timingAdvice?.length ? '<h3>Timing guidance at dispatch</h3>' + r.timingAdvice.map(item => '<p>' + esc(item.guidance) + '</p>').join('') : '') +
    (r.plannerReason ? '<h3>Planner routing</h3><p>' + esc(r.plannerReason) + ' · ' + esc(r.plannerEffort || 'automatic') + '</p>' : '') +
    (r.route?.calibration ? '<h3>Calibrated selection</h3><p>Original setting · ' + esc(r.route.calibration.original.model) + ' / ' + esc(r.route.calibration.original.effort) + '</p>' : '') +
    (r.route?.runnerUp ? '<p>Runner-up: ' + esc(r.route.runnerUp) + ' · rule ' + esc(r.route.ruleVersion || 'unknown') + '</p>' : '') +
    (r.dependsOn?.length ? '<h3>Dependencies</h3><p>' + esc(r.dependsOn.join(', ')) + '</p>' : '') +
    (r.resolves?.length ? '<h3>Resolves</h3><p>' + esc(r.resolves.join(', ')) + '</p>' : '') +
    (r.orderCount !== undefined ? '<p>Directions seen: ' + r.orderCount + '</p>' : '') +
    (r.inputStatus?.length ? '<h3>File status at dispatch</h3><p>' + esc(r.inputStatus.map(f => f.name + ' · ' + f.state).join('\n')) + '</p>' : '') +
    (r.attachedInputs?.length ? '<h3>Attached inputs</h3><p>' + esc(r.attachedInputs.join('\n')) + '</p>' : '') +
    (r.skippedInputs?.length ? '<h3>Skipped inputs</h3><p>' + esc(r.skippedInputs.join('\n')) + '</p>' : '') +
    '<h3>Assignment</h3><p>' +
    esc(r.task) +
    '</p><h3>Write ownership</h3><p>' +
    esc(r.owns.join('\n') || 'Read only') +
    (r.inputs?.length ? '</p><h3>Requested inputs</h3><p>' + esc(r.inputs.join('\n')) : '') +
    '</p><h3>Report</h3><p>' +
    esc(r.result || r.activity) +
    '</p>' +
    (r.artifacts?.length ? '<h3>Artifacts</h3><p>' + esc(r.artifacts.join('\n')) + '</p>' : '') +
    '</div>';
  modal(
    'interrupt',
    r.key + ' · ' + r.role,
    details,
    r.kind === 'worker' && !r.ended && !r.cancel ? 'Interrupt worker' : '',
  );
}
type Catalog = {
  models: Model[];
  defaults: { tier: Tier; model: string; effort: Model['efforts'][number] }[];
  routing: NonNullable<Settings['routing']>;
  planner?: PlannerChoice;
};
let catalog: Catalog | undefined;
function selectOverride(select: HTMLSelectElement, value?: string | null) {
  if (!value) return;
  select.value = value;
  // A removed option must not look like an intentional reset to Auto.
  if (!select.value) select.add(new Option(value + ' (unavailable)', value, false, true));
}
function levels(tier: Tier, model: string, selected?: string | null) {
  if (!catalog) return;
  const pick = catalog.models.find((m) => m.id === model);
  const available = model ? (pick?.efforts || []) : [...new Set(catalog.models.flatMap((m) => m.efforts))];
  const effort = el<HTMLSelectElement>('eff-' + tier);
  effort.innerHTML =
    '<option value="">Auto · varies by assignment</option>' +
    available.map((e) => '<option>' + esc(e) + '</option>').join('');
  selectOverride(effort, selected);
}
function previewRoutes() {
  if (!catalog || !data.current) return;
  const routing: Catalog['routing'] = {};
  for (const {tier} of catalog.defaults) {
    const model = el<HTMLSelectElement>('model-' + tier).value || null;
    const effort = el<HTMLSelectElement>('eff-' + tier).value || null;
    routing[tier] = { model, effort: effort as Model['efforts'][number] | null };
  }
  const state = { ...data.current, runs: [], catalog: catalog.models, settings: { ...data.current.settings, routing } };
  type Work = Assignment['workload'];
  const reasoning = el<HTMLSelectElement>('try-reasoning').value as Work['reasoning'];
  const verification = el<HTMLSelectElement>('try-verification').value as Work['verification'];
  for (const {tier} of catalog.defaults) {
    const preview = el('preview-' + tier);
    try {
      const sample = (visual: boolean) => route(state, {
        role: 'Preview', task: 'Preview', owns: [],
        workload: { difficulty: tier, reasoning: reasoning || undefined, verification: verification || undefined,
          visual, highImpact: false, retryOf: '', reason: 'Preview' },
      });
      const normal = sample(false), visual = sample(true);
      const promotion = normal.tier !== tier ? ' · raised to ' + normal.tier : '';
      const measured = normal.calibration ? ' · calibrated' : '';
      preview.textContent = 'Resolved: ' + normal.model + ' / ' + normal.effort + promotion + measured + ' · visual ' + visual.model + ' / ' + visual.effort;
    } catch { preview.textContent = 'Unavailable combination. Choose a compatible model and effort.'; }
  }
}
async function showManager(s: NonNullable<Snapshot['current']>) {
  modal('manager', 'Model manager', '<p>Reading supported models and reasoning levels…</p>');
  const loading = el('dialog-error');
  const current = () => dialog.open && loading.isConnected && target === data.current?.id;
  try {
    const info = (await call('manager', { id: s.id })) as Catalog;
    if (!current()) return;
    catalog = info;
    const fields = info.defaults
      .map(({ tier, model }) => {
        const pick = info.models.find((m) => m.id === model);
        return (
          '<section><h3>' +
          tier[0].toUpperCase() +
          tier.slice(1) +
          '</h3><div class="pair"><label>Model<select name="model-' +
          tier +
          '" id="model-' +
          tier +
          '"><option value="">Auto · base ' +
          esc(pick?.label) +
          '</option>' +
          info.models.map((m) => '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>').join('') +
          '</select></label><label>Reasoning effort<select name="eff-' +
          tier +
          '" id="eff-' +
          tier +
          '"></select></label></div><small id="preview-' + tier + '" aria-live="polite"></small></section>'
        );
      })
      .join('');
    modal(
      'manager',
      'Model manager',
      (info.planner ? '<p><b>Planner at this stage</b> · ' + esc(info.planner.model || 'Default') + ' / ' + esc(info.planner.effort || 'Automatic') + '<br>' + esc(info.planner.reason) + '</p>' : '') +
        '<details><summary>Try a read-only assignment</summary><small>Compare all four tiers below. Calibrated choices use measured results from similar read-only work. These examples start no work and do not change your rules.</small>' +
        '<div class="pair"><label>Reasoning<select id="try-reasoning"><option value="">Tier default</option><option value="direct">Direct</option><option value="sequential">Sequential</option><option value="coupled">Interacting constraints</option><option value="exploratory">Exploratory</option></select></label>' +
        '<label>Verification<select id="try-verification"><option value="">Unspecified</option><option value="objective">Objective</option><option value="judgment">Judgment</option><option value="limited">Limited evidence</option></select></label></div></details>' +
        fields +
        '<small>Changes apply to new assignments. Active workers keep their original settings.</small>',
      'Save rules',
    );
    for (const { tier } of info.defaults) {
      const m = el<HTMLSelectElement>('model-' + tier);
      selectOverride(m, info.routing[tier]?.model);
      levels(tier, m.value, info.routing[tier]?.effort);
      m.onchange = () => {
        levels(tier, m.value, el<HTMLSelectElement>('eff-' + tier).value);
        previewRoutes();
      };
      el<HTMLSelectElement>('eff-' + tier).onchange = previewRoutes;
    }
    el('try-reasoning').onchange = previewRoutes;
    el('try-verification').onchange = previewRoutes;
    previewRoutes();
  } catch (e) {
    if (current()) error(e);
  }
}
function act(action: string) {
  if (busy) return;
  const s = data.current;
  if (action === 'close') return dialog.close();
  if (action === 'new')
    return modal(
      'new',
      'New swarm',
      field('title', 'Name', '', 'required maxlength="100"') +
        area('goal', 'Objective and completion criteria') +
        field('workspace', 'Absolute workspace path', s?.workspace, 'required') +
        '<label>Required files (one per line)<textarea name="requiredFiles"></textarea></label>' +
        '<details><summary>Optional local transcripts</summary><small>Read only. List up to 12 files also named in the objective. A local worker may save a complete file as its report and share the text with the planner. Leave blank for ordinary work.</small><label>Approved text files (one per line)<textarea name="verbatimInputs"></textarea></label></details>' +
        '<div class="pair">' +
        number('slots', 'Parallel workers', 3, 12) +
        '<label>Worker access<select name="access"><option value="read-only">Read only</option><option value="workspace-write">Workspace write</option></select></label></div><small>Saving a brief leaves dispatch paused. Starting uses your Codex account.</small>',
      'Save brief',
    );
  if (action === 'all')
    return modal(
      'all',
      'Pause all swarms?',
      '<p>Stop dispatch and interrupt every active MySwarm turn. Files already changed stay in place.</p>',
      'Pause all',
    );
  if (!s) return;
  const cfg = s.settings;
  const waiverFields = s.openBlockers?.length ? '<fieldset><legend>Optional waivers</legend><small>Only waive work no longer required. Explain why in your instruction.</small>' + s.openBlockers.map(key => '<label><input type="checkbox" name="waive" value="' + esc(key) + '"> Waive ' + esc(key) + '</label>').join('') + '</fieldset>' : '';
  switch (action) {
    case 'manager':
      return void showManager(s);
    case 'settings':
      settingsBefore = { ...cfg };
      return modal(
        action,
        'Swarm settings',
        '<div class="pair">' +
          number('slots', 'Parallel workers', cfg.slots, 12) +
          number('timeoutMinutes', 'Minutes per turn', cfg.timeoutMinutes, 120) +
          number('maxWorkers', 'Total worker limit', cfg.maxWorkers, 100) +
          number('maxPlans', 'Planner turn limit', cfg.maxPlans, 200) +
          '</div>' +
          field('plannerModel', 'Planner model', cfg.plannerModel, 'placeholder="Codex default"') +
          field('plannerEffort', 'Planner effort', cfg.plannerEffort, 'placeholder="Automatic"') +
          field('priority', 'Priority (0–9)', cfg.priority ?? 5, 'type="number" min="0" max="9" required') +
          field('tokenBudget', 'Soft token budget (0 disables)', cfg.tokenBudget ?? 0, 'type="number" min="0" step="1" required') +
          `<label>Planner selection<select name="adaptivePlanner"><option value="true" ${cfg.adaptivePlanner !== false ? 'selected' : ''}>Adaptive</option><option value="false" ${cfg.adaptivePlanner === false ? 'selected' : ''}>Fixed</option></select></label>` +
          `<label>Direction timing<select name="steerMode">${['adaptive', 'immediate', 'batch'].map((v) => `<option value="${v}" ${v === (cfg.steerMode || 'adaptive') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` +
          btn('repair', 'Repair unavailable model pins') +
          '<small>Changes apply to future turns. Lowering capacity lets current workers finish.</small>',
        'Save settings',
      );
    case 'brief':
      return modal(
        action,
        'Central chat',
        '<div class="detail"><p>' +
          esc(s.goal) +
          (s.verbatimInputs?.length ? '</p><h3>Approved local transcripts</h3><p>' + esc(s.verbatimInputs.join('\n')) + (s.orders.length ? ' (disabled after new direction)' : '') : '') +
          '</p>' +
          s.orders.map((o) => '<h3>' + date(o.at) + '</h3><p>' + esc(o.text) + '</p>').join('') +
          '</div>',
      );
    case 'summary':
      return modal(action, 'Planner report', '<div class="detail">' + esc(s.summary) + reviewChecks(s) + '</div>');
    case 'accept':
      return modal(action, 'Accept this handoff?', '<div class="detail">' + esc(s.summary) + reviewChecks(s) + '</div><small>Confirm the actual outputs and checks before recording acceptance.</small>', 'Accept');
    case 'answer':
      return modal(action, 'Answer the planner', area('instruction', 'Answer') + waiverFields + '<small>Send the answer and start dispatch in one step.</small>', 'Answer and resume');
    case 'limit':
      return modal(action, 'Global worker limit', field('globalLimit', 'Parallel workers across swarms (0 disables)', s.globalLimit ?? 0, 'type="number" min="0" step="1" required'), 'Save limit');
    case 'repair':
      return modal(action, 'Repair unavailable model pins?', '<p>Clear unavailable planner and worker model pins together. Available selections are retained.</p>', 'Repair pins');
    case 'archive':
    case 'restore':
      return modal(action, action === 'archive' ? 'Archive this swarm?' : 'Restore this swarm?', '<p>' + (action === 'archive' ? 'Hide this swarm from the default list.' : 'Return this swarm to the default list.') + '</p>', action === 'archive' ? 'Archive' : 'Restore');
    case 'steer':
      return modal(
        action,
        'Direct the planner',
        area('instruction', 'New instruction') + waiverFields +
          '<small>Replaces any pending plan. Active workers continue. Paused swarms stay paused until you resume.</small>',
        'Send direction',
      );
    case 'start':
      return modal(
        action,
        'Start dispatch?',
        '<p>The planner may run up to ' +
          Math.max(0, cfg.maxWorkers - s.runs.filter((r) => r.kind === 'worker').length) +
          ' more worker assignments, with ' +
          cfg.slots +
          ' in parallel. Turns use your Codex account.</p><p>' +
          esc(s.workspace) +
          ' · ' +
          esc(s.access) +
          '</p>',
        'Start dispatch',
      );
    case 'pause':
      return modal(
        action,
        'Pause dispatch?',
        '<p>Discard the pending plan and let active workers finish.</p>',
        'Pause dispatch',
      );
    case 'stop':
      return modal(
        action,
        'Stop this swarm?',
        '<p>Interrupt the planner and all its workers. Partial file edits stay in place.</p>',
        'Stop swarm',
      );
    case 'activity':
    case 'reports':
      tab = action;
      render(data);
      return;
  }
}
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b || busy) return;
  if (b.dataset.id && !dialog.open) void refresh(b.dataset.id);
  if (main.inert && main.contains(b)) return;
  if (b.dataset.act) act(b.dataset.act);
  if (b.dataset.run) {
    const r = data.current?.runs.find((v) => v.key === b.dataset.run);
    if (r) runDetails(r);
  }
});
el<HTMLInputElement>('search').oninput = (e) => { search = (e.target as HTMLInputElement).value.toLocaleLowerCase(); render(data); };
el<HTMLInputElement>('active-only').onchange = (e) => { activeOnly = (e.target as HTMLInputElement).checked; render(data); };
el<HTMLInputElement>('show-archived').onchange = (e) => { showArchived = (e.target as HTMLInputElement).checked; render(data); };
switcher.onchange = () => {
  if (busy || dialog.open) switcher.value = pending?.selection || data.current?.id || '';
  else void refresh(switcher.value);
};
form.onsubmit = async (e) => {
  e.preventDefault();
  if (busy || submit.hidden) return;
  if (!['new', 'all'].includes(mode) && (main.inert || target !== data.current?.id))
    return error('The selected swarm changed. Close this dialog and try again.');
  busy = true;
  submit.disabled = true;
  clearRefresh();
  const values: Record<string, unknown> = Object.fromEntries(new FormData(form));
  for (const k of ['slots', 'timeoutMinutes', 'maxWorkers', 'maxPlans', 'priority', 'tokenBudget', 'globalLimit'])
    if (k in values) values[k] = Number(values[k]);
  try {
    let id = target;
    if (mode === 'new') {
      values.requiredFiles = String(values.requiredFiles || '').split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
      const files = String(values.verbatimInputs || '').split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
      if (files.length) values.verbatimInputs = files;
      else delete values.verbatimInputs;
      id = (await call('create', values)).id as string;
    }
    else if (mode === 'all') await call('stop_all');
    else {
      const payload: Record<string, unknown> = { id, action: mode };
      if (mode === 'steer' || mode === 'answer') { payload.action = mode === 'answer' ? 'start' : 'steer'; payload.instruction = values.instruction; const waived = new FormData(form).getAll('waive'); if (waived.length) payload.waive = waived; }
      if (mode === 'limit') payload.globalLimit = values.globalLimit;
      if (mode === 'settings') {
        payload.action = 'configure';
        // Compare to the form as opened. A polling refresh may already show
        // a different value written by a second session.
        const changes: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
        for (const name of ['slots', 'timeoutMinutes', 'maxWorkers', 'maxPlans', 'plannerModel', 'plannerEffort', 'priority', 'tokenBudget', 'adaptivePlanner', 'steerMode']) {
          let value = values[name];
          if (name === 'plannerModel' || name === 'plannerEffort') value = String(value || '').trim() || null;
          if (name === 'adaptivePlanner') value = value === 'true';
          const before = settingsBefore[name] ?? ({ plannerModel: null, plannerEffort: null, priority: 5, tokenBudget: 0, adaptivePlanner: true, steerMode: 'adaptive' } as Record<string, unknown>)[name];
          if (value !== before) { changes[name] = value; expected[name] = before; }
        }
        if (!Object.keys(changes).length) { dialog.close(); return; }
        payload.settings = changes;
        payload.expectedSettings = expected;
      }
      if (mode === 'manager' && catalog) {
        const changes: Record<string, Record<string, unknown>> = {}, expected: Record<string, Record<string, unknown>> = {};
        for (const { tier } of catalog.defaults) {
          const before = catalog.routing[tier];
          for (const key of ['model', 'effort'] as const) {
            const value = values[(key === 'model' ? 'model-' : 'eff-') + tier] || null;
            const old = before?.[key] ?? null;
            if (value !== old) { (changes[tier] ??= {})[key] = value; (expected[tier] ??= {})[key] = old; }
          }
        }
        if (!Object.keys(changes).length) { dialog.close(); return; }
        payload.action = 'configure';
        payload.mergeRouting = true;
        payload.settings = { routing: changes };
        payload.expectedSettings = { routing: expected };
      }
      if (mode === 'interrupt') payload.worker = worker;
      await call('command', payload);

    }
    dialog.close();
    void refresh(id);
  } catch (e) {
    error(e);
  } finally {
    submit.disabled = false;
    busy = false;
  }
};
function theme() {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const p = ctx?.safeAreaInsets;
  if (p)
    document.body.style.padding = [p.top, p.right, p.bottom, p.left].map((x) => (x || 0) + 'px').join(' ');
}
app.onhostcontextchanged = theme;
app.ontoolresult = (result) => {
  const next = result.structuredContent as Snapshot | undefined;
  if (
    next?.swarms &&
    !('unchanged' in next) &&
    (!next.current || Array.isArray(next.current.runs)) &&
    !busy &&
    !pending?.selection &&
    !dialog.open
  ) {
    clearRefresh();
    render(next);
  }
};
let timer: number | undefined;
let idleTicks = 0;
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) void refresh(); });
app.onteardown = async () => {
  clearInterval(timer);
  return {};
};
async function connectLocal() {
  const ticket = location.hash.slice(1);
  if (ticket) {
    history.replaceState(null, '', '/');
    const res = await fetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    });
    if (res.ok) localStorage.setItem('myswarm.session', await res.text());
  }
  if (!localStorage.getItem('myswarm.session')) {
    main.textContent = 'Open the MySwarm shortcut on your Desktop or Start menu to connect this browser.';
    throw Error('This browser has not connected to your local MySwarm yet.');
  }
}
(standalone ? connectLocal() : app.connect())
  .then(async () => {
    if (!standalone) theme();
    const host = standalone ? undefined : app.getHostVersion();
    if (
      host &&
      /desktop/i.test(host.name) &&
      /^26\./.test(host.version) &&
      host.version.localeCompare('26.928.20710', undefined, { numeric: true }) < 0
    ) {
      main.textContent = 'Update the desktop app to use MySwarm.';
      return;
    }
    const saved = standalone && localStorage.getItem('myswarm.selected');
    await refresh(saved || undefined);
    if (saved && !data.current) await refresh();
    timer = window.setInterval(() => {
      if (!busy && !document.hidden && (data.swarms.some(v => v.active || v.status === 'running') || ++idleTicks >= 3)) { idleTicks = 0; void refresh(); }
    }, 2500);
  })
  .catch(error);

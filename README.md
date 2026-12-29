![MySwarm — Parallel Codex workers in one chat](docs/myswarm-banner.svg)

<div align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-236f65" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/Codex-desktop-262e39" alt="Codex desktop">
  <img src="https://img.shields.io/badge/runtime-local-262e39" alt="Local runtime">
</div>

Give Codex a release brief. One worker checks the copy while another verifies
the figures. The planner combines their reports into a single checklist, and
you can change direction from the same chat.

MySwarm adapts the workflow in [BreakMyDay](https://github.com/luizwidmer/BreakMyDay)
for everyday projects, from document reviews to software changes.

> [!NOTE]
> MySwarm runs locally in **Codex desktop**. Model calls use your signed-in
> Codex account. Opening the dashboard or saving a brief starts no work.

## Follow the work from one dashboard

Open **MySwarm** from the desktop plugin list or ask a local chat to
**“Open MySwarm.”** Select a swarm to see the latest instruction, what the
planner is waiting for, and who owns each task.

![MySwarm dashboard showing a copy editor and a figures reviewer working in parallel on a release checklist](docs/dashboard.png)

*Release checklist shown with a sample workspace, simulated workers and example usage.*

| View | What you can inspect |
| --- | --- |
| **Swarms** | Search saved projects, filter for active work or restore an archived swarm. |
| **Central chat** | Read the original brief and send a correction to the planner. |
| **Planner** | See the current decision, answer a question or review the final result. |
| **Model manager** | Preview the model and reasoning effort for each workload. |
| **Workers** | Inspect an assignment, its files and whether it started before the latest correction. |
| **Activity & Runs** | Trace decisions, read worker reports and check token usage. |

The dashboard remembers your selection. You can close it, return in another
chat and pick up the same swarm. The local supervisor keeps active work running.

## How a swarm runs

![MySwarm workflow from the main chat through planning, model selection, parallel workers, report review and the live dashboard](docs/swarm-loop.svg)

1. **You set the brief.** Choose a workspace, describe the result and decide
   whether workers may edit files. List any files that must exist at handoff.
2. **The planner decides what to delegate.** It can answer a simple lookup
   from the brief, assign independent tasks together or wait for prerequisites.
   A single worker can own a change that needs to stay together.
3. **The model manager routes work that needs a model.** It uses the
   skills required, reasoning steps, available checks and prior outcomes.
4. **Workers run their assignments.** Each worker reports what it checked,
   which files it changed and anything it could not finish.
5. **The planner reviews the reports.** It can request missing evidence,
   assign a follow-up or ask you for a decision before combining the results.
6. **You decide when the work is done.** When the status reads **Ready for
   review**, open **Final result**. Check the outputs and choose **Accept**
   or send a revision.

For example, if the figures change during a release review, use **Direct
planner** to identify the corrected source. Workers already running keep their
original instructions. The planner sees the correction alongside their reports
and can ask for a targeted recheck.

## Install on Windows

Use **Git**, **PowerShell**, **Node.js 24.10 or newer**, and **Codex desktop**
with a signed-in Codex CLI that supports `plugin`, `app-server` and `exec`.
The repository includes the [built plugin](plugins/myswarm).

```powershell
git clone https://github.com/luizwidmer/MySwarm.git
cd MySwarm
codex plugin marketplace add .
codex plugin add myswarm@myswarm-local
```

Open a fresh local chat and ask Codex to **“Open MySwarm.”** If the plugin
is missing, run `codex plugin list --marketplace myswarm-local --json` and
check that `myswarm` is installed and enabled. Restart the desktop app if it
still shows an older tool list.

### Start your first swarm

Try this in the MySwarm checkout. The two workers have different questions
and can answer them independently.

> Use MySwarm to review this repository for a first-time contributor. Start
> two read-only workers in parallel. Have one compare the README installation
> steps with the plugin manifests. Have the other compare the documented test
> commands with package.json and the test scripts. Return one prioritized
> checklist with file references. Do not edit files or install anything.

To set it up yourself, choose **New swarm**, enter the objective and the
absolute path to the project folder, then select **Save brief**. Check the
worker limit and access level before choosing **Start swarm**.

## Controls that matter

| Control | Behavior |
| --- | --- |
| **Direct planner** | Replace a pending plan with new instructions. A paused swarm stays paused. |
| **Answer and resume** | Answer the planner's question and restart dispatch in one step. |
| **Pause dispatch** | Prevent new assignments and let active workers finish. |
| **Interrupt worker** | Stop one assignment so the planner can reassess it. |
| **Stop** | Pause this swarm and request interruption of its planner and workers. |
| **Pause all** | Pause every unfinished swarm and interrupt active turns. Check that active counts reach zero. |
| **Settings** | Change future limits, timing, priority and planner preferences. |
| **Global limit** | Cap simultaneous workers across swarms sharing the database. Set zero to remove the cap. |

**Read only** is the default. With **Workspace write**, the planner allocates
separate files or directories to concurrent writers. MySwarm rejects overlapping
assignments. The Codex sandbox covers the workspace, so workers rely on their
instructions for per-file boundaries. Stopping a worker leaves any edits in place.

### When another worker helps

Open **Runs** and choose a planner turn to see its decision, how many new
assignments it issued and any timing guidance it received. The count includes
queued work. A planner can complete a read-only request without a worker when
the brief already contains everything needed for a simple lookup.

| Decision | What the planner considers |
| --- | --- |
| Split the work | Start ready, independent deliverables together. Keep one cohesive result with one owner. Wait for dependencies. |
| Escalate | Raise the retry target after reasoning or verification fails. A missing resource needs a change in conditions. |
| Verify independently | If a caveat could change the answer and the decisive facts are absent, have one worker check the original source without the proposed answer. |
| Finish now | When the report supplies all decisive facts, check the conclusion directly and correct it if needed. |

In [fresh delegation trials](docs/timing.md), reviewing complete evidence
directly cut median paired time by 55%. When a decisive fact was missing,
a source check resolved four out of four cases that otherwise needed user input.
These defaults apply to the tested read-only situations. Explicit instructions
for parallel work, checks and approval still take precedence.

### Model routing

Open **Routing** and expand **Try a read-only assignment**. Choose the kind
of reasoning and how the result can be checked. Each row shows the model
and effort MySwarm would select for ordinary and visual work. Trying a
combination starts no work and saves no settings.

**Model capability and reasoning effort are separate decisions.** A specialist
may need only one step to check an answer. A general-purpose worker may need
high effort to reconcile several constraints. The planner rates each assignment
separately. The manager checks those ratings against the available models and
their supported reasoning levels.

| Reasoning | What the worker has to do | Initial effort |
| --- | --- | --- |
| Direct | Apply a known rule | Low |
| Sequential | Carry out several ordered steps | Medium |
| Coupled | Resolve constraints that affect one another | High |
| Exploratory | Weigh competing explanations | High |

An objective check can keep a direct task at low effort. Qualitative judgment
requires at least Standard capability and medium effort. Limited evidence
raises the target to high. Visual work favors models whose catalog description
mentions visual skills. Writes start at Standard. High impact or five or more
owned paths require at least Complex capability and high effort. Critical work
with coupled or exploratory reasoning targets extra high.

**Calibrated choices** apply to independent, objectively checkable assignments
in a read-only swarm. For the model versions tested, routine direct and
sequential work uses Sol at low effort. Complex work with coupled constraints
uses Astra at medium effort. The dashboard shows **calibrated** when a choice
applies. Open the run for the original choice and confirmation results.

On ten fresh confirmation tasks, the selected routes returned ten exact
answers, up from seven, using 8.6% more reported tokens. These numbers cover
short tasks with supplied facts. See the [measurements and decision rules](docs/calibration.md)
for the trade-offs. Other model versions, visual tasks, corrections to failed
work, high-impact decisions and edits keep their ordinary routing.

You can pin a model, an effort or both for each tier. Pins take precedence
over automatic choices. An unsupported pair requires a settings change.
Open a run to compare the assignment, reasoning target, selected model,
actual effort and reason. A running turn keeps its original settings.

**When the planner runs** depends on the work in progress.

- Initial dispatch uses medium effort. Write access raises the capability
  target for allocating ownership. Spare slots alone never trigger another
  turn. The planner can refill slots after a result or wait for the batch.
- A missing input, unavailable tool, access restriction or runtime interruption
  calls for changed conditions. Those blockers alone do not promote retries.
  A failed check or reasoning problem raises the retry target. The planner
  considers all unresolved blockers, including ones from earlier batches.
- A single direct, read-only report with a reported objective check can use
  low effort at handoff. Interdependent reports, new instructions that affect
  prior work and unresolved quality problems call for deeper review.

### Limits and token usage

A swarm starts with **3 parallel workers**, **12 total worker assignments**,
**24 planner turns** and **20 minutes per turn**. The planner has a separate
slot. Under a shared limit, higher-priority swarms get first use of released
capacity. Priority ranges from 0 to 9 and defaults to 5.

The dashboard separates planner and worker tokens, cached input, active turns
and finished turns with missing counters. Cached input is included in the
total. A **lower bound** means usage is incomplete. The soft token budget
warns you when reported usage reaches the threshold. Work continues until
it finishes, reaches a run limit or you stop it.

## Review and recovery

Open **Final result** to see the answer, the checks each worker reports and
any caveats. For example, a worker can deliver the requested copy and mention
that it could only inspect the page layout in source. If the brief requires a
browser test, that check must still pass or be explicitly waived.

For numeric tasks, a worker can show its arithmetic in **Reported checks**.
MySwarm recalculates equations such as `Subtotal = (5-2)*3.50+2*4 = 18.50`
and blocks the report if the numbers disagree. This check covers decimal
addition, subtraction and multiplication with parentheses. You still need
to verify the source values, omissions, rounding and final answer.

A failed or blocked assignment needs a successful retry, a replacement or
an explicit decision to drop that requirement. Required files must exist
before handoff and again when you accept. Check their contents yourself.
A new instruction reopens an accepted result.

If the supervisor disconnects, the dashboard keeps its warning separate from
the planner's question. Check for surviving processes and partial edits before
resuming. Opening the dashboard never replays an interrupted assignment.

<details>
<summary>Planner context, corrections and reports</summary>

- Include important constraints in the brief. Child turns run without personal
  memories. The planner can attach up to four named, top-level UTF-8 text files
  (`.txt`, `.md`, `.csv`, `.tsv`) totaling 8 KiB per assignment. Runs record which
  inputs were attached or skipped. For an existence check, the supervisor can
  inspect up to four eligible names without reading the files. Each result
  records **present**, **missing** or **unknown** at dispatch. Only **missing**
  confirms absence.
- **Direction timing** defaults to `adaptive`. It can wait up to 15 seconds for
  one read-only worker to return. Choose `batch` to wait for a read-only batch
  or `immediate` to request a planner turn right away. Urgent directions and
  write-enabled work bypass the delay.
- The planner gets short reports in full when space allows. If a report,
  reference or note was shortened, it can request up to four full reports in
  one turn. MySwarm tracks which ones it has already reviewed. A new worker
  result or instruction lets the planner revisit them. Ordinary summaries over
  8,000 characters keep the beginning and end with a truncation marker. Save
  longer evidence in an authorized file.

</details>

<details>
<summary>Copy a small file exactly into a worker report</summary>

Use **New swarm → Optional local transcripts** for a read-only task that
needs the full text of a file. Name each file in the objective and list it
again under **Approved text files**, one per line. For example, approve
`agenda.txt` and ask for an exact copy in one worker report and a short
meeting summary from the planner.

- The planner can assign one approved file per local worker. The copy uses
  no worker model call. **The full text is saved in swarm history and can be
  sent to the planner model.** Leave the list blank for ordinary work.
- Approve up to 12 top-level UTF-8 files with a `.txt`, `.md`, `.csv` or
  `.tsv` extension. Each must fit within 8 KiB and 8,000 characters. Missing,
  blank, filtered or oversized files block the copy. A new direction disables
  further local copies for that swarm.
- Open the worker's **full report** to read the original text. The planner
  may summarize it in the final answer. With MCP, supply `verbatimInputs`
  to `myswarm_create` and request the run key with `myswarm_report`.

</details>

## Runtime and development

MySwarm is a local stdio MCP plugin. Its supervisor launches Codex CLI turns
and saves briefs, paths, instructions and reports in
`%USERPROFILE%\.myswarm\state.sqlite` on Windows. Keep that database private.
Worker reports can contain excerpts from project files.

<details>
<summary>Optional Windows browser dashboard</summary>

From the repository folder, run `.\scripts\Open-MySwarm.ps1` to open the
dashboard in your browser. Run `.\scripts\Install-DashboardShortcuts.ps1` to add
Desktop and Start menu shortcuts. Keep the checkout in place.

The browser and desktop panel share the same swarms. The browser remembers
its own selection. The local helper listens on `127.0.0.1:47831` by default.
After a reboot or clearing browser data, use the shortcut again to reconnect.
Closing the tab leaves the helper running.

</details>

<details>
<summary>MCP tools and configuration</summary>

| Tool | Purpose |
| --- | --- |
| `myswarm_dashboard` | Open the global or thread dashboard. `myswarm_panel` is the legacy alias. |
| `myswarm_remember` | Save the dashboard selection from the panel. |
| `myswarm_create` | Save a brief and optional `requiredFiles` relative to the workspace. |
| `myswarm_command` | Start, steer, pause, stop, interrupt, configure, repair, limit, accept, archive or restore. |
| `myswarm_manager` | Inspect models, planner selection and routing rules. Supply `preview` to evaluate a worker assignment without dispatch. |
| `myswarm_status` | Poll with `compact: true` for a summary without run history. |
| `myswarm_report` | Read a handoff or select a run key for its stored report. |
| `myswarm_stop_all` | Pause unfinished swarms and interrupt active turns. |

Use `expectedSettings` to detect concurrent edits and `mergeRouting: true` to
patch individual fields. Without that flag, a supplied routing map replaces
the old one. Use `repair` to clear unavailable model and effort overrides.
See the [plugin skill](plugins/myswarm/skills/myswarm/SKILL.md) for usage
guidance and the [tool definitions](src/server.ts) for the full interface.

</details>

### Build and test

```powershell
npm ci
npm test
```

`npm test` type-checks the source, rebuilds the plugin and runs the unit suite.
The Windows integration tests use a simulated Codex CLI and temporary data.
They require Python, PyYAML, Playwright with Chromium and the .NET Framework
C# compiler.

```powershell
python test/integration.py plugins/myswarm --ui
python test/dashboard.py
python test/view-review.py
```

Use `MYSWARM_CODEX` to specify an absolute CLI executable path. For an isolated
profile, set `MYSWARM_DB` to a separate absolute database path and choose a
different `MYSWARM_PORT` for the browser. Run `python scripts/desktop.py` to
verify the installed dashboard in the desktop host. To compare an installed
copy with this checkout and inspect the live model catalog, run
`python scripts/verify.py <installed-plugin-directory>`.

To uninstall, pause all swarms, wait for active turns to finish and run
`codex plugin remove myswarm@myswarm-local`.

## Credits and licenses

MySwarm adapts the worker slot reservations and local plugin structure of
[BreakMyDay](https://github.com/luizwidmer/BreakMyDay). Both projects are
[MIT licensed](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.txt)
for libraries bundled with MySwarm.

Copyright © 2026 Luiz Widmer.

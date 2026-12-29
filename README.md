# MySwarm

MySwarm is a local Codex plugin for directing a team from one conversation. Central chat sets the goal and constraints. The planner decides what to assign and how to combine the results. The model manager selects a model and reasoning effort separately for every assignment. Workers perform finite tasks and return reports to the planner.

[Install MySwarm](#local-setup) · [Start a swarm](#start-a-swarm) · [MIT license](LICENSE)

## Review a result in 0.1.7

Include mandatory output paths in `requiredFiles` when creating a swarm. The planner can hand work back once required files exist and every failed or blocked assignment has a successful retry, a replacement or an explicit waiver. A replacement names the prior worker in `resolves`. Use `waive` with specific blocked worker keys and an authorized reason in the instruction on start or steer. Files cannot be waived. A worker may name successful earlier workers in `dependsOn`.

**Ready for review** corresponds to `status=complete`. Check the output contents, decisions, caveats, missing files and blockers. Record central acceptance with `accept` after review. It checks files again and sets `acceptedAt`. A new instruction reopens the work. Search and filter the dashboard, archive inactive swarms or restore them without deleting their history. The list uses a compact SQLite index. Refreshes reuse the selected history while its contents remain unchanged and slow down when idle. The native panel remembers the selection.

Check `supervisorWarning` separately from the planner's pending question. After a lost supervisor, check surviving processes and partial outputs. Use the answer and resume control or send a start command with the answer when safe. A status or report read never replays work.

## Reopen the dashboard

Open **MySwarm** in the ChatGPT desktop app’s plugins or ask a new local chat to “Open MySwarm.” The same dashboard entry opens globally and in a chat. Your selected swarm is saved in SQLite when you switch swarms. Reopening a panel never starts a worker. Older dashboard URLs continue to resolve.

If the app reports `unknown MCP server 'myswarm'`, use a fresh local chat after installation. If the global panel is also stale, fully quit and reopen the desktop app after saving your other work. A running chat may predate the installed tools. Verify the registered global resource and a disposable chat with `python scripts/desktop.py`. This does not send a model request.

### Optional browser view

On Windows, open **MySwarm** on your Desktop or in the Start menu. The shortcut starts the local dashboard if needed and opens your default browser. It reuses the running dashboard at `http://127.0.0.1:47831/`. Bookmark it in the same browser profile. After a reboot or clearing site data, open the shortcut again. Nothing starts automatically at sign-in. Closing the page leaves the local helper available and does not pause swarms.

The panel and browser share `%USERPROFILE%\.myswarm\state.sqlite`. The browser remembers your last selection. Each launch issues a short-lived, single-use link and removes the ticket from the address bar. Treat the browser profile, database and adjacent dashboard key as private. Access is local to this computer. A lost supervisor requires a manual review before resuming.

From this source folder, run `scripts\Install-DashboardShortcuts.ps1` to install the shortcuts and `scripts\Open-MySwarm.ps1` to launch directly. Keep this project folder in place. For a separate test profile, set both `MYSWARM_DB` and a distinct `MYSWARM_PORT`. Run `python test/dashboard.py` for the restart test with temporary data.

## Start a swarm

Open MySwarm from the Codex sidebar or use the plugin in a chat. For example, try this in a project folder.

> Use MySwarm to review this documentation set. Check the setup steps, find outdated examples and give me a prioritized edit list. Keep the files read-only and run at most three workers at once.

The **New swarm** form saves a brief. **Start swarm** starts dispatch. You can also have central chat create and start the swarm. Use an absolute path to an existing local workspace. Codex turns consume account usage.

![MySwarm showing two simulated workers in the test host](docs/dashboard.png)

The screenshot uses simulated assignments, models and tokens.

The planner may pass small UTF-8 inputs named in the goal to a worker. Only up to four top-level TXT, CSV, TSV or Markdown files totaling at most 8 KiB can be included per assignment. Keep sensitive files out of the brief. Filename and content filters are heuristic. The raw input map is omitted from run history, though worker reports can contain excerpts.

## Command hierarchy

- **Central chat** owns scope and final acceptance. Send corrections with **Direct planner**. A new direction invalidates pending plans. Existing workers continue unless interrupted. When a single read-only worker is returning a batch result, the planner can combine instructions with the report for up to 15 seconds from the first change. Interrupt, pause and stop take effect immediately. An idle or paused swarm needs an explicit start.
- **Planner** considers the current instructions, available capacity and earlier reports. It can assign independent work, wait for workers, ask for input, or synthesize the final deliverable. When an assignment returns, the planner can change the next round. A planner turn can review new instructions even when every worker slot is full. When several independent assignments must all return before synthesis, the planner can request a single follow-up after the batch. A blocker or new instruction brings the planner back earlier.
- **Model manager** translates the planner's workload description into a supported model and effort. It controls execution settings. Only the planner assigns work.
- **Workers** get a single assignment, the common brief and any handoff context the planner includes. Each reports completion or a blocker with relevant artifact paths. Open a worker or **Runs** for the assignment, model, selected effort, routing reason and report.

## Model manager

Adaptive planning uses the standard profile for read-only dispatch with one or two slots. Writes, larger teams, revisions, blockers and synthesis use the complex profile. The catalog determines actual model and effort. Worker overrides are independent. Set `plannerModel` or `plannerEffort` to pin either. Set `adaptivePlanner` to false for the account default when unpinned. A worker route records the runner-up when available, deciding rule and routing version. Check both visual and ordinary previews before editing a tier.

Each planner turn can request up to four stored worker reports by key with `retrieve`. This consumes another planner turn. Summaries above 8,000 characters retain both ends, a truncation marker and valid artifact references. Store long evidence in an authorized file when exact preservation matters. The dispatch record distinguishes requested and attached input names and explains skipped files. Check the order count to see which workers received a correction.

Open **Routing** to change any tier. The available models and reasoning levels come from the local Codex app server. MySwarm refreshes the catalog on start or resume. It checks the complete batch before dispatch. A bad model or effort override blocks that batch. You can override either field independently. Set both to automatic to restore the default.

| Workload | Typical assignment | Target effort |
| --- | --- | --- |
| Routine | Extract facts, check formatting | Low |
| Standard | Draft material, implement an isolated change | Medium |
| Complex | Reconcile multiple sources, design across modules | High |
| Critical | Resolve a difficult cross-system decision | Extra high |

Automatic selection prioritizes a supported reasoning level closest to the tier target, then favors current models over legacy ones, matches visual assignments and scores catalog descriptions and the account default. It favors efficient models for simpler work, general models for everyday tasks and stronger models for difficult tasks. Visual work favors models described as vision-capable. If the preferred level is unavailable, automatic routing selects the closest supported effort. The selection is a heuristic. It does not measure prices or benchmark model quality.

Writable assignments have at least standard priority. Five or more owned paths or a high-impact task raise the minimum to complex. Retrying a failed or blocked assignment raises the previous tier one level, up to critical. A planner can name the earlier worker with `retryOf`. A reference to a completed worker becomes a fresh assignment. References to missing or still-active workers are rejected. Without that reference, the manager checks the latest finished assignment with the same task text, role and owned paths. A success clears the escalation. Running workers keep their original selection.

A single owner should build and verify a cohesive deliverable. The planner can still fan out independent work and honor requested parallel reviews. It waits for all required results when possible. A blocker or a new instruction can bring it back early. Child CLI sessions disable personal memories to limit repeated context. Include relevant preferences and constraints in the brief. This setting applies only to the short-lived child processes.

## Control and limits

| Control | Effect |
| --- | --- |
| Pause dispatch | Discard a pending plan and let active workers finish. |
| Stop | Pause one swarm and request interruption of its active turns. |
| Pause all | Pause all unfinished MySwarm work and interrupt active turns. Verify the active counts reach zero. |
| Interrupt worker | Stop one assignment and let the active planner reassess. |
| Settings | Change parallel capacity, total worker and planner limits, timeout or planner model for future turns. |

Defaults are three parallel workers, twelve total assignments, twenty-four planner turns and twenty minutes per turn. These defaults apply to each swarm. Optionally set a shared worker ceiling with `limit` and `globalLimit` (zero disables it). A waiting swarm can use released capacity in priority order from 9 to 0, with 5 as the default. Lowering capacity allows existing work to finish. The planner uses a separate slot. Completed, failed, interrupted and superseded turns count toward totals. When the planner reaches its turn limit, accepted workers can finish before the swarm asks for attention. Increase a limit before resuming if it has been reached. Reported tokens add input and output from completed CLI events. Cached input is already included. Run details retain the input and output breakdown, cache hits when reported, and completed command count. Interrupted turns may have no counters. Check `usageSummary` and `tokensLowerBound` for missing and active turns. The optional `tokenBudget` warns when reported usage reaches the threshold. It does not stop work.

The default `steerMode` is `adaptive`. Choose `batch` to wait for a pending read-only batch or `immediate` to request a planner turn right away. Urgent corrections and write-enabled work bypass the delay. Use pause, stop or interrupt for direct process control.

Read-only is the default. Enabling workspace writes permits the planner to allocate specific relative files or directories. MySwarm rejects overlapping write claims before launching a batch and prevents simultaneous write-enabled swarms in overlapping workspaces. The Codex sandbox operates at workspace scope. Per-file ownership relies on worker instructions. Stopping a task cannot undo partial edits. Review changed files and results before accepting them.

## Local setup

The packaged plugin is in `plugins/myswarm`. Runtime requirements are Node.js 24.10 or newer and a signed-in Codex CLI with `app-server` and `exec`. The tested environment uses Node.js 26 on Windows. The repository includes a built plugin. To install it from a new checkout, run the following commands.

```powershell
git clone https://github.com/luizwidmer/MySwarm.git
cd MySwarm
codex plugin marketplace add .
codex plugin add myswarm@myswarm-local
codex plugin list --marketplace myswarm-local --json
```

Open a fresh chat if the current chat has already loaded its plugin list. To remove it, pause all MySwarm work first, then use `codex plugin remove myswarm@myswarm-local`. The plugin has its own state in `~/.myswarm/state.sqlite`. This includes briefs, paths, instructions, model selections and reports. Codex processes prompts through the signed-in account. Keep sensitive material out of the brief unless appropriate for that account.

The local supervisor runs independently of an individual chat. It exits after work finishes or pauses and active turns have stopped. A lost supervisor requires review before resuming. MySwarm does not reconnect to or automatically restart orphaned workers. Set `MYSWARM_CODEX` to an absolute CLI executable path to override discovery, or `MYSWARM_DB` to a separate absolute database path for testing.

## Tools

| Tool | Use |
| --- | --- |
| `myswarm_dashboard` | Open the native global or thread view. The older panel alias still works. |
| `myswarm_remember` | Save a selection from the panel only. |
| `myswarm_create` | Save a goal, workspace and optional limits. |
| `myswarm_command` | Start, steer, pause, stop, interrupt, configure, repair, accept, archive, restore or set a shared limit by swarm ID. |
| `myswarm_manager` | Read live model options, reasoning levels, automatic profiles and overrides. |
| `myswarm_status` | Read status and live assignments. Use `compact: true` to poll without downloading history. |
| `myswarm_report` | Get the handoff or a complete individual report by run key. |
| `myswarm_stop_all` | Pause all unfinished MySwarm work. |

The dashboard patches edited fields and checks their previous values. In chat, supply the original values of edited fields in `expectedSettings` to detect conflicts. Use `repair` to clear retired pins together after refreshing the catalog. For the same behavior in chat, send `mergeRouting: true` with a configure command and include only edited fields of each affected tier in `settings.routing`. Without the flag, a configure command replaces the routing map. An empty map resets all tiers. The planner model is separate. Each tier accepts optional `model` and `effort` values.

## Development and verification

```powershell
npm ci
npm test
python test/integration.py plugins/myswarm --ui
```

The Windows integration test needs Python with PyYAML and Playwright, a local Chromium browser and the .NET Framework C# compiler. It creates a temporary CLI fixture and database. It exercises MCP discovery, structured plans, actual process interruption, reconnect, routing arguments and the dashboard without model turns. Use `python scripts/verify.py <installed-plugin-directory>` to compare packaged files and check the live local model catalog. Add `--host` in a disposable Codex profile to test native registration.

## License

MySwarm is released under the [MIT License](LICENSE). Copyright © 2026 Luiz Widmer.

MySwarm adapts the worker slot reservations and local plugin structure of BreakMyDay under its MIT license. The plugin uses an independent database, supervisor, task model and marketplace.

See [third-party notices](THIRD_PARTY_NOTICES.txt) for the licenses of libraries included in the built plugin.

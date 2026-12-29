# When should MySwarm delegate?

The clearest signal was whether the planner could check the answer from the
evidence it already had. A fresh source check resolved four otherwise
unfinished cases. When the evidence was complete, an extra worker roughly
doubled the time and token use.

Version 0.1.11 gives the planner three conditional instructions. It can
answer a single low-risk lookup from the brief, recheck a complete report
itself, or request one independent source check when a caveat leaves a
decisive fact unresolved. The checker receives the question and original
source without the proposed answer. The planner still interprets the brief.
Explicit instructions, required files and unresolved blockers take priority.

## Results on reserved tasks

Each row compares two ways to handle the **same decision**. Each task had a
single attempt per alternative. Time is the median of paired elapsed-time
ratios minus one. Tokens are the change in total reported tokens within a row.

| Decision | Reference → alternative | Exact handoffs | Time | Tokens | Change |
| --- | --- | ---: | ---: | ---: | --- |
| Simple lookup | Worker and planner → planner alone | 4/4 → 4/4 | −51.6% | −50.2% | Allow direct completion |
| Complete evidence | Extra checker → planner review | 4/4 → 4/4 | −55.2% | −50.3% | Recheck facts directly |
| Decisive evidence missing | Planner review → independent source check | 0/4 → 4/4 | +53.2% | +115.8% | Request a targeted check |
| Two short files, same rule | Two workers → one worker | 3/4 → 4/4 | +0.5% | −33.5% | Inconclusive |

All four unfinished reviews **asked for the missing information**. Those
were reasonable questions. A worker could resolve each one from the
accessible source. The extra time above is relative to returning a question
and excludes any time a user would spend answering it.

For the three confirmed rows together, the alternatives produced 12 exact
handoffs using 16 calls and 238,902 reported tokens. The reference strategies
produced eight exact handoffs and four questions using 20 calls and 301,146
tokens. These are controlled comparisons with fixed actions. They do not
measure the overall improvement between plugin versions.

One split result (BH2) returned the reversed words as strings where the key
expected arrays. The prompt said to reverse the list and did not explicitly
require JSON arrays. The words and order were correct. We kept the original
strict score and did not infer an accuracy advantage. The selection criterion
for using one worker was lower token use with perfect answers on both sides.
That criterion did not repeat on confirmation.

## Selection on 30 fresh tasks

| Decision | Reference → alternative | Exact results | Time | Tokens | Qualified for confirmation |
| --- | --- | ---: | ---: | ---: | --- |
| Simple lookup | Delegate → answer directly | 5/5 → 5/5 | −49.0% | −50.2% | Yes |
| Two small inputs | Parallel workers → one owner | 5/5 → 5/5 | +5.3% | −33.5% | Yes |
| Different transformations | One owner → parallel workers | 5/5 → 5/5 | +0.9% | +50.3% | No |
| First retry after a failed check | Sol/medium → Astra/high | 5/5 → 5/5 | −13.9% | −13.6% | No |
| Decisive evidence missing | Planner review → independent check | 0/5 → 5/5 | +69.8% | +116.5% | Yes |
| Complete evidence | Extra checker → planner review | 5/5 → 5/5 | −55.5% | −50.3% | Yes |

**Splitting.** One comparison applied a shared rule to two small files.
Another paired a stock reconciliation with a sequence of rack moves. Both
workers could start together. The comparison included the final synthesis.
The data support no general file-count or size threshold. MySwarm retains
one owner for cohesive work and parallel dispatch for ready, distinct
deliverables. Dependencies and write ownership still constrain dispatch.

**Escalation.** Each recovery trial started from a simulated reasoning or
verification failure on a constrained selection problem. Both retries got
the same fresh input, checked against exhaustive enumeration. The 0.1.10
manager's normal promotion to Astra/high was compared with holding Sol/medium.
Scoring stopped at the next worker report. The synthetic failure gives no
estimate of how often a real worker fails or how hard its failures are to
repair. The existing escalation rule remains. Input, access, runtime and tool
blockers need changed conditions.

**Verification.** We supplied a simulated first report to both alternatives.
Across the nine incomplete reports five proposed answers were wrong. Across
the nine reports with all eligible rows two were wrong. One incorrect
complete report was reserved for confirmation. The planner corrected it
from the supplied facts. Source checkers ran in separate sessions. Workers
received only their assignment and approved source attachments. The planner
received reports and had no file access.

## Method and limitations

- We froze 30 selection tasks, 24 reserved tasks, their keys, the protocol
  and the 0.1.10 execution code before model calls. Only four comparisons
  qualified, so eight reserved tasks were never run. The 46 paired cases
  used 161 live Codex calls and 2,455,493 reported tokens. There were zero
  tool commands and no missing usage counters.
- Each alternative ran through the plugin's launcher, model routing, worker
  or planner prompt, output schema and result checks. The harness fixed the
  action to compare, including a final instruction to finish with the
  available evidence or ask. Initial assignment planning and prior reports
  were outside the timed interval. Timing includes CLI startup, simultaneous
  service load and final planner synthesis, except on the retry comparison.
  Up to four calls ran at once. Parallel wall time includes the wait for
  both workers. One noisy call can affect these small groups.
- The tested models were GPT-6.2-Sol at low or medium effort and
  GPT-6.3-Astra at high effort. The automatic manager selected effort for
  synthesis from the reports. The unpromoted retry was the controlled
  override. Reported tokens include cached input and do not measure price.
- A pass required successful completion and exact JSON values, types and
  list order. An ask, malformed answer or blocked result counted as
  unfinished. The key was withheld from the models. No attempts were repeated.
- Qualification required zero losses and at least two new passes on selection
  and one on confirmation. With perfect answers on both sides, an alternative
  could also qualify by cutting median paired time by at least 20% with at
  most 50% more tokens, or cutting tokens by at least 25% with at most 10%
  more time. The same criterion had to pass both stages.
- The new timing guidance is limited to the tested read-only planner and
  worker settings. File edits, explicit routine pins, revised orders, failed
  work and multi-worker reviews stay outside it. Guidance appears in the run
  alongside the accepted planner action and the number of new assignments,
  including queued work. Guidance is conditional and is separate from the
  decision the planner actually made.

## Could the planner choose on its own?

On seven additional briefs we let both versions choose their next action.
Only planner turns ran in this comparison. The 0.1.10 planner met five of
seven prewritten expectations. The 0.1.11 planner met six. The changed
case was a lookup answered directly by 0.1.11 and delegated by 0.1.10.
Both chose a single owner for two labels, honored explicit parallel work,
requested a targeted source check, corrected a supported answer and raised
the retry target after failed verification.

The missed expectation for both was to ask immediately after a worker
claimed a file was missing. The supervisor had no status for it, so both
planners requested a check. On a separate eighth brief with confirmed
missing status both asked for the source and issued zero assignments.
The original miss remains in the counts.

Two further live checks used the packaged 0.1.11 server and isolated
databases. A badge lookup finished in one planner turn. A fabric inventory
lookup finished in two planner turns and one worker turn. Both returned
the expected answer. These checks were excluded from the paired estimates.

## Audit

The [paired observations](timing.json) contain exact outcomes, wall time,
reported tokens and call counts. Recompute the decisions offline from the
repository root with `node scripts/score-timing.mjs`. This reproduces the
decision rules from recorded scores. It makes no model calls. The private
briefs and answers are excluded from the public data.

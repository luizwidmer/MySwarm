# MySwarm model calibration

The three confirmed changes improved exact answers from **7/10 to 10/10**
on the reserved worker tasks. Reported tokens increased from **137,737 to
149,547** (+8.6%). The comparison took 92 model calls across 28 different tasks,
with 1,343,719 total reported tokens and no missing counters. These are observations
from one run per task and setting. The smallest group has three confirmation tasks.

The measured models were GPT-6-Luna, GPT-6.2-Sol and GPT-6.3-Astra. MySwarm
matches the original model and effort before applying a change. The selected
pair must be available. Explicit pins always win. The manager leaves retries,
replacements, dependent work, metadata checks, visual tasks, high-impact
decisions and write-enabled swarms outside these rules.

## Design

These are first attempts on new, fictional tasks. The comparison used the 0.1.9 worker and planner prompts and the local Codex CLI. It tested each model and effort on the same input within a task. Each call used a fresh, ephemeral read-only session. Up to four settings ran concurrently. The order varied by task. There were no retries. No command executions were allowed.

The worker assignments used fixed ratings to isolate the effect of the selected model and effort. Direct and sequential work were Routine. Coupled work was Complex. All three groups had objective checks. For planner synthesis, two or three completed reports were provided and the planner had to produce a correct handoff without an extra assignment. No model received an answer key.

The score required an exact JSON object, including array order, types and spelling. A missing, blocked or invalid result counted as a miss. The same evaluation also checked the worker status and the planner handoff. Times include CLI startup and concurrent service load. Reported tokens include cached input. The sample does not establish a billing rate or general model ranking.

## Selection on 18 tasks

| Group | Model and effort | Exact | Median seconds | Reported tokens |
| --- | --- | ---: | ---: | ---: |
| Direct extraction | Luna / low (original) | 1/4 | 4.95 | 54,834 |
| Direct extraction | Luna / medium | 3/4 | 7.16 | 55,344 |
| Direct extraction | Sol / low | 4/4 | 5.59 | 61,931 |
| Direct extraction | Sol / medium | 4/4 | 6.61 | 62,117 |
| Sequential transformations | Luna / low | 1/6 | 5.70 | 82,684 |
| Sequential transformations | Luna / medium (original) | 4/6 | 9.62 | 83,921 |
| Sequential transformations | Sol / low | 6/6 | 8.55 | 93,853 |
| Sequential transformations | Sol / medium | 6/6 | 10.26 | 94,226 |
| Interacting constraints | Sol / medium | 4/4 | 11.47 | 63,278 |
| Interacting constraints | Sol / high | 4/4 | 14.95 | 63,819 |
| Interacting constraints | Astra / medium | 4/4 | 8.14 | 54,374 |
| Interacting constraints | Astra / high (original) | 4/4 | 11.00 | 54,786 |
| Planner synthesis | Sol / medium (original) | 3/4 | 5.82 | 62,087 |
| Planner synthesis | Sol / high | 3/4 | 6.25 | 62,162 |
| Planner synthesis | Astra / medium | 2/4 | 6.29 | 53,520 |
| Planner synthesis | Astra / high | 4/4 | 5.97 | 53,499 |

The selection rule required at least two new passes with no regressions. A speed-only change required perfect results, a median paired time reduction of at least 20% and at most 5% more reported tokens. Among qualifiers the rule favored more passes, then lower median paired time ratio, then fewer tokens.

## Confirmation on fresh tasks

Only the leading qualifier in each group faced its original route again. This used different tasks that were set aside before selection. A change required no losses and at least one additional pass, or perfect results with a median paired time reduction of at least 10% and at most 5% more tokens. Time change is the median of individual time ratios relative to the original route.

| Group | Original | Candidate | Exact, original → candidate | Time change | Token change | Decision |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Direct extraction | Luna / low | Sol / low | 1/3 → 3/3 | +19.9% | +12.9% | Adopt |
| Sequential transformations | Luna / medium | Sol / low | 3/4 → 4/4 | -2.4% | +12.0% | Adopt |
| Interacting constraints | Astra / high | Astra / medium | 3/3 → 3/3 | -10.1% | -0.5% | Adopt |

Direct extraction traded time and tokens for fewer dropped or altered items.
Sequential work also used more tokens despite lower reasoning effort. A larger
input count on Sol contributed to this difference. Astra at medium effort
cleared the 10% time threshold by only 0.1 percentage point. This timing
estimate is particularly sensitive to service load.

The planner alternatives did not qualify for confirmation. The three reserved planner cases were left unused. The original planner policy remains in effect.

The tested work included code and label extraction, ordered state changes, scheduling, constrained selection and combining reviewed records. These were small, in-context tasks. The observations do not cover software edits, visual work, external tools, open-ended writing or high-impact decisions. Any future comparison should use new briefs and reserve confirmation tasks before the first run.

## Separate end-to-end check

The packaged plugin received a new museum scanning brief and chose its own
ratings. Three workers ran together. The planner assigned Sol/low to a direct
filter and a sequential credit calculation. It rated the pass-ordering problem
Standard with coupled reasoning, so the ordinary Sol/high route applied. The
final answer preserved a repeated identifier, reported 405 credits and gave the
correct earliest valid order. This check used two planner turns and three
worker turns. It was excluded from both model selection and confirmation.

## Audit the decisions

The [paired observations](calibration.json) contain correctness, elapsed time and reported usage for each setting. Run the offline scorer from the repository root to reproduce the selection and confirmation steps without model calls.

```sh
node scripts/score-calibration.mjs
```

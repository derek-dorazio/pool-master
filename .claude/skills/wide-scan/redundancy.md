# Redundancy scan

Part of the `wide-scan` suite: run it through that skill, which gives Step 0, the finding
form and the report. This file is what the scan looks for and where to start.

## What it finds

Logic or computation written more than once, which belongs in one shared function or module
that every caller uses (`rules/architecture-rules.md` §4 *Service Topology*, "One code path
per piece of business logic"; `rules/domain-model-conventions-rules.md` §17 *One computation
per fact*):

1. **Parallel paths.** Two callers (admin and sync, manual and scheduled, two route lanes)
   that each carry their own copy of one behaviour instead of calling one function.
   A second way in is the same finding: a script, job or workflow that writes business data
   without its owner's service (`rules/architecture-principles.md` §4 *The target shape*).
2. **Silo'd computation.** The same derived value (a status, a total, a date, a ranking, a
   label rule) computed in two modules, or on the server and again in the web app.
   A value of a finished thing worked out when a saved one exists is the final facts scan's
   (`final-facts.md`).
3. **Reinvented helpers.** A function that does what an exported function in
   `packages/shared/domain` (see its `README.md`) or a module's service already does.
4. **Logic in the wrong layer.** A rule computed in a route, mapper, adapter or screen that
   belongs to the module that owns the concept, so other readers cannot reach it
   (`rules/architecture-rules.md` §5 *Project Structure and Layer Boundaries*).
5. **Copied structure.** Near-identical blocks (the same loop, query and branch shape) that
   differ only in a type or a field name, where one generic function would serve.

## Step 1 — searches

```bash
SRC="packages/core-api/src packages/shared/domain packages/shared/utils clients/poolmaster/src"
EXCL=(-g '!*.test.*' -g '!**/test/**' -g '!**/generated/**')

# Every exported function, by name; the same or a near name in two places is a lead
rg -n --no-heading "${EXCL[@]}" -o "export (async )?function \w+" $SRC | awk -F'function ' '{print $2}' | sort | uniq -c | sort -rn | awk '$1 > 1'
rg -n "${EXCL[@]}" "^(export )?(async )?function (compute|derive|calc|build|resolve|to|is|has|can)\w+" $SRC

# Private copies of shared helpers: a local function whose name matches a shared export
for fn in $(rg -o --no-filename "export function \w+" packages/shared/domain | awk '{print $3}' | sort -u); do
  rg -l "${EXCL[@]}" "^(async )?function $fn\b|const $fn = " packages/core-api/src clients/poolmaster/src
done

# Comments that admit a copy
rg -n "${EXCL[@]}" -i "keep in sync|same (rule|logic|as)|mirrors?|copied from|duplicate" $SRC

# Rules on statuses checked in many places
rg -n "${EXCL[@]}" "\[[^\]]*Status\.[A-Z_]+,[^\]]*\]\.includes" $SRC | sort
```

Then list the behaviours, not the code: for each service's public methods and each domain
module's exports, ask which other module does the same thing for its own caller. Read the
admin and sync paths of each write side by side; read the server's rule and the screen that
shows its result side by side.

## Traps

- **Same name, different job.** Two `toView` mappers for two entities are not redundant.
  Compare what the code decides, not what it is called.
- **One owner, then readers.** The fix names the one owning module and function (an existing
  one when it exists), and each copy that becomes a call to it; never a new third copy that
  both "should" use.
- **Shape duplication in tests is out of scope.** Test helpers are left out of this scan.

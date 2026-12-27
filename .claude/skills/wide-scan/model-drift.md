# Model drift scan

Part of the `wide-scan` suite: run it through that skill, which gives Step 0, the finding
form and the report. This file is what the scan looks for and where to start.

## What it finds

A fact that has a definitive home in the model, or should, but that code gets some other way:

1. **Inferred.** Worked out from order, position, counting, names, dates, the current state
   or another table, when the feed or the model states it
   (`rules/domain-model-conventions-rules.md` §17 *Real-world facts are fed or entered, never
   inferred*).
2. **Recomputed.** A historical fact already stored, rewritten (or refused) on a later write
   instead of set once and kept.
3. **Copied.** A column that repeats a fact another table is definitive for, outside a
   documented Season copy (the schema comment says `COPY (Model.field)` when the copy is
   meant).
4. **Bypassed.** Code that reads a fact from a copy, a mapping or a log when the definitive
   table holds it, or that writes a definitive table from a reader that is not its one writer.
5. **Re-derived on screen.** The web app working out what the API already decides
   (`rules/domain-model-conventions-rules.md` §17 *One computation per fact*).
   That includes the web app narrowing, joining or re-sorting an API answer, and picking a row
   by its position.

A value of a finished thing (a settled contest, a crowned cup, a closed year) that a reader
works out is the final facts scan's (`final-facts.md`); list it there.

## Step 1 — searches

```bash
SRC="packages/core-api/src packages/shared/domain packages/shared/utils clients/poolmaster/src"
BACKEND="packages/core-api/src packages/shared/domain packages/shared/utils"
EXCL=(-g '!*.test.*' -g '!**/test/**' -g '!**/generated/**')

# What each table is definitive for, and what is a copy, from the schema comments
rg -n "Definitive for:" packages/core-api/prisma/schema.prisma
rg -n "Source: COPY|Source: COMPUTED|PENDING REFACTOR" packages/core-api/prisma/schema.prisma

# Inferred: order, position, counting, dates, names
rg -n "${EXCL[@]}" "\.sort\(|\.at\(-1\)|length - 1\]|\[0\]\??\.|\.length (===|>=|<=|>) \d" $BACKEND
rg -n "${EXCL[@]}" "getTime\(\) (<|>|<=|>=)|isBefore|isAfter|between\(|Window" $BACKEND
rg -n "${EXCL[@]}" "\.(name|title|label)\b[^;]*(===|includes\(|startsWith\(|match\()" $SRC

# Recomputed: writes that overwrite what a sync or an earlier write already set
rg -n "${EXCL[@]}" "upsert\(|update\(\{|updateMany\(" packages/core-api/src/adapters packages/core-api/src/modules
rg -n "${EXCL[@]}" "\?\? existing|existing\?\.\w+ \?\?" $BACKEND

# Web app deciding what the API decides
rg -n "${EXCL[@]}" "Status\.[A-Z_]+ (===|!==)|\.(isOver|isStarted|isFinal|canEdit|isLocked)\b *=" clients/poolmaster/src

# Web app reworking an answer: filter, sort, find or position on query data
rg -n "${EXCL[@]}" "data\??\.\w*\.?(filter|sort|toSorted|find|reduce)\(|\.data\??\.\w+\[0\]" clients/poolmaster/src
```

Then, for each model whose comment says `Definitive for: <concept>`, find every writer of its
fields (each should be the field's documented source) and every reader that gets the same
concept from somewhere else. For each `COMPUTED` field, find any second place that computes
it. For each `COPY`, check the copy is only written where the comment says and never read
when the definitive row is at hand.

## Traps

- **A documented copy is not drift.** A Season copy (the Season row of a league structure)
  is the design; drift is a copy no comment declares, or a copy read where the definitive row
  is what the reader means.
- **The feed's own order can be a fact.** A series played in order, or a slot order the
  model's definition sets, is grouping, not inference; check the model before calling it one.
- **A fixed-at-a-moment fact is not recomputed by being written once late.** It is recomputed
  when a later write can change it after it is final.

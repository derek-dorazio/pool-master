# Feed fit scan

Part of the `wide-scan` suite: run it through that skill, which gives Step 0, the finding
form and the report. This file is what the scan looks for and where to start.

## What it finds

Code that makes a provider's feed say what PoolMaster needs instead of raising the mismatch
(`rules/domain-model-conventions-rules.md` §17 *Feed fit: right source or none, and a
mismatch is raised, not bridged*):

1. **Wrong source.** A fact read from an endpoint meant for another fact: a trade or a
   release from a box score or a roster diff, a team's conference from a game, a bracket from
   a schedule, a status from a date.
2. **Polling for a once-a-year event.** A recurring sync whose purpose is to notice something
   that happens once a season (a bracket announced, a schedule published, seeds set).
3. **Missing data solved as a puzzle.** A fact no feed states, worked out from dates, order,
   names, counts or another table (`rules/domain-model-conventions-rules.md` §17
   *Real-world facts are fed or entered, never inferred*).
4. **A bridge over a mismatch.** A translation layer of rules in an adapter or a sync that
   reshapes the feed's idea of a season, a round, a group or an id to look like the model:
   tables of the provider's quirks, special cases by league, fallbacks when a field is absent.

Each finding is a **Feed** question unless it shows the model itself is wrong. The fix names
the endpoint that states the fact if one exists, or lays out the options for the owner (an
entry by a root admin or a skill, another provider or endpoint, or a change to what is
offered); an admin entry is one option, not the assumed answer.

## Step 1 — searches

```bash
ADAPTERS="packages/core-api/src/modules/ingestion"
BACKEND="packages/core-api/src packages/shared/domain"
EXCL=(-g '!*.test.*' -g '!**/test/**' -g '!**/generated/**')

# Every endpoint each adapter calls, and the facts written from each
rg -n "${EXCL[@]}" "(get|fetch|list)\w*\(|/v\d+/\w+" $ADAPTERS/adapters
rg -n "${EXCL[@]}" "provider\w*(Game|Stat|Roster|Standing|Team)s?\b" $ADAPTERS

# A fact taken from a feed meant for another (team changes from box scores, groups from games)
rg -n "${EXCL[@]}" -i "trade|traded|transaction|waive|released|moved team|team changed" $BACKEND
rg -n "${EXCL[@]}" -i "conference|division|region" $ADAPTERS

# Dates, windows and counts standing in for a fact
rg -n "${EXCL[@]}" "Window|between\(|getTime\(\) (<|>|<=|>=)|\.length (===|>=|>) \d" $ADAPTERS packages/shared/domain/slot-matching.ts

# Recurring syncs and what each is for
rg -n "${EXCL[@]}" "SYNC_\w+|ProviderSyncKind\.\w+|intervalMinutes|pollMinutes|every \d+ (minutes|hours)" $BACKEND

# Provider quirks tables and fallbacks for absent fields
rg -n "${EXCL[@]}" "\?\? (null|undefined|0|''|\[\])|if \(!\w+\.\w+\) (return|continue)" $ADAPTERS/adapters
rg -n "${EXCL[@]}" "const [A-Z_]+(_BY_|_FOR_|_MAP|_TABLE)\w* *[:=]" $ADAPTERS
```

Then, for each fact the model holds that a feed fills (the schema comments' `Source: FEED`
fields), find the endpoint it is written from and ask: does that endpoint state this fact, by
name, for every league that uses it? For each recurring sync kind, ask what it exists to
catch and how often that changes in the real world.

## Traps

- **A feed field we parse is not an inference.** Reading a provider's own `playoff_seed` or
  `postseason` flag is the right source; only the guess built around a missing one is a
  finding.
- **Grouping by the feed's own order can be fine.** Games of a series in start order, or a
  slot code the adapter reads from a provider field, are the feed stating a fact; check what
  the endpoint actually sends before calling it a bridge.
- **The fix is a question, not a design.** Lay out the options; the owner decides between an
  entry, another source or a change to the offer.

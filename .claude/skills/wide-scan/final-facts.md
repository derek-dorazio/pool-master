# Final facts scan

Part of the `wide-scan` suite: run it through that skill, which gives Step 0, the finding
form, the tickets and the report. This file is what the scan looks for and where to start.

## What it finds

A value shown of a finished thing that its owner did not save when it made the thing final
(`rules/domain-model-conventions-rules.md` §17 *One computation per fact*, "A final value is
worked out once, saved by its owner, and read from there"):

1. **Saved in part.** The finalising write saves some of what the final screens, emails and
   later jobs show (the place and the points) and not the rest (the medals, the pick results),
   so a reader tallies the rest from detailed rows.
2. **Worked out again.** A reader of a finished thing calls the live computation, or sums
   picks, finishes, games or scores, when the saved rows hold the answer.
3. **Filled on the way past.** A reader that finds a saved value missing on a final thing and
   computes it instead of failing.
4. **Saved late.** A value written by a job after the write that made the thing final, so a
   reader between the two sees a final thing without it. This one is a **Timing** finding.
5. **Changed after final.** A later write that can alter a saved final value outside the
   owner's stated correction path.

A finding names the owner, the finalising write, the value, and each reader that works it out.
It is **Model** when the value has no saved home, **Logic/API** when the home exists and a
writer skips it or a reader goes around it.

## Step 1 — list the finishing moves, then walk outward

Start from the model's own statement of what finishes, never from a list written here. A thing
is final when its owner has stored that it is, and the model stores that in two ways
(`rules/domain-model-conventions-rules.md` §17 *One computation per fact*, "Final is the
owner's stored status"): a status with no move out, and a row written once whose presence
closes the thing (a year with no such row is open). Find both:

```bash
# 1. Every status with a transition table; a status whose row is empty has no move out
rg -n -A12 "satisfies StatusMoves<|^export const \w+ = \{$" packages/shared/domain -g '!*.test.*' | rg "\]: \[\],|satisfies StatusMoves"

# The one writer of each move
rg -n "moveStatus\(" packages/shared/db packages/core-api/src -g '!*.test.*'

# 2. Every model whose comment says its row closes, settles, crowns or finishes a thing
rg -n -i -B2 -A6 "Definitive for:.*(closed|final|settled|crowned|finished|complete|ended|over\b)" packages/core-api/prisma/schema.prisma
rg -n -i "written once|never rewritten|set once" packages/core-api/prisma/schema.prisma
```

Read every `Definitive for:` line too, not only the ones the search words catch: a model that
closes a thing in other words is still a start.

For each status that has no move out, and each written-once row that closes a thing:

1. **The finalising write.** Find the service or job that makes the move or writes the closing
   row, and list every row and column it writes in the same unit of work.
2. **What is shown of the finished thing.** List every route whose answer describes it (the
   DTO fields, from the mapper), every email that reports it, and every later job that reads it
   (a year close reading settled contests, a cup reading finishes). Read
   `clients/poolmaster/src` for the screens of the finished thing too: a value the screen works
   out from an answer is shown, and is not saved.
3. **Compare.** Each value from 2 is either a column from 1 read as saved, or a finding.
   Follow each mapper field back to its source: a field filled by a function call, a sum, a
   sort or a count over detailed rows is worked out. Search for the working-out inside the
   files that step 2 named for this one thing, never over the whole tree, where it matches
   every live board:

   ```bash
   rg -n "compute\w+|calculate\w+|rank\w+|tally\w+|standingsOf|leaderboardOf|summar\w+|\.reduce\(|\.sort\(" <the reader files of this finished thing>
   ```

   A saved row with a freshly computed value laid over it is the same finding.
4. **Corrections.** Find the owner's stated correction path (a re-settle, an override) and
   check it rewrites every saved value, so a correction cannot leave the headline and the
   detail disagreeing.

## Traps

- **An open thing is worked out on read, and that is right.** A live board and an open cup's
  standings are computed by the one shared function until the owner makes them final. The
  finding is a finished thing read the same way.
- **Calling the shared function again is still working it out.** One computation per fact does
  not make a recomputed final value saved.
- **Not every status with no move out finishes something shown.** A sent email and a revoked
  invitation have no totals to save. Walk each one, and list the ones with nothing to compare
  under checked and acceptable.
- **Final by a reader's sum, with nothing stored.** A thing treated as final by a date or a
  count a reader works out, with neither a status nor a written-once row, is itself a Model
  finding: the rule requires the owner to store that it is final. A written-once closing row
  is not this; it is a start for Step 1, and its readers are walked like any other.
- **The same finding for every sport is one finding.** The owner and its write are global; a
  fix is never one league's (`rules/workflow-rules.md` §1 *One global solution, never one
  sport's*).

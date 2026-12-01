---
name: set-bracket-seeds
description: Setting a postseason's bracket seeds the feed does not send — read the empty seats, find each seed in the league's published bracket, write them through the root admin API (or a migration for test data), and check the finding and the ready check clear. Use when a BRACKET_SEATS_EMPTY finding is open, an event's SEATS_FILLED ready check fails, or a league publishes its playoff bracket.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash]
---

# Setting a postseason's bracket seeds

A postseason's bracket is its Season's seats: each seat is a seed of a seed group (a conference,
or the whole league) on a slot, set by migration from the league's published format. The feed
fills a seat where it sends a seed. Where it sends none, the seat stays empty, a
`BRACKET_SEATS_EMPTY` finding stays open on the event, and the `SEATS_FILLED` ready check holds
its release inside the league's automatic release window. A seed is a real-world fact: it is read
from the league's published bracket, never worked out from standings or a formula
(`rules/domain-model-conventions-rules.md` §17 *Real-world facts are fed or entered, never
inferred*).

## Steps

1. **Read the empty seats.** `GET /api/v1/events/season-slots/:seasonSlotId/bracket-seats` for
   each of the Season's postseason slots. The seats belong to the Season, so they can be read and
   set before the postseason's event exists; a league whose feed sends no seeds needs them set
   before its first round can be placed. A seat with `participantId: null` needs a team; `teams` lists
   every team of the Season, a bye seat's team included.
   A slot with no seats answers an empty list: its sides are earlier winners.
2. **Find each seed in the league's published bracket.** Use the league's own announcement of
   the playoff field for that Season, not standings: the league applies its own tiebreaks and
   play-in results. A seed the league has not settled yet (a play-in still to play) stays
   empty. When someone pastes the published bracket (text, a table, or a screenshot's words),
   read it the same way: for each seat, the seed group's and seed's line in the paste, and the
   team it names. Match that team to one of the slot's `teams` by the team the paste means, not
   by a loose string match, and ask before writing when a line could be two teams or none. Show
   the seat-by-seat list (group, seed, team) before the write.
3. **Write the seats.** `PUT` the same path with `{ seats: [{ seatId, participantId }] }`,
   one entry per seat to set, each team one of the Season's `teams` (of the seat's conference, for a conference group). The write is all or none;
   a team in two seats, a team outside the seat's conference or a team that is not one of the
   Season's is refused with its code. Once the event playing the slot is released its seats are
   locked (409). In the web app the same write is the league's Seasons section (the slot's Seeds
   button), or an event's Slots tab: open the slot, then Set seeds.
4. **Load the bracket.** The bracket is built from the seats on the event's next field sync; with
   no event yet, the league's next events sync places the first round by the seats and makes the
   event. Run Sync now to load it at once.
5. **Check it cleared.** The event's `BRACKET_SEATS_EMPTY` finding resolves once no seat is empty,
   and its `SEATS_FILLED` ready check passes. Open the Bracket tab and compare each first-round
   pairing with the published bracket.

## Traps

- **Never type a seed onto a synced event's field row.** The field grid refuses it
  (`SPORT_EVENT_SEEDS_FROM_FEED`): a synced event's field seeds are the feed's. A missing seed is
  a seat, and setting the seat gives the team's field row that seed, which seed tiers, prices,
  the upset bonus and the `SEEDS_PRESENT` ready check read.
- **A seat the feed seeds later takes the feed's team.** If the feed seeds a team elsewhere, its
  old seat lets it go. Re-read the seats after a sync before setting them again.
- **Test data goes in through the API or a migration**, never by hand in the database
  (`rules/architecture-rules.md` §6 *Manual-testing seed data goes through the admin API*).

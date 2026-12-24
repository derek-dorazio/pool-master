---
name: set-bracket-seeds
description: Setting a postseason's bracket seeds, and confirming the games of a slot the feed names no place for (bowls, conference title games) — load seeds from a provider that sends them, or read the empty seats or the slot's feed games, find each in the league's published bracket or schedule, write them through the root admin API (or a migration for test data), and check the findings and the ready check clear. Use when a BRACKET_SEATS_EMPTY or GAMES_UNPLACED finding is open, an event's SEATS_FILLED ready check fails, or a league publishes its playoff bracket or its bowl and title-game schedule.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash]
---

# Setting a postseason's bracket seeds

A postseason's bracket is its Season's seats: each seat is a seed of a seed group (a conference,
or the whole league) on a slot, set by migration from the league's published format. Every seat
is set by a root admin; no sync fills one. Until it is set, the seat stays empty, a
`BRACKET_SEATS_EMPTY` finding stays open on the event, and the `SEATS_FILLED` ready check holds
its release inside the league's automatic release window. A seed is a real-world fact: it is read
from the league's published bracket, never worked out from standings or a formula
(`rules/domain-model-conventions-rules.md` §17 *Real-world facts are fed or entered, never
inferred*).

## Steps

1. **Read the empty seats.** `GET /api/v1/events/season-slots/:seasonSlotId/bracket-seats` for
   each of the Season's postseason slots. The seats belong to the Season, so they can be read and
   set before the postseason's event exists; a league whose feed sends no seeds needs them set
   before its first round can be placed. A seat with `participantId: null` needs a team; each seat's `choices` lists the
   teams the API says it can take now (its seed group's teams that hold no other seat, and its own
   team); `teams` lists every team of the Season, a bye seat's team included.
   A slot with no seats answers an empty list: its sides are earlier winners.
   `providerSeeds: SENT` means the league's provider sends seeds: `POST` the same path plus
   `/provider-seeds` (the dialog's **Load seeds from provider**) to fill every seat it seeds in one
   write, then check each against the published bracket (step 2) and correct any by step 3. A
   seed it could not place (a team not on the Season's list, or no matching seat) stays empty.
2. **Find each seed in the league's published bracket.** Use the league's own announcement of
   the playoff field for that Season, not standings: the league applies its own tiebreaks and
   play-in results. A seed the league has not settled yet (a play-in still to play) stays
   empty. When someone pastes the published bracket (text, a table, or a screenshot's words),
   read it the same way: for each seat, the seed group's and seed's line in the paste, and the
   team it names. Match that team to one of the slot's `teams` by the team the paste means, not
   by a loose string match, and ask before writing when a line could be two teams or none. Show
   the seat-by-seat list (group, seed, team) before the write.
3. **Write the seats.** `PUT` the same path with `{ seats: [{ seatId, participantId }] }`,
   one entry per seat to set, each team one of that seat's `choices` (on a seat whose group the
   Season sets, sent with a group that holds the team). The write is all or none;
   a team in two seats, a team outside the seat's conference or a team that is not one of the
   Season's is refused with its code. Once the event playing the slot is released its seats are
   locked (409). In the web app the same write is the league's Seasons section (the slot's Seeds
   button), or an event's Slots tab: open the slot, then Set seeds.
   For a past Season's seats (a test data load), add `teamsSetAt`, the time the bracket was
   announced. On a competition whose field comes from its seats, a feed game links to its match
   only if it kicks off after both sides were set, so a past Season's seats written without it
   link none of its games. A time in the future is refused (422 BRACKET_SEATS_SET_IN_FUTURE).
   Seats set before the seat time was stored have none, and their games link as they did
   before, without the kickoff check: once after the deploy that adds it, PUT a seats-fed
   competition's seats again (the College Football Playoff's) so each takes a time.
   A `GAME_MATCH_AMBIGUOUS` warning names two feed games that both fit one match (both kick off
   after its sides were set, usually the vendor listing a game twice). Neither is linked; check
   them against the league's schedule, and once the feed lists only the real one the next scores
   sync links it. Then resolve the warning.
   **Name the regions.** A seed group whose `namedPerSeason` is true (a March Madness region) takes
   its name each Season from the published bracket ("South", "Fort Worth 1"): `PUT
   /api/v1/events/season-slots/:seasonSlotId/bracket-seats` with `{ seedGroupNames: [{ seedGroupId, name }] }` (`null` clears one;
   send `seats` in the same body to set both in one save), or fill the names in the same Seeds dialog. Name the group by where its winner goes, never by the order
   the paste lists the regions: REGION_1's winner meets REGION_2's in the first national semifinal,
   as each group's description says. A name can be corrected after the event is released, and
   every match reads it at once.
   **March Madness.** Each region's sixteen round-of-64 seats are already laid out in bracket
   order (1 v 16, 8 v 9, ... 2 v 15): seat each region's teams in the group whose winner meets the
   right region in the Final Four, then name that group. The feed's region order is never read:
   which regions meet in the national semifinals is the seats' and their names', from the
   committee's bracket. A seed line a First Four game decides holds no team of its own: link it.
   **Play-in games.** A PLAY_IN slot's seats have no seed line (`seed: null`): each is a side of
   one of its games, read as `matchNumber` and `startingSideNumber`. Seat the two teams the
   published bracket names for each game, then send each game's winner on: `PUT
   /api/v1/events/season-slots/:seasonSlotId/play-in-links` on the play-in slot with `{ links:
   [{ matchNumber, outcome: 'WINNER', toSeatId, toMatchNumber: null, toSideNumber: null }] }`,
   `toSeatId` the main-round seat the published bracket sends the winner to (the empty 16 seat, or
   11 seat, of that region). A game whose loser also plays on sends it with `outcome: 'LOSER'` to a
   `toMatchNumber` and `toSideNumber` of another game of the same slot; a loser never goes to a
   seat. The list replaces the slot's links. A linked seat is refused a team (422
   BRACKET_SEAT_FED_BY_PLAY_IN), and it stops counting as empty once both its play-in teams are
   seated; a play-in team's seed is the seed of the seat it plays into. A link can be corrected
   until its game has a result (422 PLAY_IN_DECIDED after). Members pick a linked seat as the seat,
   so a correction that changes a seat's play-in teams voids their picks of it: get it right first.
   **A play-in with seed lines (the NBA's).** Its seats carry seeds (each conference's 7 v 8 and
   9 v 10) and its links come with the Season slot, copied from the league's own: the 7-8 winner
   to the 7 seat, its loser and the 9-10 winner to the third game, that game's winner to the 8
   seat. Seat seeds 7 to 10 of each conference before the play-in, as for any seeded seat; leave
   the main round's 7 and 8 seats empty, since the play-in fills them. Set links only to correct one.
   **The FIFA World Cup.** The round of 32's 32 seats are laid out in FIFA's published pairings,
   numbered in our bracket order so match 2n-1's and 2n's winners meet in the round of 16. Press
   **Load seeds from provider** once FIFA's group stage is over: it seats each group's winner
   and runner-up from the feed's group standings, reading the feed's group through its mapping
   row (a group value with no row seats nothing and raises `SEED_GROUP_UNMAPPED`: raise it with
   the owner, a migration adds the row). Which eight thirds qualify, and which seat each takes,
   is FIFA's: read it from FIFA's published round of 32, never work it out from the standings or
   FIFA's table of combinations. A third's seat shows `groupSetPerSeason: true` and takes its group
   with its team: `{ seatId, participantId, seedGroupId }` (422 BRACKET_SEAT_GROUP_REQUIRED for one
   without the other, BRACKET_SEAT_GROUP_SEED_TAKEN for a second third of one group,
   BRACKET_SEAT_GROUP_FIXED for a group on any other seat). In the Seeds dialog a third's seat has a
   group picker beside its team. Read FIFA's bracket by its match numbers through this table;
   FIFA's numbers are in no key:

   | Ours | FIFA | Pairing | Ours | FIFA | Pairing |
   |---|---|---|---|---|---|
   | 1 | 74 | 1E v a third | 9 | 76 | 1C v 2F |
   | 2 | 77 | 1I v a third | 10 | 78 | 2E v 2I |
   | 3 | 73 | 2A v 2B | 11 | 79 | 1A v a third |
   | 4 | 75 | 1F v 2C | 12 | 80 | 1L v a third |
   | 5 | 83 | 2K v 2L | 13 | 86 | 1J v 2H |
   | 6 | 84 | 1H v 2J | 14 | 88 | 2D v 2G |
   | 7 | 81 | 1D v a third | 15 | 85 | 1B v a third |
   | 8 | 82 | 1G v a third | 16 | 87 | 1K v a third |

4. **Load the bracket.** The bracket is built from the seats on the event's next field sync; with
   no event yet, the league's next events sync places the first round by the seats and makes the
   event. Run Sync now to load it at once.
5. **Check it cleared.** The event's `BRACKET_SEATS_EMPTY` finding resolves once no seat is empty,
   and its `SEATS_FILLED` ready check passes once every seat holds a team and every region has its
   name this Season. Open the Bracket tab and compare each first-round
   pairing with the published bracket.

## Confirming a slot's games

A feed that names no place for a game (a season's bowls, a weekend of conference title games)
sends it with no code, and the sync never places such a game by its date: a title game and an
Army-Navy game share a weekend, and a CFP game before its seats are set falls in the bowls' dates.
Each game is placed only on the slot a root admin confirms it on; until then it is unplaced, under
the Season's `GAMES_UNPLACED` finding. A CFP game, or a conference tournament's (the men's ACC,
Big 12, Big East, Big Ten and SEC), needs no confirming: its seats place it, so seat the tournament
from the conference's published bracket, and set its rounds' windows from its published schedule.
Every conference round's window must end before the First Four starts, so an NCAA Tournament game
never falls in one; the migration's tentative windows end the morning after Selection Sunday.
Confirm them before each tournament's first game (early March, the week before Selection Sunday): a round dated a day off holds the wrong
round's games, and its seats then refuse them.

**After the release that brought explicit placement deploys, confirm every bowls and title-games
slot of the current Season before its first game.** That deploy deleted the games the sync had
placed by date in every slot whose event was still a draft, so those slots hold nothing until
their games are confirmed. A slot whose event was already released kept its games.

1. **Read the slot's feed games.** `GET /api/v1/events/season-slots/:seasonSlotId/games` for each
   bowls or title-games slot. `confirmable: false` means its provider places it by code or seat,
   so it takes no games here. `games` lists every game of the Season's feed with no code, read from
   the provider now: its `gameId`, start, teams, the slot it is confirmed on, and `proposed` when
   the slot's window holds its start. A proposal is only a starting point. `findings` lists the
   open findings these games settle. The root admin Structure tab's Season slots offer the same
   read and write as Games on each such slot.
2. **Match each game to the published schedule.** Use the league's own list of that Season's bowls
   or title games. Match a game by its two teams and its date, never by being in the window: drop
   the Army-Navy game from the title games, and every CFP game from the bowls. Show the slot's list
   (date, teams, game id) before the write, and ask when a line could be two games or none.
3. **Write the slot's games.** `PUT` the same path with `{ gameIds: [...] }`: the slot keeps
   exactly these, and a game confirmed on another slot moves here. An id that is not one of the
   Season's feed games with no code is refused (422 `SEASON_SLOT_GAME_NOT_IN_FEED`), and so is a
   slot placed by code or seat (409). Once the event playing the slot is released its games are
   locked (409 `SPORT_EVENT_GAMES_LOCKED`).
4. **Sync.** The league's next events sync, or Sync now, places exactly the confirmed games, makes
   or keeps the slot's event and dates the slot; its field sync makes the event's Matches from them.
   Check the `GAMES_UNPLACED` finding now counts only games no slot should hold.
5. **Watch for a conflict.** The sync never moves a confirmed game. If a playoff slot later seats a
   confirmed game's teams, a `GAME_PLACEMENT_CONFLICT` WARNING names the game: take it off the slot
   it was confirmed on with another `PUT`. Once the event playing that slot is released its games
   are locked, and a `PUT` that would move the game off it answers 409 `SPORT_EVENT_GAMES_LOCKED`:
   the game stays where it was confirmed, the warning stays open, and the playoff slot's event plays
   without that game. Raise it with the owner rather than working around the lock.

## An event's games its bracket cannot place

A released event's own `GAMES_UNPLACED` WARNING (it names the event, not a Season) says its
provider lists games no match of its bracket holds. `GET /api/v1/events/:eventId/unplaced-games`
lists each, read from the provider now: its round, its two teams (feed id, and name where the team
is on the field) and a `reason`. The field sync resolves the finding once that list is empty.

- `ROUND_NOT_STATED`: its slot plays several rounds and the feed names none. Wait for the feed.
- `RESEED_PAIRED_DIFFERENTLY` or `FITS_NO_MATCH`: the provider lists a pairing the bracket cannot
  take. Check the league's published bracket. The finding clears when the provider's games agree
  with the bracket, or the bracket is corrected. A released event's seats are locked
  (`SPORT_EVENT_BRACKET_LOCKED`), so a wrong seat can only be corrected before release; after it,
  a wrong result of the round before is corrected through the result routes, and the next field
  sync places the round. Where the provider is wrong, wait for its correction; on a league whose
  provider is the loaded test data documents, the correction is a FIELD document that lists the
  games as they are, loaded through the API. On a vendor feed nothing else settles the round
  today: no route places a fed round by hand (an override of the match's sides is planned), so
  raise a disagreement that lasts with the owner rather than working around it.

## Traps

- **Never type a seed onto a seated event's field row.** The field grid refuses it
  (`SPORT_EVENT_SEEDS_FROM_SEATS`, or `FIELD_ROW_VALUE_FROM_FEED` where the feed states it). A seed is
  a seat, and the team's field row is read with its seat's seed, which seed tiers, prices,
  the upset bonus and the bracket read; `SEATS_FILLED` is a seated event's one seed check.
- **A load from the provider overwrites the seats it seeds.** A seat the provider seeds nowhere
  keeps its team, but one it seeds takes the provider's team. Load first, then correct.
- **Test data goes in through the API or a migration**, never by hand in the database
  (`rules/architecture-rules.md` §6 *Manual-testing seed data goes through the admin API*).
  A test data file names a match's group by its code (`seedGroup`) and a Season's region names
  in its event's `seedGroupNames`, which the loader writes through the same route. A field
  entry seeded into a group that is no conference (a March Madness region) names that group too
  (`seedGroup` on the entry), so the loader seats it in the right region.

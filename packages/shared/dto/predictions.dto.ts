/**
 * Game-pick DTOs (#716): a prediction contest entry's picks on one event's games, and the
 * requests that change and submit them.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { ContestTiebreakerDtoSchema } from './contest-tiebreaker.dto';
import { SportEventRoundSlotDtoSchema } from './bracket.dto';
import { ContestEntryStatus, ContestStatus, HomeAway, MatchSideOutcome, MatchStatus, PickEmMode, PickOutcome, PredictionVoidReason, ContestType, SportEventStatus, SurvivorWeekOutcome } from '@poolmaster/contract';
import { SURVIVOR_LIVES_MAX, SurvivorContestRulesSchema } from '../domain/contest-rules';

// --- Requests ---

export const GamePickWriteSchema = z.object({
  sportEventRoundMatchId: z.uuid().describe('The game picked: one of the event\'s games.'),
  sportEventParticipantId: z.uuid().nullable().optional().describe('The team picked to win: the field row of one of the two teams the game offers the entry. In a bracket a later game offers the teams the entry picked to win the games before it. There are no tie picks (#2016). Omitted or null when the pick names a play-in-fed seat instead (`fedSeasonSeatId`): a pick names exactly one.'),
  fedSeasonSeatId: z.uuid().nullable().optional().describe('In a bracket, the play-in-fed seat picked to win (10h.2f.2): a side a play-in feeds is picked as its seat, its side\'s `fedSeat.seasonSeatId`, before and after the play-in is played, never as the team that came through it (422 PICK_FED_SIDE_BY_SEAT). A seat no play-in of this bracket feeds is refused with 422 PICK_SEAT_NOT_FED. Omitted or null when the pick names a team.'),
  confidence: z.number().int().min(1).nullable().optional().describe('A confidence pool\'s value for this pick, 1 to the week\'s number of games. Omitted or null in a straight-up pool, and until the entry gives one. A value may repeat until the week is submitted.'),
}).refine((pick) => (pick.sportEventParticipantId ?? null) !== null ? (pick.fedSeasonSeatId ?? null) === null : (pick.fedSeasonSeatId ?? null) !== null, {
  error: 'A pick names a team or a play-in-fed seat, exactly one.',
}).describe('One game\'s pick as it is saved: a team, or in a bracket a play-in-fed seat.');
export type GamePickWrite = z.infer<typeof GamePickWriteSchema>;

export const SaveGamePicksRequestSchema = z.object({
  picks: z.array(GamePickWriteSchema)
    .refine((picks) => new Set(picks.map((pick) => pick.sportEventRoundMatchId)).size === picks.length, {
      error: 'Each game is picked at most once per request.',
    })
    .describe('The picks to save, one per game; may be empty when only the tiebreaker changes. Each replaces the entry\'s pick on that game; the entry\'s other picks are kept, except that in a bracket a later pick that no longer follows from the entry\'s picks is cleared, and in a survivor pool, which takes one pick, the entry\'s pick on another game is cleared. Saved together or not at all, so two confidence values can be swapped, or a whole bracket filled, in one request.'),
  tiebreakerValue: z.number().int().nullable().optional()
    .describe('The event\'s tiebreaker guess, of what the contest\'s `tiebreaker` names: the total points of its tiebreaker game (`tiebreakerMatchId`: a bracket\'s final, a pick\'em week\'s game its slot names), both teams together. Required before submit when the contest has a tiebreaker; null clears it, omitted leaves it as it is. Refused with 409 CONTEST_ENTRY_LOCKED once that game\'s pick has locked, 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with none, and 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside its range.'),
}).describe('Request payload for saving an entry\'s picks on one event\'s games.');
export type SaveGamePicksRequest = z.infer<typeof SaveGamePicksRequestSchema>;

// --- Response ---

export const GamePickTeamDtoSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The team\'s field row in the event: what a pick names.'),
  participantId: z.uuid(),
  name: z.string(),
  shortName: z.string().nullable().describe('The team\'s short name ("KC") where it has one, for a row too narrow for its name (#3140); null where it has none.'),
  seedNumber: z.number().int().nullable().describe('The team\'s seed in the event ("1" in a navy square beside its name on a bracket); null where the event seeds no field, or this team.'),
}).describe('One team of a game.');
export type GamePickTeamDto = z.infer<typeof GamePickTeamDtoSchema>;

const GamePickFedSeatDtoSchema = z.object({
  seasonSeatId: z.uuid().describe('The seat: what a pick of it names (`fedSeasonSeatId`).'),
  seedNumber: z.number().int().nullable().describe('The seat\'s seed, which the team that comes through it takes; null where the seat has none.'),
  candidates: z.array(GamePickTeamDtoSchema).describe('The teams seated in the play-in games behind the seat, one of which comes through it: "16 Howard / Wagner".'),
}).describe('A bracket seat a play-in feeds (10h.2f.2), picked as the seat: its seed and the teams that may come through it.');

/** A game's side as a week's games show it (#3140): where it plays, its team, and how it came out. A pick screen shows no score, so none is sent (#4064). */
const WeekGameSideDtoSchema = z.object({
  sideNumber: z.number().int().min(1).max(2).describe('The side\'s fixed place in the game: 1 or 2.'),
  homeAway: z.enum(HomeAway).describe('Where the side plays the game\'s game 1: HOME, AWAY, or NONE at a neutral site (and until the feed says).'),
  team: GamePickTeamDtoSchema.nullable().describe('The team really playing on this side; null until it is decided.'),
  outcome: z.enum(MatchSideOutcome).describe('How the side came out of the game (#3140): PENDING until it is decided, then WON or LOST, or TIED for both sides of a game that ended level.'),
}).describe('One side of a game as a week\'s games show it.');

const GamePickSideDtoSchema = WeekGameSideDtoSchema.extend({
  predictedTeam: GamePickTeamDtoSchema.nullable().describe('The team the entry\'s own picks put on this side, which its pick chooses between: in a bracket, the team it picked to win the game feeding this side (in a reseeded round, its picked winners paired by seed), or on a side the loser of a game goes to (a third-place game), the team it picked to lose that game; otherwise the real team. Null until the picks that decide it are made. On another team\'s entry, the real team until the game is revealed.'),
  predictedFedSeat: GamePickFedSeatDtoSchema.nullable().describe('In a bracket, the play-in-fed seat the entry\'s own picks put on this side (10h.2f.2): on a first-round side a play-in feeds, and on a later side the entry picked that seat to reach. A pick of this side names the seat (`fedSeasonSeatId`). `predictedTeam` is the team that came through it once its play-in is final, else null. Null on every other side.'),
  spread: z.number().nullable().describe('The points spread, on side 1 only (#720): -3.5 has side 1 favoured by 3.5, +3.5 has it getting 3.5. Null until set, and always on side 2.'),
  pollRank: z.number().int().min(1).nullable().describe('In a ranked pick\'em (#2165), the side\'s team\'s rank in its week\'s stored poll; null when it is unranked, while the poll is awaited, and in every other pool.'),
}).describe('One side of a game on a pick screen (#2016).');

export const GamePicksSlateDtoSchema = z.object({
  rankedTopN: z.number().int().min(1).describe('The poll rank a game needs a team at or better than to be in the slate.'),
  setAt: z.iso.datetime().nullable().describe('When the week\'s poll arrived and set the slate, which never moves after. Null while the poll is awaited: no game can be picked yet (422 PREDICTION_SLATE_NOT_SET).'),
}).describe('A ranked pick\'em\'s week (#2165): only the games with a team ranked its top N or better in the week\'s poll are picked, scored and given confidence values.');
export type GamePicksSlateDto = z.infer<typeof GamePicksSlateDtoSchema>;

export const GamePickDtoSchema = z.object({
  sportEventParticipantId: z.uuid().nullable().describe('The team picked to win; null when the pick names a play-in-fed seat (`fedSeasonSeatId`).'),
  fedSeasonSeatId: z.uuid().nullable().describe('In a bracket, the play-in-fed seat picked to win (10h.2f.2); null when the pick names a team. Exactly one of the two is set.'),
  sideNumber: z.number().int().min(1).max(2).nullable().describe('The side the picked team or seat is on (#2016): its side in the game\'s `sides`, by the entry\'s own predicted teams in a bracket. Null only while the team picked is on neither side as the entry\'s picks now stand.'),
  confidence: z.number().int().nullable().describe('The pick\'s confidence value; null in a straight-up pool, in a bracket, or until given.'),
  pickedAt: z.iso.datetime(),
  outcome: z.enum(PickOutcome).nullable().describe('How the pick stands against the results: CORRECT once its team won the game (in a bracket, its round; against the spread, covered), BUSTED once it can no longer come true (a loss, a tie, a failure to cover, or in a bracket its team out), PUSH against the spread when the game landed exactly on it, else PENDING. In a settled week it is what the settlement saved, which a corrected score changes only once the week is settled again; null there on a week that was not submitted.'),
  points: z.number().int().nullable().describe('What the pick earned when CORRECT: in a bracket its round\'s value plus any upset bonus, in a pick\'em pool 1 point straight up or its confidence value. 0 when BUSTED or PUSH, null while PENDING or not scored.'),
  survivorOutcome: z.enum(SurvivorWeekOutcome).nullable().describe('In a survivor pool, the pick\'s week as the entry\'s season decides it (#1992): SURVIVED when its team won or its game was cancelled; after a loss or a tie, LIFE_LOST when that cost a life the entry stays in with (a contest of two lives), ELIMINATED when it was the entry\'s last; PENDING while the game is unplayed. Null in the other pools, before the week starts, and for a week after the entry went out.'),
}).describe('An entry\'s pick on one game.');
export type GamePickDto = z.infer<typeof GamePickDtoSchema>;

export const GamePickGameDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid(),
  matchNumber: z.number().int().describe('The game\'s number within its round (#2161): each round has a game 1, so a game is named by roundNumber and matchNumber together.'),
  roundNumber: z.number().int(),
  slot: SportEventRoundSlotDtoSchema.describe('The slot the game\'s round is played in: the round\'s label.'),
  isFinal: z.boolean().describe('Whether the game is the event\'s final (#2006): the game of its FINAL slot, or in an event of one slot (a tennis Slam) the game its bracket\'s links end at. Never the last round by number.'),
  kickoff: z.iso.datetime().describe('When the game starts: its scheduled time, else its event\'s start. Shown as the game\'s time; its pick locks at `locksAt`, not here.'),
  kickoffScheduled: z.boolean().describe('Whether `kickoff` is the game\'s own scheduled time (#3140); false while it has none and the event\'s start stands in, so a screen can say its time is still to be set.'),
  locksAt: z.iso.datetime().nullable().describe('When the game\'s pick locks (#3079), by the rule `locked` applies: the contest\'s lock where it is picked all at once (a bracket), else the game\'s own lock (pick\'em, survivor), Poolmaster\'s own time apart from the kickoff. Shown as "Locks …" on the game\'s row. Null while it has no lock yet: it takes no pick until its time is set.'),
  status: z.enum(MatchStatus),
  isNeutralSite: z.boolean(),
  seedGroupId: z.uuid().nullable().describe('The seed group (bracket region, conference or draw quarter) the game is played inside, for grouping on screen; null where it is in none.'),
  seedGroupName: z.string().nullable().describe('That group\'s name to show ("East", "AFC"): its name this Season where it takes one, else its own. Null with `seedGroupId`.'),
  sides: z.array(GamePickSideDtoSchema).describe('The game\'s two sides, side 1 then side 2 (#2016). A screen bills them from `homeAway`: "away at home", or "vs" where neither side is home.'),
  locked: z.boolean().describe('Whether the game\'s pick can no longer change: its lock (`locksAt`) has passed or it has none yet, or the contest no longer takes picks.'),
  inSlate: z.boolean().describe('Whether the game is in the week\'s slate (#2165): every game but in a ranked pick\'em, where only a game with a team ranked its top N is, and none while the poll is awaited. A game outside it takes no pick (422 PREDICTION_GAME_NOT_IN_SLATE) and counts for nothing.'),
  revealed: z.boolean().describe('Whether picks on this game are shown to the whole league: from its kickoff once the contest is live.'),
  pick: GamePickDtoSchema.nullable().describe('The entry\'s pick on the game. Null when it has none, and on another team\'s entry until the game is revealed.'),
}).describe('One game of the event with the entry\'s pick on it.');
export type GamePickGameDto = z.infer<typeof GamePickGameDtoSchema>;

const VoidedGamePickDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid().describe('The game the pick was on, no longer one of this week\'s `games`.'),
  team: GamePickTeamDtoSchema.nullable().describe('The team picked; null when it is no longer in the event\'s field, and for a seat pick.'),
  reason: z.enum(PredictionVoidReason).describe('Why the pick no longer counts: GAME_POSTPONED when the feed postponed its game, GAME_MOVED when its game is now played in another week, PLAY_IN_LINK_CHANGED when the seat it picked is no longer fed by the play-in it was (10h.2f.2).'),
  movedToSlotName: z.string().nullable().describe('What the week its game was moved to is called ("Week 15"), for a GAME_MOVED pick. Null for a postponed game.'),
}).describe('A pick voided because its game will not be played in this week (#2016). It scores nothing, and in a survivor pool its team is not used.');

export const GamePicksUsedTeamDtoSchema = z.object({
  participantId: z.uuid().describe('The team, by participant: the same team in every week\'s field.'),
  contestSeasonSlotId: z.uuid().describe('The week the entry picked it in: a covered slot of `slotWeeks`, named there (#2634).'),
}).describe('A team a survivor entry has already used (#1757).');
export type GamePicksUsedTeamDto = z.infer<typeof GamePicksUsedTeamDtoSchema>;

export const GamePicksSurvivorDtoSchema = z.object({
  eliminatedInSlotId: z.uuid().nullable().describe('The week that put the entry out, a covered slot of `slotWeeks`, named there (#2634): a loss, a tie, or a week not submitted by its first kickoff. Null while it is still in. An entry that is out picks no later week.'),
  usedTeams: z.array(GamePicksUsedTeamDtoSchema).nullable().describe('The teams the entry picked in its other submitted weeks, a lost week\'s included, each with the week it was picked in: it cannot pick them again (until every team is used, where the contest allows). Null on another team\'s entry, as they could show picks not yet revealed.'),
  slotWeeks: z.array(z.object({
    contestSeasonSlotId: z.uuid().describe('The covered slot the week is (#2016).'),
    weekNumber: z.number().int().describe('1 for the contest\'s first week.'),
    name: z.string().describe('What the week is called, as on the survivor leaderboard: its slot\'s label for a playoff round, else the event\'s name.'),
    roundOfEvent: z.boolean().describe('Whether the week is one of several covered slots of its event (a playoff round), as on the survivor leaderboard.'),
  })).describe('Every week of the season, in play order (#2016, 18.A0): each covered slot with its number and name, as the survivor leaderboard has them, so a used team or the week that put the entry out can be named. This week is the one whose `contestSeasonSlotId` is the response\'s.'),
}).describe('A survivor entry\'s season as one week sees it.');
export type GamePicksSurvivorDto = z.infer<typeof GamePicksSurvivorDtoSchema>;

export const GamePicksResponseSchema = z.object({
  contestId: z.uuid(),
  entryId: z.uuid(),
  entryName: z.string(),
  sportEventId: z.uuid().describe('The event whose games these are: the event that plays the entry slot.'),
  contestSeasonSlotId: z.uuid().describe('The entry slot the picks are saved and submitted on (#2016): a covered slot\'s `entrySlotId`. A pick\'em or survivor week is its own covered slot (18.A0), so a season played as one event has a row per week.'),
  contestType: z.enum([ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR]),
  mode: z.enum(PickEmMode).nullable().describe('A pick\'em pool\'s mode; null in a bracket or survivor pool.'),
  againstTheSpread: z.boolean().describe('Whether picks are scored against each game\'s spread: a pick names the team that covers. Only a pick\'em pool can be.'),
  slate: GamePicksSlateDtoSchema.nullable().describe('A ranked pick\'em\'s slate (#2165); null in every other pool, which picks every game.'),
  survivor: GamePicksSurvivorDtoSchema.nullable().describe('A survivor pool\'s season for the entry; null in the other pools.'),
  status: z.enum(ContestEntryStatus).describe('The entry\'s status on this entry slot: DRAFT while picking, SUBMITTED once every game is picked and submitted. Only a submitted week counts.'),
  ownEntry: z.boolean().describe('Whether the caller is on the entry\'s team, and so sees every pick on it.'),
  canSubmit: z.boolean().describe('Whether the caller can submit the event now: their own draft entry, every game picked with valid confidence values and the tiebreaker given, before the week\'s lock (#3079).'),
  missedWeek: z.boolean().describe('Whether the caller\'s own entry missed the week (#2633): still in draft when the week\'s first game kicked off, so it takes no picks for the week. False for another team\'s entry. A client shows the missed-week notice only when this is true.'),
  canEdit: z.boolean().describe('Whether the caller can still change their entry\'s picks for the week (#2633): their own entry, in an open or live contest, with a game not yet kicked off; a week left in draft at its first kickoff, a survivor week whose pick has kicked off, and a survivor entry that is out take no changes. A ranked pick\'em\'s week takes changes until its slate\'s last game locks, or its tiebreaker\'s game where it has one (#4137); while its poll is awaited it is open, with nothing to pick yet. A client offers to change picks only when this is true.'),
  pickedCount: z.number().int().describe('How many of the games have a pick. Counted on the caller\'s own entry; on another team\'s, only revealed games are counted.'),
  gameCount: z.number().int(),
  confidenceCount: z.number().int().nullable().describe('A confidence pool\'s values run 1 to this (#2674): the week\'s games and its covered games postponed or moved away, whose voided picks keep their values and score 0. Null outside a confidence pool.'),
  confidenceValues: z.array(z.number().int().min(1)).describe('The confidence values a pick may carry, largest first (#2629): 1 to `confidenceCount` in a confidence pool, each used once, without the values the entry\'s voided picks keep (#2674). Empty where picks carry none. A client offers these and holds no range of its own.'),
  tiebreakerMatchId: z.uuid().nullable().describe('The game whose total points the tiebreaker guesses: a bracket\'s final, a pick\'em week\'s last game by kickoff. Null while there is none.'),
  tiebreakerValue: z.number().int().nullable().describe('The entry\'s tiebreaker for the event, the tiebreaker game\'s total points. Null when not given, and on another team\'s entry until that game\'s picks are revealed.'),
  tiebreaker: ContestTiebreakerDtoSchema.nullable().describe('The contest\'s tiebreaker (#368): what the guess is of and the range a save takes. Null when the contest has none, and its entries submit without a guess.'),
  points: z.number().int().nullable().describe('Points so far: a bracket\'s round values and upset bonuses, a pick\'em pick\'s 1 point, or its confidence value, for each correct pick; in a settled week, what the settlement saved. Null on another team\'s entry until all its picks are revealed, and in a settled week the entry did not submit or whose picks earn no points (a survivor pool).'),
  maxPossiblePoints: z.number().int().nullable().describe('Points so far plus what every pick still pending is worth: the most the entry can still reach, which in a settled week is `points`. Null where points is.'),
  games: z.array(GamePickGameDtoSchema).describe('The entry slot\'s games in the order its pick screen lists them (#3140), which a client keeps: a bracket by round then match, a pick\'em or survivor week by kickoff, then round and match. They are a pick\'em or survivor week\'s own slot\'s, a bracket\'s covered rounds\'. Cancelled games are left out: they are not picked. In a pick\'em or survivor pool so are games postponed or moved to another week (#2016).'),
  voidedPicks: z.array(VoidedGamePickDtoSchema).describe('The entry\'s picks voided because their games were postponed or moved to another week (#2016), in game order. Empty on another team\'s entry.'),
}).describe('A prediction contest entry\'s picks on one event\'s games.');
export type GamePicksResponse = z.infer<typeof GamePicksResponseSchema>;

export const BracketLeaderboardChampionDtoSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The team\'s field row in the event.'),
  name: z.string(),
  seedNumber: z.number().int().nullable().describe('The team\'s seed in the event; null where the event seeds no field, or this team.'),
  outcome: z.enum(PickOutcome).describe('How the pick stands: CORRECT once the team won the final, BUSTED once it is out, else PENDING.'),
}).describe('An entry\'s pick to win a bracket\'s final (#1753).');
export type BracketLeaderboardChampionDto = z.infer<typeof BracketLeaderboardChampionDtoSchema>;

export const BracketLeaderboardEntryDtoSchema = z.object({
  entryId: z.uuid(),
  entryName: z.string(),
  entryNumber: z.number().int(),
  squadId: z.uuid(),
  squadName: z.string(),
  position: z.number().int().describe('The entry\'s place: by points, then, once the final is played, by how close its tiebreaker was to the final\'s total points. Entries still level share a place.'),
  tied: z.boolean().describe('Whether another entry shares this place.'),
  displayPosition: z.string().describe('The place as shown, "T2" when shared.'),
  points: z.number().int().describe('Points so far: each correct pick\'s round value plus any upset bonus.'),
  maxPossiblePoints: z.number().int().describe('Points so far plus the round value of every pick whose team is still in: the most the entry can still reach.'),
  correctPickCount: z.number().int(),
  tiebreakerValue: z.number().int().nullable().describe('The entry\'s guess of the final\'s total points.'),
  champion: BracketLeaderboardChampionDtoSchema.nullable().describe('The team the entry picks to win the final; null with no final pick standing.'),
}).describe('One entry\'s standing in a bracket contest.');
export type BracketLeaderboardEntryDto = z.infer<typeof BracketLeaderboardEntryDtoSchema>;

export const BracketLeaderboardResponseSchema = z.object({
  contestId: z.uuid(),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095). A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  sportEventId: z.uuid(),
  eventCancelled: z.boolean().describe('The event was cancelled: it counts for nothing, so every entry stands unscored and no game counts.'),
  gameCount: z.number().int().describe('The bracket\'s games: an entry picks each one. None when the event was cancelled.'),
  finalTotalPoints: z.number().int().nullable().describe('The final\'s combined score, both teams together, once it is played: what the tiebreakers are measured against.'),
  entries: z.array(BracketLeaderboardEntryDtoSchema).describe('The entries that submitted their bracket, best first. An entry still in draft when the event started is left out.'),
}).describe('A bracket contest\'s leaderboard.');
export type BracketLeaderboardResponse = z.infer<typeof BracketLeaderboardResponseSchema>;

export const PickEmLeaderboardWeekDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot the week is (#2016, 18.A0): a weekly league\'s event, or one week of a season played as one event. The entry slot it is picked and submitted on, and what an entry\'s weeks and `currentWeekId` key by.'),
  sportEventId: z.uuid().describe('The event that plays the week.'),
  name: z.string().describe('What the week is called: its slot\'s label when its event plays several weeks, else the event\'s name.'),
  startDate: z.iso.datetime().describe('The week\'s first kickoff: its slot\'s, else its event\'s start while no game is placed.'),
  status: z.enum(SportEventStatus),
  started: z.boolean().describe('Whether the week\'s first game has kicked off: until then no entry has points for it.'),
  settled: z.boolean().describe('Whether the week has settled: its points and places are frozen, and a later result correction changes nothing. A cancelled week, or a completed week no entry submitted, is settled with nothing frozen.'),
  gameCount: z.number().int().describe('The week\'s games, cancelled ones left out. None when the week was cancelled.'),
  placedEntryCount: z.number().int().describe('How many of the board\'s entries the week has placed: the "of N" of an entry\'s place in it. None until the week starts.'),
  winnerEntryIds: z.array(z.uuid()).describe('The week\'s winners, the entries in first place once the week has settled; more than one when they are still level after the tiebreaker. Empty until it settles.'),
}).describe('One week of a pick\'em contest.');
export type PickEmLeaderboardWeekDto = z.infer<typeof PickEmLeaderboardWeekDtoSchema>;

export const PickEmLeaderboardMissedPickDtoSchema = z.object({
  teamName: z.string().describe('The team picked, by its short name where it has one.'),
}).describe('One pick of an entry\'s that did not come true.');
export type PickEmLeaderboardMissedPickDto = z.infer<typeof PickEmLeaderboardMissedPickDtoSchema>;

export const PickEmLeaderboardEntryWeekDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot the week is, as on the contest\'s weeks (#2016).'),
  sportEventId: z.uuid(),
  submitted: z.boolean().describe('Whether the entry submitted the week. A week still in draft at its first kickoff scores nothing.'),
  points: z.number().int().nullable().describe('The entry\'s points for the week: 1 for each correct pick straight up, the pick\'s confidence value in a confidence pool. Null until the week starts, and for a week it did not submit or that was cancelled.'),
  position: z.number().int().nullable().describe('The entry\'s place in the week: by points, then, once the week\'s last game is played, by how close its tiebreaker was to that game\'s total points. Null where points is.'),
  tied: z.boolean().describe('Whether another entry shares this place; false while unplaced.'),
  displayPosition: z.string().nullable().describe('The place as shown, "T2" when shared.'),
  weeklyWinner: z.boolean().describe('Whether the entry won the week: first place once the week has settled.'),
  correctPickCount: z.number().int().nullable().describe('How many of the entry\'s picks for the week have come true so far: its games played and picked right (covered, against the spread). Null until the week starts, and for a week it did not submit or that was cancelled.'),
  missedPicks: z.array(PickEmLeaderboardMissedPickDtoSchema).describe('The entry\'s picks for the week\'s played games that did not come true, in game order. Empty until the week starts.'),
}).describe('One entry\'s result for one week of a pick\'em contest.');
export type PickEmLeaderboardEntryWeekDto = z.infer<typeof PickEmLeaderboardEntryWeekDtoSchema>;

export const PickEmLeaderboardEntryPickDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid(),
  sportEventParticipantId: z.uuid().describe('The field row of the team picked.'),
  outcome: z.enum(PickOutcome).describe('How the pick stands: CORRECT or BUSTED once its game is played, PUSH for a game that landed on the spread, PENDING until then.'),
}).describe('One entry\'s pick on one game of the current week, shown once the game has kicked off.');
export type PickEmLeaderboardEntryPickDto = z.infer<typeof PickEmLeaderboardEntryPickDtoSchema>;

export const PickEmLeaderboardEntryDtoSchema = z.object({
  entryId: z.uuid(),
  entryName: z.string(),
  entryNumber: z.number().int(),
  squadId: z.uuid(),
  squadName: z.string(),
  position: z.number().int().nullable().describe('The entry\'s place in the season, by total points. Entries level share a place. Null until a week the entry submitted has started.'),
  tied: z.boolean().describe('Whether another entry shares this place; false while unplaced.'),
  displayPosition: z.string().nullable().describe('The place as shown, "T2" when shared.'),
  totalPoints: z.number().int().describe('The season total so far: the sum of the entry\'s points over the weeks that have started.'),
  weeks: z.array(PickEmLeaderboardEntryWeekDtoSchema).describe('The entry\'s result for each of the contest\'s weeks, in the contest\'s week order.'),
  currentWeekPicks: z.array(PickEmLeaderboardEntryPickDtoSchema).describe('The entry\'s picks on the current week\'s games, in game order: only games that have kicked off, so no entry sees a pick it could still copy.'),
}).describe('One entry\'s standing in a pick\'em contest.');
export type PickEmLeaderboardEntryDto = z.infer<typeof PickEmLeaderboardEntryDtoSchema>;

const PickEmBoardGameSideDtoSchema = WeekGameSideDtoSchema.extend({
  score: z.number().int().nullable().describe('The side\'s score in the game, summed by the server from its games (#3140): its game 1 score in a single game. Null until it has one, and in a settled week, whose board shows none.'),
}).describe('One side of a game on a pick\'em board\'s current week.');

export const PickEmBoardGameDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid(),
  kickoff: z.iso.datetime().describe('When the game starts: its scheduled time, else its event\'s start, as on the pick screen.'),
  kickoffScheduled: z.boolean().describe('Whether `kickoff` is the game\'s own scheduled time; false while the event\'s start stands in.'),
  status: z.enum(MatchStatus),
  sides: z.array(PickEmBoardGameSideDtoSchema).describe('The game\'s two sides, side 1 then side 2. A screen bills them from `homeAway`: "away at home", or "vs" where neither side is home.'),
}).describe('One game of a pick\'em board\'s current week (#3140), with its teams and result.');
export type PickEmBoardGameDto = z.infer<typeof PickEmBoardGameDtoSchema>;

export const PickEmLeaderboardResponseSchema = z.object({
  contestId: z.uuid(),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095). A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  currentWeekId: z.uuid().nullable().describe('The week the board opens on and whose picks each entry carries, by its `contestSeasonSlotId` (18.A0): the latest week that has started, else the first. Null for a contest with no weeks.'),
  currentWeekLive: z.boolean().describe('Whether the current week is being played (#3246): it has started and has not settled, so its points and places are scored live.'),
  mode: z.enum(PickEmMode),
  againstTheSpread: z.boolean().describe('Whether picks are scored against each game\'s spread.'),
  rankedTopN: z.number().int().min(1).nullable().describe('A ranked pick\'em\'s top N (#2165): each week counts only the games with a team ranked this or better in its poll. Null: every game counts.'),
  weeks: z.array(PickEmLeaderboardWeekDtoSchema).describe('The contest\'s weeks in its week order.'),
  entries: z.array(PickEmLeaderboardEntryDtoSchema).describe('The entries that submitted at least one week, best first.'),
  currentWeekGames: z.array(PickEmBoardGameDtoSchema).describe('The current week\'s games once it has started (#3140): its own slot\'s, cancelled ones left out, in the order its pick screen lists them (by kickoff, then round and match), which a client keeps. Empty until the week starts.'),
}).describe('A pick\'em contest\'s season leaderboard: the season total, each week\'s points and places, and the weekly winners.');
export type PickEmLeaderboardResponse = z.infer<typeof PickEmLeaderboardResponseSchema>;

export const SurvivorLeaderboardWeekDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot the week is (#2016): a regular-season week, or one round of a playoff. What an entry\'s weeks and a screen\'s week key by.'),
  sportEventId: z.uuid(),
  weekNumber: z.number().int().describe('1 for the contest\'s first week, by start date.'),
  name: z.string().describe('What the week is called: the event\'s name, or for one of several covered slots of its event (a playoff round), its slot\'s label ("Divisional Round").'),
  roundOfEvent: z.boolean().describe('Whether the week is one of several covered slots of its event (#785, #2016): a playoff\'s round, shown as a round rather than a week.'),
  startDate: z.iso.datetime().describe('The week\'s first kickoff.'),
  status: z.enum(SportEventStatus),
  started: z.boolean().describe('Whether the week\'s first game has kicked off: an entry not submitted by then is out.'),
  decided: z.boolean().describe('Whether the week\'s outcome is known: every one of its games is final or called off, or the week was cancelled.'),
  aliveCount: z.number().int().describe('How many entries are still in after the week: those that survived it and those whose game is still to finish. 0 until it starts, and for a cancelled week.'),
}).describe('One week of a survivor contest: a regular-season week, or one round of a playoff bracket.');
export type SurvivorLeaderboardWeekDto = z.infer<typeof SurvivorLeaderboardWeekDtoSchema>;

export const SurvivorLeaderboardPickGameDtoSchema = z.object({
  opponent: z.string().describe('The team the picked team played.'),
  opponentShortName: z.string().nullable().describe('The opponent\'s short name ("BUF") when it has one.'),
  sideNumber: z.number().int().min(1).max(2).describe('The picked team\'s side in the game (#2016).'),
  homeAway: z.enum(HomeAway).describe('Where the picked team played: AWAY reads "KC at BUF", HOME "KC v BUF", and NONE, a neutral site, "KC vs BUF".'),
  scheduledDate: z.iso.datetime().nullable().describe('Kickoff, when known.'),
  status: z.enum(MatchStatus).describe('The game\'s status: COMPLETED once its result is in.'),
  teamScore: z.number().int().nullable().describe('The picked team\'s score while its week is open; null before there is one, and once the week has settled, when the week\'s outcome says how it went.'),
  opponentScore: z.number().int().nullable().describe('The opponent\'s score; null as `teamScore` is.'),
}).describe('The game a survivor pick was on (#1757), from the picked team\'s side.');
export type SurvivorLeaderboardPickGameDto = z.infer<typeof SurvivorLeaderboardPickGameDtoSchema>;

export const SurvivorLeaderboardEntryWeekDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot the week is, as on the contest\'s weeks (#2016).'),
  sportEventId: z.uuid(),
  outcome: z.enum(SurvivorWeekOutcome).nullable().describe('SURVIVED when the picked team won or its game was cancelled. After a loss, a tie or a week not submitted by its first kickoff: LIFE_LOST when that cost a life the entry stays in with (a contest of two lives), ELIMINATED when it was the entry\'s last. PENDING while the game is unplayed. Null before the week starts, for a cancelled week, and for weeks after the entry went out.'),
  team: z.string().nullable().describe('The team the entry picked, once its game has kicked off. Null before then, and with no pick.'),
  teamShortName: z.string().nullable().describe('The picked team\'s short name ("KC") when it has one, shown with the team; else null.'),
  game: SurvivorLeaderboardPickGameDtoSchema.nullable().describe('The picked team\'s game, shown with the team: null whenever the team is.'),
}).describe('One entry\'s week of a survivor contest.');
export type SurvivorLeaderboardEntryWeekDto = z.infer<typeof SurvivorLeaderboardEntryWeekDtoSchema>;

export const SurvivorLeaderboardEntryDtoSchema = z.object({
  entryId: z.uuid(),
  entryName: z.string(),
  entryNumber: z.number().int(),
  squadId: z.uuid(),
  squadName: z.string(),
  alive: z.boolean().describe('Whether the entry is still in.'),
  eliminatedInSlotId: z.uuid().nullable().describe('The week that put the entry out, by its covered slot as on the leaderboard\'s `weeks` (#2634); null while it is in.'),
  weeksSurvived: z.number().int().describe('The weeks the entry survived: its score.'),
  livesLeft: z.number().int().min(0).max(SURVIVOR_LIVES_MAX).describe('The lives the entry has left: the contest\'s lives (1 or 2) less the weeks it lost. 0 once it is out.'),
  livesLost: z.number().int().min(0).describe('The weeks that cost the entry a life, the one that put it out included.'),
  position: z.number().int().describe('The entry\'s place: entries still in first, then by lives left, then by weeks survived. Entries out in the same week share a place, as do entries still in at the end with the same lives left.'),
  tied: z.boolean().describe('Whether another entry shares this place.'),
  displayPosition: z.string().describe('The place as shown, "T2" when shared.'),
  weeks: z.array(SurvivorLeaderboardEntryWeekDtoSchema).describe('The entry\'s result for each of the contest\'s weeks, in week order.'),
}).describe('One entry\'s standing in a survivor contest.');
export type SurvivorLeaderboardEntryDto = z.infer<typeof SurvivorLeaderboardEntryDtoSchema>;

export const SurvivorLeaderboardResponseSchema = z.object({
  contestId: z.uuid(),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095). A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  rules: SurvivorContestRulesSchema.describe('The contest\'s survivor rules, the ones its standings are worked out by (#3162): its lives and whether teams can be picked again. The board words its rules from these and assumes neither.'),
  currentWeekId: z.uuid().nullable().describe('The week the board opens on, by its `contestSeasonSlotId`: the latest week that has started, else the first. Null for a contest with no weeks.'),
  currentWeekLive: z.boolean().describe('Whether the current week is being played: it has started and is not yet decided.'),
  weeks: z.array(SurvivorLeaderboardWeekDtoSchema).describe('The contest\'s weeks in week order.'),
  entries: z.array(SurvivorLeaderboardEntryDtoSchema).describe('The entries that submitted at least one week, best first.'),
}).describe('A survivor contest\'s leaderboard: who is still in, and when each entry went out.');
export type SurvivorLeaderboardResponse = z.infer<typeof SurvivorLeaderboardResponseSchema>;

registerSchema('GamePicksSlateDto', GamePicksSlateDtoSchema);
registerSchema('SaveGamePicksRequest', SaveGamePicksRequestSchema);
registerSchema('SurvivorLeaderboardResponse', SurvivorLeaderboardResponseSchema);
registerSchema('PickEmLeaderboardResponse', PickEmLeaderboardResponseSchema);
registerSchema('BracketLeaderboardResponse', BracketLeaderboardResponseSchema);
registerSchema('GamePicksResponse', GamePicksResponseSchema);
registerSchema('PickEmBoardGameDto', PickEmBoardGameDtoSchema);

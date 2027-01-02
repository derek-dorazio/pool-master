/**
 * Game-pick DTOs (#716): a prediction contest entry's picks on one event's games, and the
 * requests that change and submit them.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { ContestTiebreakerDtoSchema } from './contest-tiebreaker.dto';
import { ContestEntryNameSchema } from './contests.dto';
import { SportEventRoundSlotDtoSchema } from './bracket.dto';
import { ContestEntryStatus, GameSidePickRefusal, HomeAway, MatchSideOutcome, MatchStatus, PickEmMode, PickHolderKind, PickOutcome, PicksSubmitRefusal, PredictionVoidReason, ContestType, SeriesFormat, SurvivorWeekOutcome, TiebreakerGuessRefusal } from '@poolmaster/contract';

// --- Requests ---

export const PickHolderDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(PickHolderKind.TEAM),
    sportEventParticipantId: z.uuid().describe('The team: its field row in the event.'),
  }).describe('A team.'),
  z.object({
    kind: z.literal(PickHolderKind.FED_SEAT),
    seasonSeatId: z.uuid().describe('The seat: the Season seat a play-in feeds.'),
  }).describe('In a bracket, a main-round seat a play-in feeds (10h.2f.2), named as the seat whichever team comes through it.'),
]).describe('What a game pick names (#3847): a team, or in a bracket a play-in-fed seat, told apart by `kind`. The API decides which from the pick it saved; a client reads `kind` and sends back the holder a side gave it (`pickHolder`), building none.');
export type PickHolderDto = z.infer<typeof PickHolderDtoSchema>;

export const GamePickWriteSchema = z.object({
  sportEventRoundMatchId: z.uuid().describe('The game picked: one of the event\'s games.'),
  holder: PickHolderDtoSchema.describe('What is picked to win: the `pickHolder` of one of the game\'s two sides as the entry\'s picks stand. A team is one of the two the game offers the entry; in a bracket a later game offers the holders the entry picked to win the games before it. There are no tie picks (#2016). A side a play-in feeds is picked as its seat, before and after the play-in is played, never as the team that came through it (422 PICK_FED_SIDE_BY_SEAT). A seat no play-in of this bracket feeds is refused with 422 PICK_SEAT_NOT_FED.'),
  confidence: z.number().int().min(1).nullable().optional().describe('A confidence pool\'s value for this pick, 1 to the week\'s number of games. A save that omits it keeps the value the entry\'s pick on the game holds, so a change of team never loses it, and gives a first pick on the game the highest of `confidenceValues` no other pick holds; an explicit null clears it. A value another of the entry\'s picks holds is exchanged with it: that pick takes the value this one held, or none, in the same save, unless its game has locked or the request gives it a value of its own. Null or omitted in a straight-up pool.'),
}).describe('One game\'s pick as it is saved: a team, or in a bracket a play-in-fed seat.');
export type GamePickWrite = z.infer<typeof GamePickWriteSchema>;

export const SaveGamePicksRequestSchema = z.object({
  picks: z.array(GamePickWriteSchema)
    .refine((picks) => new Set(picks.map((pick) => pick.sportEventRoundMatchId)).size === picks.length, {
      error: 'Each game is picked at most once per request.',
    })
    .describe('The picks to save, one per game; may be empty when only the entry\'s name or tiebreaker changes. Each replaces the entry\'s pick on that game; the entry\'s other picks are kept, except that in a bracket a later pick that no longer follows from the entry\'s picks is cleared, and in a survivor pool, which takes one pick, the entry\'s pick on another game is cleared. Saved together or not at all, so two confidence values can be swapped, or a whole bracket filled, in one request.'),
  tiebreakerValue: z.number().int().nullable().optional()
    .describe('The event\'s tiebreaker guess, of what the contest\'s `tiebreaker` names: the total points of its tiebreaker game (`tiebreakerMatchId`: a bracket\'s final, a pick\'em week\'s game its slot names), both teams together. Required before submit when the contest has a tiebreaker; null clears it, omitted leaves it as it is. Refused with 409 CONTEST_ENTRY_LOCKED once that game\'s pick has locked, 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with none, and 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside its range.'),
  entryName: ContestEntryNameSchema.optional()
    .describe('The entry\'s new name, saved with the picks and the tiebreaker or not at all. Omitted leaves it as it is, as a save of a pick does. Refused with 409 CONTEST_ENTRY_NAME_DUPLICATE when another of the team\'s entries in the contest has it, and 409 CONTEST_ENTRY_LOCKED once the contest\'s entries have closed, even where picks can still change.'),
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
  seasonSeatId: z.uuid().describe('The seat: the Season seat the play-in feeds.'),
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
  predictedFedSeat: GamePickFedSeatDtoSchema.nullable().describe('In a bracket, the play-in-fed seat the entry\'s own picks put on this side (10h.2f.2): on a first-round side a play-in feeds, and on a later side the entry picked that seat to reach. A pick of this side names the seat (`pickHolder`). `predictedTeam` is the team that came through it once its play-in is final, else null. Null on every other side.'),
  pickHolder: PickHolderDtoSchema.nullable().describe('What a pick of this side names (#3847): the holder the entry\'s own picks put on it, which is `predictedFedSeat`\'s seat on a side a play-in feeds and otherwise `predictedTeam`. A client sends it back as the pick\'s `holder` and builds none. Null on an open side, which no pick can name yet.'),
  reachedByPickOutcome: z.enum(PickOutcome).nullable().describe('In a bracket, how the entry\'s own earlier pick that put this side\'s holder here stands (#3847): the outcome of its pick of that holder in the knockout round before (a third-place game is no round of the bracket, so a final reads its semifinals), as that pick\'s own `outcome` is shown, so it is sent only once that pick has locked and never for a pick the caller is not shown. A client marks the line by it and matches no picks. Null where no pick of the knockout round before put the holder here (a first round, a bye, an open side, a side a game\'s loser goes to), in a preview, whose trial picks have no outcome, and in every pool that is not a bracket.'),
  spread: z.number().nullable().describe('The points spread this side plays the game at (#720, #4613), its own line on each side: -3.5 has it favoured by 3.5, and the other side then carries 3.5, which it gets; 0 on both sides of an even line. Worked out from the game\'s one stored spread. A client shows it beside the side\'s team as sent and never turns it round. Null on both sides until the game\'s spread is set, and wherever `againstTheSpread` is false.'),
  pollRank: z.number().int().min(1).nullable().describe('In a ranked pick\'em (#2165), the side\'s team\'s rank in its week\'s stored poll; null when it is unranked, while the poll is awaited, and in every other pool.'),
  pickRefusal: z.enum(GameSidePickRefusal).nullable().describe('Why the caller\'s entry cannot pick the team predicted on this side, on a game that takes its picks (`canPick`): TEAM_WITHDRAWN once it is out of the event, TEAM_USED when a survivor entry picked it in another submitted week (`usedInSlot`). The save refuses by the same rule. Null when it can be picked, on a side with no team or a play-in-fed seat, and wherever `canPick` is false.'),
  usedInSlot: z.object({
    contestSeasonSlotId: z.uuid(),
    name: z.string().describe('What the week is called: "Week 11", or a playoff\'s round.'),
  }).nullable().describe('The covered slot the entry used the team in, with `pickRefusal` TEAM_USED; null otherwise.'),
}).describe('One side of a game on a pick screen (#2016).');

export const GamePicksSlateDtoSchema = z.object({
  rankedTopN: z.number().int().min(1).describe('The poll rank a game needs a team at or better than to be in the slate.'),
  setAt: z.iso.datetime().nullable().describe('When the week\'s poll arrived and set the slate, which never moves after. Null while the poll is awaited: no game can be picked yet (409 PREDICTION_SLATE_NOT_SET).'),
}).describe('A ranked pick\'em\'s week (#2165): only the games with a team ranked its top N or better in the week\'s poll are picked, scored and given confidence values.');
export type GamePicksSlateDto = z.infer<typeof GamePicksSlateDtoSchema>;

export const GamePickDtoSchema = z.object({
  holder: PickHolderDtoSchema.describe('What the pick names to win: a team, or in a bracket a play-in-fed seat (10h.2f.2).'),
  sideNumber: z.number().int().min(1).max(2).nullable().describe('The side the picked team or seat is on (#2016): that side\'s own `sideNumber` in the game\'s `sides` (a key of the side, not a place in the list), by the entry\'s own predicted teams in a bracket. A client shows the pick on the side with this number and compares no holders. Null only while the team picked is on neither side as the entry\'s picks now stand.'),
  confidence: z.number().int().nullable().describe('The pick\'s confidence value; null in a straight-up pool, in a bracket, or until given.'),
  pickedAt: z.iso.datetime(),
  outcome: z.enum(PickOutcome).nullable().describe('How the pick stands against the results, sent once the game\'s pick has locked (`locked`) and null before, so a client shows any outcome it is given: CORRECT once its team won the game (in a bracket, its round; against the spread, covered), BUSTED once it can no longer come true (a loss, a tie, a failure to cover, or in a bracket its team out), PUSH against the spread when the game landed exactly on it, else PENDING. In a settled week it is what the settlement saved, which a corrected score changes only once the week is settled again; null there on a week that was not submitted.'),
  points: z.number().int().nullable().describe('What the pick earned when CORRECT: in a bracket its round\'s value plus any upset bonus, in a pick\'em pool 1 point straight up or its confidence value. 0 when BUSTED or PUSH, null while PENDING, not scored or not locked.'),
  survivorOutcome: z.enum(SurvivorWeekOutcome).nullable().describe('In a survivor pool, the pick\'s week as the entry\'s season decides it (#1992): SURVIVED when its team won or its game was cancelled; after a loss or a tie, LIFE_LOST when that cost a life the entry stays in with (a contest of two lives), ELIMINATED when it was the entry\'s last; PENDING while the game is unplayed. Null in the other pools, before the week starts, until the pick\'s game has locked, and for a week after the entry went out.'),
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
  isNeutralSite: z.boolean().describe('True when neither side is at home: a client then joins the two sides by "vs" rather than "at". Decided by the server with the order of the sides.'),
  seedGroupId: z.uuid().nullable().describe('The seed group (bracket region, conference or draw quarter) the game is played inside, for grouping on screen; null where it is in none.'),
  seedGroupName: z.string().nullable().describe('That group\'s name to show ("East", "AFC"): its name this Season where it takes one, else its own. Null with `seedGroupId`.'),
  sides: z.array(GamePickSideDtoSchema).describe('The game\'s two sides, in the order a schedule names them, which is this list\'s order: a client draws them as sent, joined by "vs" where `isNeutralSite` and "at" otherwise, gives a place in the list no meaning of its own (the first is not "the away side": read `homeAway`), and finds a particular side by `sideNumber`. A bracket\'s drawing keeps side 1 above side 2, by `sideNumber`.'),
  locked: z.boolean().describe('Whether the game\'s pick can no longer change: its lock (`locksAt`) has passed or it has none yet, or the contest no longer takes picks.'),
  inSlate: z.boolean().describe('Whether the game is in the week\'s slate (#2165): every game but in a ranked pick\'em, where only a game with a team ranked its top N is, and none while the poll is awaited. A game outside it takes no pick (422 PREDICTION_GAME_NOT_IN_SLATE) and counts for nothing.'),
  canPick: z.boolean().describe('Whether the caller can make or change their entry\'s pick on this game now: the week takes their changes (`canEdit`), the game\'s pick has not locked and it is in the slate. A client offers the game\'s sides to press only when this is true, each one\'s own reason in `pickRefusal`, and shows them read-only otherwise. In a setup\'s preview, as an entry would find it once the contest opens.'),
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

export const GamePicksSurvivorDtoSchema = z.object({
  eliminatedInSlotId: z.uuid().nullable().describe('The week that put the entry out, a covered slot of `slotWeeks`, named there (#2634): a loss, a tie, or a week not submitted by its first kickoff. Null while it is still in. An entry that is out picks no later week.'),
  slotWeeks: z.array(z.object({
    contestSeasonSlotId: z.uuid().describe('The covered slot the week is (#2016).'),
    weekNumber: z.number().int().describe('1 for the contest\'s first week.'),
    name: z.string().describe('What the week is called, as on the survivor leaderboard: its slot\'s label for a playoff round, else the event\'s name.'),
    roundOfEvent: z.boolean().describe('Whether the week is one of several covered slots of its event (a playoff round), as on the survivor leaderboard.'),
  })).describe('Every week of the season, in play order (#2016, 18.A0): each covered slot with its number and name, as the survivor leaderboard has them, so the week that put the entry out can be named. This week is the one whose `contestSeasonSlotId` is the response\'s.'),
}).describe('A survivor entry\'s season as one week sees it.');
export type GamePicksSurvivorDto = z.infer<typeof GamePicksSurvivorDtoSchema>;

export const GamePicksBracketDtoSchema = z.object({
  currentRoundNumber: z.number().int().nullable().describe('The round the bracket is on, a game\'s `roundNumber`: the first with a game still to be decided, a cancelled one not waited for, so between two rounds it is the next. Null once every game is decided. A client opens a bracket too wide for its screen on this round.'),
  champion: z.object({
    team: GamePickTeamDtoSchema.nullable().describe('The team picked to win it all; null while the pick is a play-in-fed seat whose play-in is not final.'),
    fedSeat: GamePickFedSeatDtoSchema.nullable().describe('The play-in-fed seat picked to win it all; null when a team is picked.'),
    isOut: z.boolean().describe('Whether the pick can no longer come true: its team is out, or lost the final. False until the bracket\'s picks lock, as no pick shows an outcome before then, and where the picks are not scored: a bracket never submitted, once the contest has settled.'),
  }).nullable().describe('The entry\'s pick to win the final, the game marked `isFinal`. Null until it is picked, and on another team\'s entry until the bracket is revealed.'),
}).describe('What a bracket\'s games say together (#4389): the round it is on and the champion picked. The final is the one game marked `isFinal`; the team that beat a wrong pick is the side of its game whose `outcome` is WON.');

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
  bracket: GamePicksBracketDtoSchema.nullable().describe('The round a bracket is on and the champion the entry picks (#4389); null in the other pools.'),
  status: z.enum(ContestEntryStatus).describe('The entry\'s status on this entry slot: DRAFT while picking, SUBMITTED once every game is picked and submitted. Only a submitted week counts.'),
  ownEntry: z.boolean().describe('Whether the caller is on the entry\'s team, and so sees every pick on it.'),
  submitRefusal: z.enum(PicksSubmitRefusal).nullable().describe('Why the caller cannot submit the entry\'s picks for the week now, by the rules submitGamePicks refuses by; null when they can (#4323). The first that applies: PICKS_CLOSED (the picks take no changes: another team\'s entry, a contest that is not picking, an inactive league, an entry that is out, or a week not submitted before its first kickoff; the entry read\'s `editRefusal` says which), ALREADY_SUBMITTED (nothing is left to submit; a second submit is not refused, and saves only a name or tiebreaker it carries), SLATE_NOT_SET (a ranked week awaiting its poll), PICKS_INCOMPLETE, CONFIDENCE_MISSING (a confidence pick with no value), CONFIDENCE_INVALID (every pick has one, but not 1 to `confidenceCount` each once), ONE_PICK_REQUIRED, TEAM_ALREADY_USED. It says nothing of the tiebreaker, which the submit itself can carry: where `tiebreaker` is set and `tiebreakerValue` is null, the submit must send one.'),
  missedWeek: z.boolean().describe('Whether the caller\'s own entry missed the week (#2633): still in draft when the week locked, so it takes no picks for the week. False for another team\'s entry, in a cancelled week, in a contest picked once for all its rounds, and for a survivor entry that went out in an earlier week. A client shows the missed-week notice only when this is true.'),
  canEdit: z.boolean().describe('Whether the caller can still change their entry\'s picks for the week (#2633): their own entry, in an open or live contest, with a game not yet kicked off; a week left in draft at its first kickoff, a survivor week whose pick has kicked off, and a survivor entry that is out take no changes. A ranked pick\'em\'s week takes changes until its slate\'s last game locks, or its tiebreaker\'s game where it has one (#4137); while its poll is awaited it is open, with nothing to pick yet. A client offers to change picks only when this is true.'),
  pickedCount: z.number().int().describe('How many of the games have a pick. Counted on the caller\'s own entry; on another team\'s, only revealed games are counted.'),
  gameCount: z.number().int(),
  confidenceCount: z.number().int().nullable().describe('A confidence pool\'s values run 1 to this (#2674): the week\'s games and its covered games postponed or moved away, whose voided picks keep their values and score 0. Null outside a confidence pool.'),
  confidenceValues: z.array(z.number().int().min(1)).describe('The confidence values a pick may carry, largest first (#2629): 1 to `confidenceCount` in a confidence pool, each used once, without the values the entry\'s voided picks keep (#2674) and those its picks on locked games hold, which can no longer give them up. They are what any pick that can still change may take. Empty where picks carry none. A client offers these and holds no range of its own.'),
  tiebreakerMatchId: z.uuid().nullable().describe('The game or series whose combined score the tiebreaker guesses, as `tiebreakerSeriesFormat` says: a bracket\'s final, a pick\'em week\'s last game by kickoff. Null while there is none.'),
  tiebreakerSeriesFormat: z.enum(SeriesFormat).nullable().describe('How the match the tiebreaker guesses is won (#4622), which says what the guess is measured against: SINGLE_GAME the game\'s combined score, BEST_OF that of the last game played of the series, AGGREGATE that of every leg together. Null while there is no tiebreaker game.'),
  tiebreakerValue: z.number().int().nullable().describe('The entry\'s tiebreaker for the event, the combined score `tiebreakerSeriesFormat` names. Null when not given, and on another team\'s entry until that game\'s picks are revealed.'),
  tiebreaker: ContestTiebreakerDtoSchema.nullable().describe('The contest\'s tiebreaker (#368): what the guess is of and the range a save takes. Null when the contest has none, and its entries submit without a guess.'),
  tiebreakerRefusal: z.enum(TiebreakerGuessRefusal).nullable().describe('Why the caller cannot give or change the entry\'s tiebreaker guess now (#4613), by the rule a save or submit that carries `tiebreakerValue` refuses by; null when they can. The first that applies: NO_TIEBREAKER (`tiebreaker` is null), PICKS_CLOSED (the picks take no changes from the caller: another team\'s entry, a contest that is not picking, an inactive league, or a week not submitted before its first kickoff), GAME_NOT_SET (no tiebreaker game yet, or one with no lock yet), LOCKED (the tiebreaker game\'s pick has locked, which can be after every other game\'s has). A client takes a guess only when this is null, and never works it out from the game\'s `locked`. It says nothing of the guess itself, whose range is `tiebreaker`\'s.'),
  points: z.number().int().nullable().describe('Points so far: a bracket\'s round values and upset bonuses, a pick\'em pick\'s 1 point, or its confidence value, for each correct pick; in a settled week, what the settlement saved. Null on another team\'s entry until all its picks are revealed, and in a settled week the entry did not submit or whose picks earn no points (a survivor pool).'),
  maxPossiblePoints: z.number().int().nullable().describe('Points so far plus what every pick still pending is worth: the most the entry can still reach, which in a settled week is `points`. Null where points is.'),
  games: z.array(GamePickGameDtoSchema).describe('The entry slot\'s games in the order its pick screen lists them (#3140), which a client keeps: a bracket by round then match, a pick\'em or survivor week by kickoff, then round and match. They are a pick\'em or survivor week\'s own slot\'s, a bracket\'s covered rounds\'. Cancelled games are left out: they are not picked. In a pick\'em or survivor pool so are games postponed or moved to another week (#2016).'),
  voidedPicks: z.array(VoidedGamePickDtoSchema).describe('The entry\'s picks voided because their games were postponed or moved to another week (#2016), in game order. Empty on another team\'s entry.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read the picks again, always after `answeredAt`: the soonest lock or start shown here that is still ahead, and no later than 30 seconds on while the contest is live or an open one is past its lock. Null once the week has settled or the contest is final, and while nothing is ahead: read no more on a timer.'),
}).describe('A prediction contest entry\'s picks on one event\'s games.');
export type GamePicksResponse = z.infer<typeof GamePicksResponseSchema>;

const SaveGamePicksResponseSchema = GamePicksResponseSchema.extend({
  returnedToDraft: z.boolean().describe('Whether this save sent the entry\'s submitted week back to DRAFT: before the first kickoff, a change that leaves a submitted week\'s picks no longer valid does. The server decides it where it makes the change; a client tells the member from this, and never compares `status` before and after.'),
}).describe('What a save of game picks answers: the entry\'s picks on the event\'s games as the save left them, and whether the save sent a submitted week back to draft.');
export type SaveGamePicksResponse = z.infer<typeof SaveGamePicksResponseSchema>;

export const BracketLeaderboardChampionDtoSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The team\'s field row in the event.'),
  name: z.string(),
  seedNumber: z.number().int().nullable().describe('The team\'s seed in the event; null where the event seeds no field, or this team.'),
  outcome: z.enum(PickOutcome).describe('How the pick stands: CORRECT once the team won the final, BUSTED once it is out, else PENDING.'),
}).describe('An entry\'s pick to win a bracket\'s final (#1753).');
export type BracketLeaderboardChampionDto = z.infer<typeof BracketLeaderboardChampionDtoSchema>;

const PickEmBoardGameSideDtoSchema = WeekGameSideDtoSchema.extend({
  score: z.number().int().nullable().describe('The side\'s score in the game, summed by the server from its games (#3140): its game 1 score in a single game. Null until it has one, and in a settled week, which shows none.'),
}).describe('One side of a game of the pick\'em week an entry\'s leaderboard row is opened on.');

export const PickEmBoardGameDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid(),
  kickoff: z.iso.datetime().describe('When the game starts: its scheduled time, else its event\'s start, as on the pick screen.'),
  kickoffScheduled: z.boolean().describe('Whether `kickoff` is the game\'s own scheduled time; false while the event\'s start stands in.'),
  status: z.enum(MatchStatus),
  isNeutralSite: z.boolean().describe('True when neither side is at home: a client then joins the two sides by "vs" rather than "at". Decided by the server with the order of the sides.'),
  sides: z.array(PickEmBoardGameSideDtoSchema).describe('The game\'s two sides, in the order a schedule names them, which is this list\'s order: a client draws them as sent, joined by "vs" where `isNeutralSite` and "at" otherwise, gives a place in the list no meaning of its own (the first is not "the away side": read `homeAway`), and finds a particular side by `sideNumber`.'),
}).describe('One game of the pick\'em week an entry\'s leaderboard row is opened on (#3140), with its teams and result.');
export type PickEmBoardGameDto = z.infer<typeof PickEmBoardGameDtoSchema>;

export const SurvivorLeaderboardPickGameDtoSchema = z.object({
  opponent: z.string().describe('The team the picked team played.'),
  opponentShortName: z.string().nullable().describe('The opponent\'s short name ("BUF") when it has one.'),
  sideNumber: z.number().int().min(1).max(2).describe('The picked team\'s side in the game (#2016).'),
  homeAway: z.enum(HomeAway).describe('Where the picked team played: AWAY reads "KC at BUF", HOME "KC v BUF", and NONE, a neutral site, "KC vs BUF".'),
  scheduledDate: z.iso.datetime().nullable().describe('Kickoff, when known.'),
  status: z.enum(MatchStatus).describe('The game\'s status: COMPLETED once its result is in.'),
  outcome: z.enum(MatchSideOutcome).describe('How the picked team came out of the game, in a settled week too: PENDING until it is decided, then WON or LOST, or TIED when it ended level. In a settled week it agrees with the pick\'s saved result: a win corrected to a loss or a tie since, or the reverse, shows only after a Re-settle; a tie and a loss are saved alike, so a correction between those two shows at once. A client words the result from this, never from the two scores.'),
  teamScore: z.number().int().nullable().describe('The picked team\'s score while its week is open; null before there is one, and once the week has settled, when the week\'s outcome says how it went.'),
  opponentScore: z.number().int().nullable().describe('The opponent\'s score; null as `teamScore` is.'),
}).describe('The game a survivor pick was on (#1757), from the picked team\'s side.');
export type SurvivorLeaderboardPickGameDto = z.infer<typeof SurvivorLeaderboardPickGameDtoSchema>;

registerSchema('GamePicksSlateDto', GamePicksSlateDtoSchema);
registerSchema('SaveGamePicksRequest', SaveGamePicksRequestSchema);
registerSchema('GamePicksResponse', GamePicksResponseSchema);
registerSchema('SaveGamePicksResponse', SaveGamePicksResponseSchema);
registerSchema('PickEmBoardGameDto', PickEmBoardGameDtoSchema);

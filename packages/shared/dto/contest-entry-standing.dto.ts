/**
 * One entry's place on its contest's leaderboard (#4096), whatever the contest type: the row every
 * board lists (`ContestEntryStandingSummaryDto`, which the boards move onto in #4097, the bracket's first) and the row
 * opened (`ContestEntryStandingDetailDto`). What only some contest types have is one member, a union
 * by `LeaderboardKind`: `standing` on the row, `picks` on the detail.
 *
 * Don't use for: an entry's picks on a pick screen (`ContestEntryDetailDto`, `GamePicksResponse`).
 */
import { z } from 'zod';
import {
  GameSideStatus,
  KnockoutStanding,
  LeaderboardKind,
  LineupValue,
  MatchSideOutcome,
  MatchStatus,
  ParticipantStandingStatus,
  PickOutcome,
  PodiumPlace,
  SeriesFormat,
  SportEventParticipantStatus,
  SportStat,
  SurvivorWeekOutcome,
} from '@poolmaster/contract';
import { SURVIVOR_RULES_LIMITS } from '../domain/contest-rules';
import { registerSchema } from './schema-registry';
import { detailSchema, LoadedKind, namedRef, summarySchema } from './summary-detail';
import { SportEventRoundSlotDtoSchema } from './bracket.dto';
import { BracketLeaderboardChampionDtoSchema, PickEmBoardGameDtoSchema, PickHolderDtoSchema, SurvivorLeaderboardPickGameDtoSchema } from './predictions.dto';

// --- The row: what every contest type has, and one member by type ---

const RowByTypeDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(LeaderboardKind.BRACKET),
    maxPossiblePoints: z.number().int().describe('Points so far plus the round value of every pick whose team is still in: the most the entry can still reach. The total once the contest has settled.'),
    champion: BracketLeaderboardChampionDtoSchema.nullable().describe('The team the entry picks to win the final; null with no final pick standing.'),
  }).describe('A bracket contest.'),
  z.object({
    kind: z.literal(LeaderboardKind.PICK_EM),
    correctPickCount: z.number().int().min(0).describe('How many of the entry\'s picks have come true over the contest\'s weeks so far: games finished and picked right (covered, against the spread).'),
    winningInPlayPickCount: z.number().int().min(0).nullable().describe('How many of the entry\'s picks would come true if the games being played ended now, by the rule that decides a finished game (covering, against the spread; a level game or a push is not winning). Null while none of its contest\'s games is being played.'),
  }).describe('A pick\'em contest.'),
  z.object({
    kind: z.literal(LeaderboardKind.SURVIVOR),
    alive: z.boolean().describe('Whether the entry is still in.'),
    eliminatedInSlotId: z.uuid().nullable().describe('The week that put the entry out, by its covered slot (#2634); null while it is in.'),
    livesLeft: z.number().int().min(0).max(SURVIVOR_RULES_LIMITS.livesMax).nullable().describe('The lives the entry has left: the contest\'s lives less the weeks it lost, 0 once it is out. Null once the contest is COMPLETED, when there is no week left to lose one in.'),
    currentWeekPick: z.object({
      team: z.string().describe('The team picked.'),
      teamShortName: z.string().nullable().describe('The team\'s short name ("KC") where it has one.'),
    }).nullable().describe('The entry\'s one pick in the week being played, from its game\'s kickoff. Null for every entry before then, the viewer\'s own included, and while no week is being played.'),
  }).describe('A survivor contest.'),
  // Last: a validator tries the arms in order, and this one asks for nothing but `kind` (rules/service-rules.md §4).
  z.object({
    kind: z.literal(LeaderboardKind.ROSTER),
  }).describe('A contest that picks a lineup (tiered, budget, random draw, Clutch Card): nothing beside the total.'),
]).describe('What only the contest\'s type of leaderboard shows of an entry, by `kind`.');

export const ContestEntryStandingSummaryDtoSchema = summarySchema('ContestEntryStandingSummaryDto', {
  id: z.string().describe('The entry\'s id.'),
  name: z.string().describe('The entry\'s name, as its team gave it.'),
  squad: namedRef('The team that made the entry.'),
  position: z.number().int().nullable().describe('The entry\'s place in the contest, 1 best in every contest type. Null while it has none.'),
  tied: z.boolean().describe('Whether another entry shares this place; false while it has none.'),
  displayPosition: z.string().nullable().describe('The place as shown, "T2" when shared; null while it has none.'),
  podiumPlace: z.enum(PodiumPlace).nullable().describe('Its place on the final board\'s podium (#4386): FIRST, SECOND or THIRD for a finishing place of 1, 2 or 3, which entries sharing a place share, so a tie for 1st is followed by THIRD. Null below 3rd, until the contest is COMPLETED, and in a contest whose every event was called off. A total of 0 can place. Show who won and who is on the podium from this; never from `position` and the contest\'s status.'),
  totalText: z.string().nullable().describe('The entry\'s contest total as its leaderboard shows it: a lineup\'s score by the scoring definition ("+3" to par, "25" points), a bracket\'s or a pick\'em entry\'s points, a survivor entry\'s weeks survived. Null until something is scored.'),
}, {
  standing: {
    kind: LoadedKind.BRANCH,
    from: 'ContestEntryRoundMatchPrediction',
    why: 'a leaderboard row shows its contest type\'s own facts beside the total: a bracket\'s champion pick, a pick\'em entry\'s correct picks, whether a survivor entry is alive',
    decision: '12-28 23:42Z, decisions log #3260',
    schema: RowByTypeDtoSchema,
  },
}, {
  what: 'An entry\'s standing on its contest\'s leaderboard',
  holds: 'the entry and its team, its place and total in the contest, and what its contest type shows beside them',
  leavesOut: 'picks, results or places in one covered slot',
  detail: 'ContestEntryStandingDetailDto',
});
export type ContestEntryStandingSummaryDto = z.infer<typeof ContestEntryStandingSummaryDtoSchema>;

// --- A lineup's picks in the shown slot ---

const RosterPickRoundDtoSchema = z.object({
  roundNumber: z.number().int().min(1),
  status: z.enum(GameSideStatus).nullable().describe('How the round ended for the participant; null while it is being played.'),
  periodsCompleted: z.number().int().nullable().describe('How far into the round the participant is: a golfer\'s holes played.'),
  scoreText: z.string().describe('The round as golf\'s to-par scoring shows it: its strokes once finished, else its to-par ("E", "+2").'),
}).describe('One round a picked participant has a score in.');

const RosterPickOpponentDtoSchema = z.object({
  name: z.string(),
  shortName: z.string().nullable().describe('The team\'s short name ("KC") where it has one.'),
}).describe('The team a picked team played, or plays next.');

const ContestEntryStandingPickDtoSchema = z.object({
  pickId: z.string().describe('The pick\'s identifier.'),
  sportEventParticipantId: z.string().describe('The picked participant\'s row in the shown event.'),
  participantId: z.string().describe('The participant.'),
  participantName: z.string(),
  isDropped: z.boolean().describe('Whether the pick is left out of the entry\'s total because better picks fill the counting places.'),
  totalText: z.string().nullable().describe('The pick\'s score in the contest as the scoring definition shows it ("-4", "25"): in a settled slot the score its settlement saved. Null until it is scored.'),
  tierNumber: z.number().int().nullable().describe('In a tiered contest, the pick\'s tier; null in any other.'),
  price: z.number().nullable().describe('In a budget contest, the pick\'s price; null in any other.'),
  eventDisplayPosition: z.string().nullable().describe('The participant\'s place in the event as shown ("T3"); null while it has none, and in an event ranked by matches.'),
  fieldStatus: z.enum(SportEventParticipantStatus).describe('Whether the participant is still in the event\'s field.'),
  standingStatus: z.enum(ParticipantStandingStatus).nullable().describe('How the participant stands in the event; ELIMINATED covers a missed cut. Null before it has a standing.'),
  golf: z.object({
    unplayedRoundNumbers: z.array(z.number().int().min(1)).describe('Rounds scored as the lineup\'s `unplayedRoundToParText` because the golfer did not play them.'),
    rounds: z.array(RosterPickRoundDtoSchema).describe('The golfer\'s own rounds, in round order.'),
    currentRoundNumber: z.number().int().nullable().describe('The highest round the golfer has a score in, the same fact as a field row\'s `standing.currentRound`; null before the first.'),
  }).nullable().describe('Present for an event scored by strokes; null otherwise.'),
  race: z.object({
    finishPosition: z.number().int().nullable().describe('Where the runner finished; null when it did not finish, or before a result.'),
    resultStatus: z.enum(GameSideStatus).nullable().describe('How the runner\'s race ended; null before a result.'),
    isOfficial: z.boolean().describe('Whether the race result is official.'),
  }).nullable().describe('Present for an event scored by finishing place; null otherwise.'),
  knockout: z.object({
    wins: z.number().int().min(0).describe('Matches the team has won, each bye whose skipped round is decided counted as a win.'),
    upsetBonusPoints: z.number().int().min(0).describe('The part of the points that is upset bonus; 0 when the bonus is off.'),
    standing: z.enum(KnockoutStanding).describe('Where the team stands in the event: IN while it is still in, OUT once it lost a knockout match or a group stage left it out, CHAMPION once it won the event, WITHDRAWN once it is no longer active in the field.'),
    outInRoundNumber: z.number().int().nullable().describe('The round of the knockout match the team lost; null while it is in, and for a team out without losing one.'),
    games: z.array(z.object({
      roundNumber: z.number().int(),
      opponent: RosterPickOpponentDtoSchema.nullable().describe('Null where the other side was never filled, as in a walkover.'),
      outcome: z.enum([MatchSideOutcome.WON, MatchSideOutcome.LOST, MatchSideOutcome.TIED]),
    })).describe('Every completed match of the team\'s, in round then match order.'),
    nextGame: z.object({
      roundNumber: z.number().int(),
      opponent: RosterPickOpponentDtoSchema.nullable().describe('Null until the other side is decided.'),
      startsAt: z.iso.datetime().nullable().describe('The match\'s scheduled start; null until one is set.'),
      inProgress: z.boolean().describe('Whether the match is under way now.'),
    }).nullable().describe('While the team is in, its next match; null once it is out or has none left.'),
  }).nullable().describe('Present for an event scored by matches; null otherwise.'),
  composite: z.object({
    gameCount: z.number().int().min(0).describe('How many of the covered Games have scored the player so far.'),
    stats: z.array(z.object({
      stat: z.enum(SportStat),
      value: z.number().int().describe('Its values summed over the covered Games played so far.'),
      points: z.number().describe('The points those values earn, unrounded.'),
    })).describe('The player\'s stat line: each stat the contest\'s scoring profile counts, in the profile\'s order. Empty until a covered Game is played.'),
  }).nullable().describe('Present for a contest scored by composite total (a Clutch Card\'s player); null otherwise.'),
}).describe('One pick of a lineup in the shown slot, with its participant\'s name and how it scored. Exactly one of `golf`, `race`, `knockout` and `composite` is present.');
export type ContestEntryStandingPickDto = z.infer<typeof ContestEntryStandingPickDtoSchema>;

const RosterPicksDtoSchema = z.object({
  kind: z.literal(LeaderboardKind.ROSTER),
  lineupValue: z.enum(LineupValue).nullable().describe('The value each pick shows beside its name: TIER in a tiered contest, PRICE in a budget one, null in any other.'),
  spend: z.object({
    spent: z.number().describe('What the lineup cost, in dollars.'),
    salaryCap: z.number().nullable().describe('The cap it was judged by; null where the event has none.'),
  }).nullable().describe('In a budget contest, the lineup\'s cost against the cap; null in any other.'),
  roundNumbers: z.array(z.number().int().min(1)).describe('The rounds to show a column for, in round order: every round one of the picks has a score in or is scored for without playing. Empty for an event not scored by strokes.'),
  unplayedRoundToParText: z.string().nullable().describe('What each round in a pick\'s `golf.unplayedRoundNumbers` adds to its score, as golf\'s to-par scoring shows it ("+8"); null for a contest not scored by strokes.'),
  upsetBonus: z.boolean().describe('Whether the contest scores an upset bonus, so each pick\'s bonus has its own column before any is earned. False for every contest but a knockout one with the bonus on.'),
  picks: z.array(ContestEntryStandingPickDtoSchema).describe('The entry\'s picks in the shown slot\'s event, counting picks first, best first. Empty when it did not submit that event. Bounded by the contest\'s roster size.'),
  picksOutsideField: z.array(z.object({
    pickId: z.string().describe('The pick\'s identifier, the same in every event of the contest.'),
    participantId: z.string(),
    participantName: z.string(),
    standing: z.enum(KnockoutStanding).describe('Where the team stands in the shown event: OUT once the event\'s field is known to be whole, so the team is out of it; IN while that is not known yet.'),
  })).describe('In a contest covering a whole Season, the entry\'s teams that are not in the shown event\'s field. They score nothing there. Empty for every other contest.'),
}).describe('A lineup\'s picks in the shown slot\'s event.');

// --- A weekly pool's picks in the shown week ---

const PickEmStandingPickDtoSchema = z.object({
  game: PickEmBoardGameDtoSchema.describe('The game picked, with both teams.'),
  sportEventParticipantId: z.uuid().describe('The team picked: the field row of one of the game\'s two sides.'),
  confidence: z.number().int().nullable().describe('The pick\'s confidence value; null in a straight-up pool.'),
  outcome: z.enum(PickOutcome).describe('How the pick stands: CORRECT or BUSTED once its game is played, PUSH for a game that landed on the spread, PENDING until then. In a settled week, what its settlement saved.'),
  points: z.number().int().nullable().describe('What the pick earned; null while PENDING.'),
}).describe('One pick on a game of the shown week.');

const PickEmPicksDtoSchema = z.object({
  kind: z.literal(LeaderboardKind.PICK_EM),
  picks: z.array(PickEmStandingPickDtoSchema).describe('The entry\'s picks on the shown week\'s games the viewer may see, by kickoff. Bounded by the week\'s games.'),
  tiebreakerValue: z.number().int().nullable().describe('The entry\'s tiebreaker guess for the week; null when not given, and on another team\'s entry until the week\'s tiebreaker game has kicked off.'),
}).describe('A pick\'em entry\'s picks in the shown week.');

const SurvivorPicksDtoSchema = z.object({
  kind: z.literal(LeaderboardKind.SURVIVOR),
  outcome: z.enum(SurvivorWeekOutcome).nullable().describe('How the shown week went for the entry, by the rules of its leaderboard; null before the week starts, and for a week after the entry went out.'),
  pick: z.object({
    team: z.string().describe('The team picked.'),
    teamShortName: z.string().nullable().describe('The team\'s short name ("KC") where it has one.'),
    game: SurvivorLeaderboardPickGameDtoSchema.nullable().describe('The picked team\'s game; null where its opponent is not known.'),
  }).nullable().describe('The entry\'s one pick in the shown week; null with no pick, and on another team\'s entry until its game has kicked off.'),
}).describe('A survivor entry\'s pick in the shown week.');

// --- A bracket's picks ---

const BracketTeamDtoSchema = z.object({
  sportEventParticipantId: z.uuid(),
  name: z.string(),
  seedNumber: z.number().int().nullable().describe('The team\'s seed in the event; null where it has none.'),
}).describe('A team of the bracket.');

const BracketStandingGameDtoSchema = z.object({
  sportEventRoundMatchId: z.uuid(),
  roundNumber: z.number().int(),
  matchNumber: z.number().int().describe('The game\'s number within its round.'),
  slot: SportEventRoundSlotDtoSchema.describe('The slot the game\'s round is played in: the round\'s label.'),
  isFinal: z.boolean().describe('Whether the game is the event\'s final.'),
  seedGroupId: z.uuid().nullable().describe('The seed group (bracket region, conference or draw quarter) the game is played inside; null where it is in none.'),
  seedGroupName: z.string().nullable().describe('That group\'s name to show ("East"). Null with `seedGroupId`.'),
  status: z.enum(MatchStatus),
  sides: z.array(z.object({
    sideNumber: z.number().int().min(1).max(2),
    team: BracketTeamDtoSchema.nullable().describe('The team really playing on this side; null until it is decided.'),
    outcome: z.enum(MatchSideOutcome).describe('How the side came out of the game (#4389): PENDING until it is decided, then WON or LOST, or TIED for both sides of a game that ended level. It is the game\'s own result, so a corrected game moves it at once. On a wrong pick\'s game the team that really won is the side that WON.'),
    predictedTeam: BracketTeamDtoSchema.nullable().describe('The team the entry\'s own picks put on this side; null where they put none, and for a play-in-fed seat until its play-in is final.'),
    predictedFedSeat: z.object({
      seasonSeatId: z.uuid(),
      seedNumber: z.number().int().nullable(),
      candidates: z.array(z.object({ name: z.string() })).describe('The teams that may come through the play-in: "Howard / Wagner".'),
    }).nullable().describe('The play-in-fed seat the entry\'s picks put on this side; null on every other side.'),
    pickHolder: PickHolderDtoSchema.nullable().describe('What a pick of this side names (#3847): the holder the entry\'s own picks put on it, a team or a play-in-fed seat. Null on an open side.'),
    reachedByPickOutcome: z.enum(PickOutcome).nullable().describe('How the entry\'s own earlier pick that put this side\'s holder here stands (#3847): the `outcome` of its pick of that holder in the knockout round before (a third-place game is no round of the bracket, so a final reads its semifinals). A client marks the line by it and matches no picks. Null where no pick of the knockout round before put the holder here (a first round, a bye, an open side, a side a game\'s loser goes to).'),
  })).describe('The game\'s two sides, side 1 then side 2: a bracket\'s drawing order, not the order a schedule names them in.'),
  pick: z.object({
    holder: PickHolderDtoSchema.describe('What the pick names to win: a team, or a play-in-fed seat.'),
    sideNumber: z.number().int().min(1).max(2).nullable().describe('The side the pick is on: that side\'s own `sideNumber` in `sides` (a key of the side, not a place in the list). Null only while its holder is on neither side as the entry\'s picks stand.'),
    outcome: z.enum(PickOutcome).describe('How the pick stands: CORRECT once its team won the round, BUSTED once it can no longer come true, else PENDING. In a settled contest, what its settlement saved.'),
    points: z.number().int().nullable().describe('What the pick earned, any upset bonus included; null while PENDING.'),
  }).nullable().describe('The entry\'s pick on the game; null with none.'),
}).describe('One game of a bracket with the entry\'s pick on it.');
export type ContestEntryBracketGameDto = z.infer<typeof BracketStandingGameDtoSchema>;

const BracketPicksDtoSchema = z.object({
  kind: z.literal(LeaderboardKind.BRACKET),
  currentRoundNumber: z.number().int().nullable().describe('The round the bracket is on, a game\'s `roundNumber` (#4389): the first with a game still to be decided, a cancelled one not waited for. Null once every game is decided. A client opens a bracket too wide for its screen on this round. The champion picked is the row\'s own `standing.champion`.'),
  games: z.array(BracketStandingGameDtoSchema).describe('The bracket\'s games in bracket order, by round then match, which a client keeps. Bounded by the bracket.'),
  tiebreakerSeriesFormat: z.enum(SeriesFormat).nullable().describe('How the match the tiebreaker guesses is won (#4622), which says what the guess is measured against: SINGLE_GAME the game\'s combined score, BEST_OF that of the last game played of the series, AGGREGATE that of every leg together. The format of the slot the final is played in. Null where the contest covers no one final.'),
  tiebreakerValue: z.number().int().nullable().describe('The entry\'s guess of the final\'s combined score, over the games `tiebreakerSeriesFormat` names; null when not given.'),
}).describe('A bracket entry\'s picks, round by round. A bracket is one pick sheet, so every covered slot shows the same.');

const PicksByTypeDtoSchema = z.discriminatedUnion('kind', [RosterPicksDtoSchema, BracketPicksDtoSchema, PickEmPicksDtoSchema, SurvivorPicksDtoSchema])
  .describe('The entry\'s picks in the shown slot, as the viewer may see them, by the same `kind` as `standing`.');
export type ContestEntryStandingPicksDto = z.infer<typeof PicksByTypeDtoSchema>;

/** Builds and registers the Detail's schema, which the route names by its registered name. */
const registerContestEntryStandingDetail = () => detailSchema('ContestEntryStandingDetailDto', ContestEntryStandingSummaryDtoSchema, {
  contestSeasonSlotId: z.string().describe('The covered slot shown: the one asked for.'),
  slotResult: z.object({
    displayPosition: z.string().nullable().describe('The entry\'s place in the shown slot alone, "T2" when shared; null while it has none.'),
    totalText: z.string().nullable().describe('The entry\'s total in the shown slot alone, shown as `totalText` is; null until something there is scored.'),
  }).nullable().describe('In a contest ranked slot by slot (a lineup contest\'s events, a pick\'em contest\'s weeks), the entry\'s place and total in the shown slot; null in a bracket and a survivor contest, in a contest that ranks one slot alone, whose result is the contest\'s, and where the entry has no result there. Show it wherever it is not null. The row\'s own place and total are the contest\'s.'),
  slotMissed: z.boolean().describe('In a contest picked slot by slot (a pick\'em or survivor), whether the entry missed the shown slot (#4381): the slot locked with nothing submitted for it, so it counts for nothing there and lists no picks. False before its lock, for a submitted or cancelled slot, for one after the slot that put a survivor entry out, and in a contest picked once, where an entry that never submitted has no standing to open.'),
  picks: PicksByTypeDtoSchema,
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read the entry again: 30 seconds on while the contest is live and the shown slot has not settled. Null otherwise: a settled slot\'s results are saved, so nothing is read again on a timer.'),
}, {
  adds: 'the entry\'s place, total and scored picks in one covered slot, whether it missed the slot, with the names they show',
  returnedBy: ['getContestEntryStanding'],
});
export type ContestEntryStandingDetailDto = z.infer<ReturnType<typeof registerContestEntryStandingDetail>>;

/** `contestSeasonSlotId` chooses which slot's picks are answered, never what the answer holds. */
const ContestEntryStandingQuerySchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The contest\'s covered slot whose picks are shown: the one the leaderboard on screen shows.'),
}).describe('Which covered slot of the contest an entry\'s standing is opened on.');
export type ContestEntryStandingQuery = z.infer<typeof ContestEntryStandingQuerySchema>;

registerContestEntryStandingDetail();
registerSchema('ContestEntryStandingQuery', ContestEntryStandingQuerySchema);

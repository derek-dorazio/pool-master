/**
 * What a contest's leaderboard answers (#4097): the facts every board states of itself, and its
 * rows, one `ContestEntryStandingSummaryDto` an entry. A row carries no picks and nothing of the
 * viewer's, so one kept board serves every reader; a bracket's answer adds the viewer's own best
 * entry to it (`myBestEntryId`). `getContestEntryStanding` opens one row.
 */
import { z } from 'zod';
import { ContestStatus, PickEmMode, SeriesFormat, SportEventStatus } from '@poolmaster/contract';
import { SurvivorContestRulesSchema } from '../domain/contest-rules';
import { registerSchema } from './schema-registry';
import { ContestCountingRuleDtoSchema, ContestLeaderboardEventDtoSchema } from './contests.dto';
import { ContestEntryStandingSummaryDtoSchema } from './contest-entry-standing.dto';

/** What every leaderboard says of itself beside its rows. */
const BOARD_FIELDS = {
  contestId: z.string().describe('Contest whose leaderboard was requested.'),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095): COMPLETED once it is final. A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  entryCount: z.number().int().min(0).describe('How many entries the whole board ranks, which a narrowed read (`mine`, `search`) leaves unchanged: the "of 24" beside a place. Don\'t use for: how many entries the contest holds, or is allowed.'),
  standsLevel: z.boolean().describe('Whether the board stands level (#1768): the contest is live and nothing has been scored for any entry yet, so every entry it has placed shares 1st. False otherwise. While it is true a client says when scoring starts: the contest\'s own `startsAt` (#4386).'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read the board again: 30 seconds on while the contest is live, null otherwise, so a final board is not read again on a timer. A 304 changes neither time: the same wait starts over.'),
};

/** The events of a board shown by event. A board shown by week lists its weeks instead. */
const EVENTS_FIELD = {
  events: z.array(ContestLeaderboardEventDtoSchema).min(1).describe('Every event the contest covers, in play order (#4095). A page showing the board names and marks its events from here, not from the contest, which it does not read again while the contest is live.'),
};

const ContestLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  ...EVENTS_FIELD,
  sportEventId: z.string().describe('The event `currentRound` is about, and whose picks an entry\'s row opens on: the one asked for, else the contest\'s latest event whose picks are revealed.'),
  contestSeasonSlotId: z.uuid().describe('The covered slot an entry\'s row opens on, which `getContestEntryStanding` is asked for: the first the contest covers of the event in `sportEventId`.'),
  countingRule: ContestCountingRuleDtoSchema,
  currentRound: z.object({
    roundNumber: z.number().int().min(1).describe('The round the shown event\'s field is on: the highest round any participant is still playing, else the highest any has finished.'),
    isComplete: z.boolean().describe('Whether that round has finished: no participant is still playing it.'),
  }).nullable().describe('The round the shown event\'s field is on, for the leaderboard header. Null before a single round is scored, once the event has settled, and for an event scored by match or by finish, which has no rounds.'),
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted at least one revealed event, best total first. A board that stands level shows each at the level score ("E" to par, "0" points). Never a page of them: without `mine` or `search` every entry is sent, so every row on the podium is here however many share a place. A narrowed read may leave podium rows out; read the winners from the whole board.'),
}).describe('The leaderboard of a contest that picks a lineup (tiered, budget, random draw, Clutch Card). While the contest is live its totals are worked out from its events\' standings; a finished event counts as its settlement saved it, and a COMPLETED contest\'s totals are the ones saved at its own.');
export type ContestLeaderboardResponse = z.infer<typeof ContestLeaderboardResponseSchema>;

const BracketLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  ...EVENTS_FIELD,
  myBestEntryId: z.string().nullable().describe('The viewer\'s own entry placed highest now, by its `id` in `entries`: "Your best". It is the one thing on a board that is the viewer\'s, worked out for each reader from the kept rows. Null when their team has no placed entry on the board. Don\'t use for: where the viewer\'s entries finished (`ContestDetailDto.myFinishes`, saved once the contest is final), or which rows are theirs (`ContestDetailDto.myEntryIds`).'),
  eventCancelled: z.boolean().describe('The event was cancelled: it counts for nothing, so every entry stands unscored.'),
  finalTotalPoints: z.number().int().nullable().describe('What the tiebreakers are measured against, once the final is played: its combined score, both teams together, over the games `tiebreakerSeriesFormat` names.'),
  tiebreakerSeriesFormat: z.enum(SeriesFormat).nullable().describe('How the match the tiebreaker guesses is won (#4622), which says what the guess is measured against: SINGLE_GAME the game\'s combined score, BEST_OF that of the last game played of the series, AGGREGATE that of every leg together. The format of the slot the final is played in. Null where the contest covers no one final.'),
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted their bracket, best first: by points, then, once the final is played, by how close the tiebreaker was to `finalTotalPoints`. An entry still in draft when the event started is left out. Never a page of them: without `mine` every entry is sent, so every row on the podium is here however many share a place. A narrowed read may leave podium rows out; read the winners from the whole board.'),
}).describe('A bracket contest\'s leaderboard.');
export type BracketLeaderboardResponse = z.infer<typeof BracketLeaderboardResponseSchema>;

const ContestLeaderboardWeekDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot the week is (#2016, 18.A0): what `getContestEntryStanding` opens an entry\'s row on.'),
  name: z.string().describe('What the week is called: its slot\'s label when its event plays several weeks, else the event\'s name.'),
  status: z.enum(SportEventStatus).describe('The status of the event that plays the week, or CANCELLED when the week itself was called off: a cancelled week counts for nothing.'),
  started: z.boolean().describe('Whether the week\'s first game has kicked off, and so whether an entry can be opened on it: until then no entry has points for it, and a client offers no way to it.'),
}).describe('One week of a contest picked week by week, as its leaderboard lists it.');

/** The weeks of a board shown by week, and the one it opens on. */
const WEEKS_FIELDS = {
  currentWeekId: z.uuid().nullable().describe('The week an entry\'s row opens on, by its `contestSeasonSlotId` (18.A0): the latest week that has started, else the first. Null for a contest with no weeks.'),
  weeks: z.array(ContestLeaderboardWeekDtoSchema).describe('The contest\'s weeks in its week order. A page showing the board names and marks its weeks from here, not from the contest, which it does not read again while the contest is live.'),
};

const PickEmLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  mode: z.enum(PickEmMode),
  againstTheSpread: z.boolean().describe('Whether picks are scored against each game\'s spread.'),
  rankedTopN: z.number().int().min(1).nullable().describe('A ranked pick\'em\'s top N (#2165): each week counts only the games with a team ranked this or better in its poll. Null: every game counts.'),
  ...WEEKS_FIELDS,
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted at least one week, best season total first. An entry has no place until a week it submitted has started. Never a page of them: without `mine` or `search` every entry is sent, so every row on the podium is here however many share a place. A narrowed read may leave podium rows out; read the winners from the whole board.'),
}).describe('A pick\'em contest\'s season leaderboard. A settled week counts as its settlement saved it and a week being played is scored live; a COMPLETED contest\'s totals and places are the ones saved at its own.');
export type PickEmLeaderboardResponse = z.infer<typeof PickEmLeaderboardResponseSchema>;

const SurvivorLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  rules: SurvivorContestRulesSchema.describe('The contest\'s survivor rules, the ones its standings are worked out by (#3162): its lives and whether teams can be picked again. The board words its rules from these and assumes neither.'),
  stillInCount: z.number().int().min(0).describe('How many of the whole board\'s entries are still in the contest, which a narrowed read (`mine`, `search`) leaves unchanged.'),
  ...WEEKS_FIELDS,
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted at least one week, each with the weeks it survived as its total: entries still in first, then by lives left, then by weeks survived. Entries out in the same week share a place, as do entries still in at the end with the same lives left. Never a page of them: without `mine` or `search` every entry is sent, so every row on the podium is here however many share a place. A narrowed read may leave podium rows out; read the winners from the whole board.'),
}).describe('A survivor contest\'s leaderboard: who is still in, and when each entry went out. A settled week counts as its settlement saved it; a COMPLETED contest\'s places are the ones saved at its own.');
export type SurvivorLeaderboardResponse = z.infer<typeof SurvivorLeaderboardResponseSchema>;

/** One row of a leaderboard as League Home shows it: a few of the board row's own values, and whose it is. */
const ContestTopStandingDtoSchema = z.object({
  entryId: z.string().describe('The entry\'s id.'),
  name: z.string().describe('The entry\'s name, as its team gave it.'),
  displayPosition: z.string().nullable().describe('The place as its leaderboard shows it, "T2" when shared; null while it has none.'),
  totalText: z.string().nullable().describe('The total as its leaderboard shows it (`ContestEntryStandingSummaryDto.totalText`); null until something is scored.'),
  isMine: z.boolean().describe('Whether the viewer\'s team made the entry.'),
}).describe('One entry among a contest\'s top standings.');

const ContestTopStandingsResponseSchema = z.object({
  contestId: z.string().describe('Contest whose top standings were requested.'),
  ranksEntries: z.boolean().describe('Whether the contest has a leaderboard that ranks its entries. False for a contest whose board is its grid (squares): `entries` is then empty and always will be, so show no standings at all. True with no entries: nobody has submitted one.'),
  entries: z.array(ContestTopStandingDtoSchema).describe('The first rows of the leaderboard, then each of the viewer\'s own entries below them, in the leaderboard\'s order. Show them as they come.'),
  answeredAt: BOARD_FIELDS.answeredAt,
  checkAgainAt: z.iso.datetime().nullable().describe('When to read these again: as the leaderboard they come from, 30 seconds on while the contest is live, null otherwise and for a contest that ranks no entries.'),
}).describe('The top of a contest\'s leaderboard, with the viewer\'s own entries.');
export type ContestTopStandingsResponse = z.infer<typeof ContestTopStandingsResponseSchema>;

registerSchema('ContestTopStandingsResponse', ContestTopStandingsResponseSchema);
registerSchema('ContestLeaderboardResponse', ContestLeaderboardResponseSchema);
registerSchema('BracketLeaderboardResponse', BracketLeaderboardResponseSchema);
registerSchema('PickEmLeaderboardResponse', PickEmLeaderboardResponseSchema);
registerSchema('SurvivorLeaderboardResponse', SurvivorLeaderboardResponseSchema);

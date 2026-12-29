/**
 * What a contest's leaderboard answers (#4097): the facts every board states of itself, and its
 * rows, one `ContestEntryStandingSummaryDto` an entry. A row carries no picks and nothing of the
 * viewer's, so one answer serves every reader; `getContestEntryStanding` opens one row. The
 * lineup's and the bracket's boards are here; the pick'em's and the survivor's move here with their rows.
 */
import { z } from 'zod';
import { ContestStatus } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';
import { ContestCountingRuleDtoSchema, ContestLeaderboardEventDtoSchema } from './contests.dto';
import { ContestEntryStandingSummaryDtoSchema } from './contest-entry-standing.dto';

/** What every leaderboard says of itself beside its rows. */
const BOARD_FIELDS = {
  contestId: z.string().describe('Contest whose leaderboard was requested.'),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095): COMPLETED once it is final. A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  events: z.array(ContestLeaderboardEventDtoSchema).min(1).describe('Every event the contest covers, in play order (#4095). A page showing the board names and marks its events from here, not from the contest, which it does not read again while the contest is live.'),
  standsLevel: z.boolean().describe('Whether the board stands level (#1768): the contest is live and nothing has been scored for any entry yet, so every entry shares 1st. False otherwise.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read the board again: 30 seconds on while the contest is live, null otherwise, so a final board is not read again on a timer. A 304 changes neither time: the same wait starts over.'),
};

const ContestLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  sportEventId: z.string().describe('The event `currentRound` is about, and whose picks an entry\'s row opens on: the one asked for, else the contest\'s latest event whose picks are revealed.'),
  countingRule: ContestCountingRuleDtoSchema,
  currentRound: z.object({
    roundNumber: z.number().int().min(1).describe('The round the shown event\'s field is on: the highest round any participant is still playing, else the highest any has finished.'),
    isComplete: z.boolean().describe('Whether that round has finished: no participant is still playing it.'),
  }).nullable().describe('The round the shown event\'s field is on, for the leaderboard header. Null before a single round is scored, and for an event scored by match or by finish, which has no rounds.'),
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted at least one revealed event, best total first. A board that stands level shows each at the level score ("E" to par, "0" points).'),
}).describe('The leaderboard of a contest that picks a lineup (tiered, budget, random draw, Clutch Card). While the contest is live its totals are worked out from its events\' standings; a finished event counts as its settlement saved it, and a COMPLETED contest\'s totals are the ones saved at its own.');
export type ContestLeaderboardResponse = z.infer<typeof ContestLeaderboardResponseSchema>;

const BracketLeaderboardResponseSchema = z.object({
  ...BOARD_FIELDS,
  eventCancelled: z.boolean().describe('The event was cancelled: it counts for nothing, so every entry stands unscored.'),
  finalTotalPoints: z.number().int().nullable().describe('The final\'s combined score, both teams together, once it is played: what the tiebreakers are measured against.'),
  entries: z.array(ContestEntryStandingSummaryDtoSchema).describe('The entries that submitted their bracket, best first: by points, then, once the final is played, by how close the tiebreaker was to the final\'s total points. An entry still in draft when the event started is left out.'),
}).describe('A bracket contest\'s leaderboard.');
export type BracketLeaderboardResponse = z.infer<typeof BracketLeaderboardResponseSchema>;

registerSchema('ContestLeaderboardResponse', ContestLeaderboardResponseSchema);
registerSchema('BracketLeaderboardResponse', BracketLeaderboardResponseSchema);

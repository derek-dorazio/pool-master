/**
 * A squares contest's contract (#711): the grid with its claimed boxes, the digits once drawn, the
 * Game it is played on and its score by period, and each scoring moment's winning box. Rows are
 * side 1's and columns side 2's (#2019). One read serves the claim screen and the live and Final
 * board, and the API computes every score it shows.
 */
import { z } from 'zod';
import { ContestStatus, SQUARES_GRID_SIZE, SQUARES_RULES_LIMITS } from '@poolmaster/shared/domain';
import { SlotPeriodsDtoSchema, SportEventRoundMatchGameDtoSchema } from './bracket.dto';
import { registerSchema } from './schema-registry';

/** Error code for a box someone else claimed first. */
export const SQUARES_BOX_TAKEN = 'SQUARES_BOX_TAKEN';
/** Error code for a claim past the contest's box limit per entry. */
export const SQUARES_BOX_LIMIT_REACHED = 'SQUARES_BOX_LIMIT_REACHED';
/** Error code for clearing a box nobody holds. */
export const SQUARES_BOX_NOT_CLAIMED = 'SQUARES_BOX_NOT_CLAIMED';
/** Error code for a claim or clear once claiming is closed: not OPEN, drawn, or the game has kicked off. */
export const SQUARES_CLAIMING_CLOSED = 'SQUARES_CLAIMING_CLOSED';
/** Error code for drawing digits a second time. */
export const SQUARES_ALREADY_DRAWN = 'SQUARES_ALREADY_DRAWN';
/** Error code for a draw once it is closed: the contest is not OPEN or live, or the first period's score is in. */
export const SQUARES_DRAW_CLOSED = 'SQUARES_DRAW_CLOSED';

const gridIndex = z.number().int().min(0).max(SQUARES_GRID_SIZE - 1);

export const SquaresBoxDtoSchema = z.object({
  rowIndex: gridIndex.describe('The row position, 0 at the top. Rows are side 1\'s.'),
  columnIndex: gridIndex.describe('The column position, 0 at the left. Columns are side 2\'s.'),
  contestEntryId: z.uuid().describe('The entry holding the box.'),
  entryName: z.string().describe('The entry\'s name, which is its squad\'s.'),
}).describe('A claimed box of the grid. A box not listed is empty.');
export type SquaresBoxDto = z.infer<typeof SquaresBoxDtoSchema>;

export const SquaresDigitsDtoSchema = z.object({
  rowDigits: z.array(z.number().int().min(0).max(9)).length(SQUARES_GRID_SIZE).describe('Side 1\'s last digit at each row position, top first.'),
  columnDigits: z.array(z.number().int().min(0).max(9)).length(SQUARES_GRID_SIZE).describe('Side 2\'s last digit at each column position, left first.'),
  drawnAt: z.iso.datetime().describe('When the digits were drawn: claiming closed then.'),
}).describe('The digits drawn along the two sides of the grid.');
export type SquaresDigitsDto = z.infer<typeof SquaresDigitsDtoSchema>;

export const SquaresWinnerDtoSchema = z.object({
  periodNumber: z.number().int().min(1).describe('The scoring moment: 1 to the Game\'s period count, the last being the final score, overtime included.'),
  isFinal: z.boolean().describe('Whether the moment is the final score, overtime included, rather than a period\'s end.'),
  rowScore: z.number().int().min(0).nullable().describe('Side 1\'s score at that moment, as the Game has it now, whose last digit picks the row; null when a correction since has taken the moment\'s score away.'),
  columnScore: z.number().int().min(0).nullable().describe('Side 2\'s score at that moment, as `rowScore`.'),
  rowIndex: gridIndex.describe('The winning box\'s row: where side 1\'s last digit is.'),
  columnIndex: gridIndex.describe('The winning box\'s column: where side 2\'s last digit is.'),
  contestEntryId: z.uuid().nullable().describe('The entry holding the winning box; null when nobody claimed it ("No winner").'),
  entryName: z.string().nullable().describe('That entry\'s name; null with no entry.'),
}).describe('One scoring moment\'s winning box.');
export type SquaresWinnerDto = z.infer<typeof SquaresWinnerDtoSchema>;

const SquaresScoreLineDtoSchema = z.object({
  periods: z.array(z.number().int().min(0).nullable()).describe('The side\'s points in each period, first to last; null for a period not started. The last includes overtime.'),
  total: z.number().int().min(0).nullable().describe('The side\'s score so far; null before kickoff.'),
}).describe('One side\'s points by period in the contest\'s Game.');
export type SquaresScoreLineDto = z.infer<typeof SquaresScoreLineDtoSchema>;

const SquaresScoreLinesDtoSchema = z.object({
  row: SquaresScoreLineDtoSchema.describe('Side 1\'s line, the side down the rows.'),
  column: SquaresScoreLineDtoSchema.describe('Side 2\'s line, the side across the columns.'),
  livePeriodNumber: z.number().int().min(1).nullable().describe('The period being played while the Game is live; null before kickoff and once it is over.'),
}).describe('The contest\'s Game\'s score by period.');
export type SquaresScoreLinesDto = z.infer<typeof SquaresScoreLinesDtoSchema>;

const SquaresLiveBoxDtoSchema = z.object({
  periodNumber: z.number().int().min(1).describe('The period being played.'),
  rowIndex: gridIndex.describe('The row of side 1\'s score now.'),
  columnIndex: gridIndex.describe('The column of side 2\'s score now.'),
}).describe('The box that would win the period being played if it ended now.');
export type SquaresLiveBoxDto = z.infer<typeof SquaresLiveBoxDtoSchema>;

export const SquaresEntryDtoSchema = z.object({
  contestEntryId: z.uuid(),
  entryName: z.string(),
  squadId: z.uuid().describe('The team the entry belongs to.'),
  boxCount: z.number().int().min(0).describe('How many boxes the entry holds.'),
  claimRefusal: z.enum([SQUARES_CLAIMING_CLOSED, SQUARES_BOX_LIMIT_REACHED]).nullable().describe('Why claimSquaresBox would refuse this entry another empty box now, as the code it would refuse with: claiming is closed (`claimsOpen` false), or the entry holds every box the contest lets one entry have (`maxSquaresPerEntry`). Null while it can claim one. The same for every viewer. A client offers an entry\'s empty boxes only when this is null. Don\'t use for: whether this viewer may claim for the entry (`ContestDetailDto.myEntryIds`, and `canManage` for any entry), or whether a held box can be cleared (`claimsOpen`).'),
  displayPosition: z.string().nullable().describe('Its settled place, "T1" when shared; null until the contest is Final.'),
}).describe('One entry of the contest with its boxes and wins.');
export type SquaresEntryDto = z.infer<typeof SquaresEntryDtoSchema>;

export const SquaresBoardResponseSchema = z.object({
  contestId: z.uuid(),
  contestStatus: z.enum(ContestStatus),
  maxSquaresPerEntry: z.number().int().min(1).max(SQUARES_RULES_LIMITS.maxSquaresPerEntryMax).describe('How many boxes one entry may claim.'),
  gridSize: z.number().int().min(1).describe('How many rows the grid has, and how many columns: one for each last digit. A client draws the grid from it.'),
  periods: SlotPeriodsDtoSchema.describe('The periods the game is played in, its slot\'s (four quarters, or two halves in men\'s college basketball): a scoring moment ends each period, the last being the final score.'),
  scoringMoments: z.array(z.object({
    periodNumber: z.number().int().min(1).describe('The period the moment ends.'),
    isFinal: z.boolean().describe('Whether the moment is the final score, overtime included, rather than a period\'s end.'),
  })).describe('Every scoring moment of the game in order, played or not: one per period, each saying whether it is the final one. A client tags a period (a winner\'s, the live box\'s) by its row here and never compares it with `periods.count`.'),
  game: SportEventRoundMatchGameDtoSchema.describe('The Game the contest is played on: its kickoff, its status and its score. Its match\'s other Games are not sent.'),
  scoreLines: SquaresScoreLinesDtoSchema.describe('The Game\'s score by period, computed from its period scores.'),
  liveBox: SquaresLiveBoxDtoSchema.nullable().describe('The box winning the period being played by the score now; null unless the digits are drawn and the Game is live with a score.'),
  rowTeamName: z.string().nullable().describe('Side 1\'s team, down the side; null until it is known.'),
  columnTeamName: z.string().nullable().describe('Side 2\'s team, across the top; null until it is known.'),
  claimsOpen: z.boolean().describe('Whether boxes can be claimed and cleared now: the contest is OPEN, its digits are not drawn and the game has not kicked off.'),
  drawOpen: z.boolean().describe('Whether the digits can be drawn now: not drawn yet, the contest OPEN or live, and the first period\'s score not in.'),
  boxes: z.array(SquaresBoxDtoSchema).describe('Every claimed box, by row then column.'),
  digits: SquaresDigitsDtoSchema.nullable().describe('The digits; null until they are drawn.'),
  winners: z.array(SquaresWinnerDtoSchema).describe('Each scoring moment\'s winning box so far, by period: empty until the digits are drawn. Frozen once the contest is Final.'),
  entries: z.array(SquaresEntryDtoSchema).describe('The contest\'s entries, by place once Final, else by name.'),
  claimOpensOnEntryId: z.uuid().nullable().describe('The entry the viewer claims boxes for until they choose another: their own team\'s first entry in the contest; with none, the first of `entries` for a commissioner of the league or a root admin, who may claim for any; else null.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read the board again, always after `answeredAt`: 30 seconds on while boxes can be claimed or cleared by others (the contest is OPEN and the digits are not drawn) and while the contest is live, sooner when the game\'s lock or start comes first, and that lock or start once the digits of an open contest are drawn. Null once the contest is Final: read no more on a timer.'),
}).describe('A squares contest\'s grid.');
export type SquaresBoardResponse = z.infer<typeof SquaresBoardResponseSchema>;

export const ClaimSquaresBoxRequestSchema = z.object({
  contestEntryId: z.uuid().describe('The entry the box is claimed for: the caller\'s own, or any entry when the caller is the commissioner.'),
}).describe('Claim one box of the grid.');
export type ClaimSquaresBoxRequest = z.infer<typeof ClaimSquaresBoxRequestSchema>;

registerSchema('SquaresBoxDto', SquaresBoxDtoSchema);
registerSchema('SquaresDigitsDto', SquaresDigitsDtoSchema);
registerSchema('SquaresWinnerDto', SquaresWinnerDtoSchema);
registerSchema('SquaresScoreLineDto', SquaresScoreLineDtoSchema);
registerSchema('SquaresScoreLinesDto', SquaresScoreLinesDtoSchema);
registerSchema('SquaresLiveBoxDto', SquaresLiveBoxDtoSchema);
registerSchema('SquaresEntryDto', SquaresEntryDtoSchema);
registerSchema('SquaresBoardResponse', SquaresBoardResponseSchema);
registerSchema('ClaimSquaresBoxRequest', ClaimSquaresBoxRequestSchema);

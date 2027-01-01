/**
 * Selection DTOs — request/response schemas for the selection endpoints.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { ContestEntryStatus, PicksSubmitRefusal, SelectionStatus, ContestType, SportEventParticipantStatus, ParticipantPickRefusal } from '@poolmaster/contract';
import { RosterContestTypes } from '../domain/contest-validity';
import { ContestTiebreakerDtoSchema } from './contest-tiebreaker.dto';
import { ContestEntryNameSchema } from './contests.dto';

// --- Requests ---

export const SubmitContestEntryRequestSchema = z.object({
  entryName: ContestEntryNameSchema.optional().describe('The entry\'s new name, saved with the submit. Omitted leaves it as it is. Refused with 409 CONTEST_ENTRY_NAME_DUPLICATE when another of the team\'s entries in the contest has it, and 409 CONTEST_ENTRY_LOCKED once the contest\'s entries have closed, even where the picks can still be submitted.'),
  tiebreakerValue: z.number().int().nullable().optional().describe('The tiebreaker guess, of what the contest\'s `tiebreaker` names, saved with the submit: the submit is judged with it. Omitted or null leaves it as it is; a submit never clears it. An entry with none saved must send one where the contest has a tiebreaker: 409 CONTEST_TIEBREAKER_MISSING. Refused with 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with none, 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside its range, and 409 CONTEST_ENTRY_LOCKED once it can no longer change.'),
}).describe('What a submit saves beside the picks already saved: the entry\'s name and tiebreaker, both optional. The same for every contest type.');
export type SubmitContestEntryRequest = z.infer<typeof SubmitContestEntryRequestSchema>;

export const SelectionStateQuerySchema = z.object({
  entryId: z.string().optional().describe('Specific contest entry to view within roster-based selection flows.'),
  sportEventId: z.uuid().optional().describe('The contest event whose picks to show (#713). Defaults to the contest\'s next event that has not started, else its last event.'),
}).describe('Optional query parameters for loading selection state.');
export type SelectionStateQuery = z.infer<typeof SelectionStateQuerySchema>;

export const SelectionPickParamsSchema = z.object({
  contestId: z.string().describe('The contest.'),
  entryId: z.string().describe('The entry whose pick changes.'),
  sportEventParticipantId: z.string().describe('The field row picked or unpicked: the event\'s participant, not the canonical one.'),
}).describe('One pick of one entry (#1259).');
export type SelectionPickParams = z.infer<typeof SelectionPickParamsSchema>;

// --- Response Sub-schemas ---

export const PickHistoryDtoSchema = z.object({
  pickNumber: z.number(),
  round: z.number(),
  pickInRound: z.number(),
  entryId: z.string(),
  entryName: z.string(),
  participantId: z.string().nullable(),
  participantName: z.string().nullable(),
  price: z.number().optional().describe('The pick\'s salary in whole dollars, sent only in a budget contest (#3450); absent in a tiered or drawn one.'),
  tierId: z.string().optional(),
  tierName: z.string().optional(),
  autoPicked: z.boolean(),
  isSkipped: z.boolean().optional(),
  pickedAt: z.iso.datetime().describe('When the pick was made or skipped.'),
}).describe('Historical pick row shown in selection-room history.');
export type PickHistoryDto = z.infer<typeof PickHistoryDtoSchema>;

export const SelectionEntryDtoSchema = z.object({
  id: z.string().describe('Entry identifier.'),
  userId: z.string().describe('User that owns the entry.'),
  name: z.string().describe('Entry display name.'),
  status: z.enum(ContestEntryStatus).describe('The entry\'s status in the shown event (#713): DRAFT until the owner submits a complete lineup for it; SUBMITTED once they have. A pick change that leaves the lineup short sends it back to DRAFT (#481).'),
}).describe('Entry summary shown in the selection room.');
export type SelectionEntryDto = z.infer<typeof SelectionEntryDtoSchema>;

export const SelectionParticipantDtoSchema = z.object({
  sportEventParticipantId: z.string(),
  participantId: z.string(),
  participantName: z.string(),
  status: z.enum(SportEventParticipantStatus).describe('The field row\'s status in the event: ACTIVE, or WITHDRAWN, ELIMINATED or DISQUALIFIED once it is out.'),
  price: z.number().nullable().optional().describe('The golfer\'s salary in whole dollars, sent only in a budget contest or setup (#3450); absent in a tiered or drawn one, where salary means nothing.'),
  ranking: z.number().nullable().optional(),
  seedNumber: z.number().int().nullable().describe('The bracket seed, 1 the best, shown in the selection room for a knockout event; null where the event seeds nobody.'),
  orderIndex: z.number().nullable().optional(),
  isAvailable: z.boolean(),
  isSelected: z.boolean().optional().describe('Whether the currently selected entry has this participant selected.'),
  pickRefusal: z.enum(ParticipantPickRefusal).nullable().describe('Why this participant cannot be picked now: every reason that is about the participant, by the rule `selectContestPick` refuses by (but for one in no tier, whom the room never lists). WITHDRAWN, ELIMINATED or DISQUALIFIED once out of the event (PARTICIPANT_UNAVAILABLE); NO_PRICE in a budget contest with no price to spend (PRICE_MISSING). Null means nothing about this participant stops the pick, and on a row the shown entry holds, which can always be given back. Whether the entry takes picks at all, and whether its roster is full, is said on the room, not here.'),
}).describe('Selectable participant row used by roster-based entry builders.');
export type SelectionParticipantDto = z.infer<typeof SelectionParticipantDtoSchema>;

export const SelectionGroupDtoSchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  groupNumber: z.number(),
  picksFromGroup: z.number(),
  selectedParticipantIds: z.array(z.string()).describe('Selections currently saved on the selected entry for this group.'),
  participants: z.array(SelectionParticipantDtoSchema).describe('Selectable participants shown inside the group.'),
}).describe('Contest-specific selection group used by tiered or budget-style entry builders.');
export type SelectionGroupDto = z.infer<typeof SelectionGroupDtoSchema>;

export const SelectionBudgetLineupSummaryDtoSchema = z.object({
  contestType: z.literal(ContestType.BUDGET_PICK),
  salaryCap: z.number().describe('Whole dollars the entry\'s picks may cost at most: its event\'s cap.'),
  spent: z.number().describe('What the entry\'s picks cost, in dollars, summed in cents.'),
  remaining: z.number().describe('Cap minus spent; negative while the entry is over budget.'),
  isOverBudget: z.boolean().describe('Whether the picks cost more than the cap. Picks are still allowed; submitting is refused with 409 ENTRY_OVER_BUDGET.'),
  openSlots: z.number().int().describe('Roster places the entry has yet to fill.'),
  cheapestFill: z.number().nullable().describe('What the cheapest available golfers not on the entry would cost to fill its open places; null when the field cannot fill them. For a warning only, never a block.'),
}).describe('Budget contest: the viewed entry\'s spend against the salary cap (#93).');
export type SelectionBudgetLineupSummaryDto = z.infer<typeof SelectionBudgetLineupSummaryDtoSchema>;

// --- Responses ---

export const SelectionStateResponseSchema = z.object({
  contestId: z.string(),
  contestName: z.string(),
  sportEventId: z.string().describe('The contest event the room shows (#713): its field, its picks, and each entry\'s status in it.'),
  acceptsPicks: z.boolean().describe('Whether this event\'s picks can still change: the contest is open or live, it has not been drawn, and the event has not started.'),
  contestType: z.enum(RosterContestTypes).describe('The contest\'s type, always a roster type: the room serves roster contests only (#716, #3370).'),
  drawnAt: z.iso.datetime().nullable().describe('When a random-draw contest\'s draw dealt its picks, closing its entries and revealing every entry\'s picks. Null until then, and always for other contest types.'),
  drawOpen: z.boolean().describe('Whether a random-draw contest\'s draw can run now, the rule runContestDraw enforces: not drawn yet, the contest OPEN, its event not started, and at least one entry. False for other contest types. A client offers Run draw from this and works out no rule of its own; a field too small to deal every entry is refused only when the draw runs.'),
  rosterSize: z.number(),
  status: z.enum([
    SelectionStatus.PENDING,
    SelectionStatus.LIVE,
    SelectionStatus.PAUSED,
    SelectionStatus.COMPLETE,
  ]),
  myEntryId: z.string().nullable(),
  entries: z.array(SelectionEntryDtoSchema).describe('The entries the viewer may know of: until the event\'s picks are revealed, their own team\'s and the others that have entered, never another team\'s draft; every entry after.'),
  pickHistories: z.array(PickHistoryDtoSchema),
  selectedEntryId: z.string().nullable().optional(),
  askedEntryHidden: z.boolean().describe('Whether the entry asked for (`entryId`) is one whose picks the viewer may not see in this event (#3133): another team\'s, while the event\'s picks are still hidden, or no entry of the contest. The room then answers the viewer\'s own entry (`selectedEntryId`) instead. False when no entry is asked for. A client shows the asked entry\'s picks as hidden on this answer alone, never by comparing `selectedEntryId` with the entry it asked for.'),
  selectedEntryName: z.string().nullable().optional(),
  submitRefusal: z.enum(PicksSubmitRefusal).nullable().describe('Why the caller cannot submit the viewed entry\'s picks now, by the rules submitContestEntry refuses by; null when they can (#4364). The first that applies: PICKS_CLOSED (the picks take no changes: another team\'s entry, no entry viewed, a contest that is not picking, an inactive league, a dealt draw, or a passed lock), ALREADY_SUBMITTED (nothing is left to submit; a second submit is not refused, and saves only a name or tiebreaker it carries), PICKS_INCOMPLETE (a roster place or a tier still owed a pick, or a draw that has not dealt yet), OVER_BUDGET. It says nothing of the tiebreaker, which the submit itself can carry: where `tiebreaker` is set and `tiebreakerValue` is null, the submit must send one.'),
  tiebreakerValue: z.number().nullable().optional(),
  tiebreaker: ContestTiebreakerDtoSchema.nullable().describe('The contest\'s tiebreaker (#368): what the viewed entry guesses and the range a save takes; null when the contest has none, and its entries guess nothing.'),
  selectionGroups: z.array(SelectionGroupDtoSchema).optional(),
  isComplete: z.boolean().describe('Whether every entry in `entries` holds a full roster; false when it lists none.'),
  lineupSummary: SelectionBudgetLineupSummaryDtoSchema.nullable().optional().describe('The viewed entry\'s lineup summary: its spend against the cap. Null when there is no viewed entry, and for every contest with no budget (a tiered contest or a draw), so a client shows a budget line when this is set and never asks for the contest type.'),
}).describe('Selection-state response.');
export type SelectionStateResponse = z.infer<typeof SelectionStateResponseSchema>;

export const SelectionPickResponseSchema = z.object({
  contestId: z.string(),
  entryId: z.string().describe('The entry whose pick changed.'),
  sportEventId: z.string().describe('The contest event the pick is in: the event of the field row it names (#713).'),
  entryStatus: z.enum(ContestEntryStatus).describe('The entry\'s status in the event after the change: a change that leaves a submitted lineup short, or over a budget contest\'s cap, sends it back to DRAFT.'),
  returnedToDraft: z.boolean().describe('Whether this change sent the entry\'s submitted lineup back to DRAFT. The server decides it where it makes the change; a client tells the member from this, and never compares the status before and after.'),
  submitRefusal: z.enum(PicksSubmitRefusal).nullable().describe('Why the entry\'s picks cannot be submitted after the change, as the room\'s own `submitRefusal` answers it; null when they can (#4364).'),
  picks: z.array(PickHistoryDtoSchema).describe('Every one of the entry\'s picks in the event after the change, oldest first: the room replaces the entry\'s picks with these, which also puts right a full-tier swap it guessed differently.'),
  lineupSummary: SelectionBudgetLineupSummaryDtoSchema.nullable().describe('The entry\'s lineup summary after the change: only budget contests carry one, null otherwise.'),
}).describe('What one pick change left on the entry (#1259): only what changed, for the room to merge into what it shows. Never the whole room.');
export type SelectionPickResponse = z.infer<typeof SelectionPickResponseSchema>;

registerSchema('SubmitContestEntryRequest', SubmitContestEntryRequestSchema);
registerSchema('SelectionStateQuery', SelectionStateQuerySchema);
registerSchema('SelectionBudgetLineupSummaryDto', SelectionBudgetLineupSummaryDtoSchema);
registerSchema('SelectionStateResponse', SelectionStateResponseSchema);
registerSchema('SelectionPickResponse', SelectionPickResponseSchema);

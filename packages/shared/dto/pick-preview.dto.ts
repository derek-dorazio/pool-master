/**
 * Pick preview DTOs (#1612): the member pick screen for a contest setup that is not saved yet,
 * built from the setup's rules and the picks the commissioner taps to try it. Nothing is stored.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import {
  BracketContestRulesSchema,
  BudgetContestRulesSchema,
  PickEmContestRulesSchema,
  SurvivorContestRulesSchema,
  TieredContestRulesSchema,
} from '../domain/contest-rules';
import { ContestEntryMethod, GamePickBasis, PickEmMode, ContestType, SeriesFormat } from '@poolmaster/contract';
import { SelectionBudgetLineupSummaryDtoSchema, SelectionGroupDtoSchema } from './selections.dto';
import { GamePickDtoSchema, GamePickGameDtoSchema, GamePicksBracketDtoSchema, GamePickWriteSchema, GamePicksSlateDtoSchema } from './predictions.dto';
import { PICK_PREVIEW_PICKS_MAX } from '../domain/pick-preview';


// --- Roster setups: tiered and budget ---

export const RosterPickPreviewRequestSchema = z.object({
  sportEventId: z.uuid().describe('The event the setup is for: its field, tiers and prices are the ones shown.'),
  rules: z.discriminatedUnion('contestType', [TieredContestRulesSchema, BudgetContestRulesSchema])
    .describe('The setup\'s rules as the form holds them now, unsaved: a tiered or a budget setup.'),
  sportEventParticipantIds: z.array(z.uuid()).max(PICK_PREVIEW_PICKS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'Each golfer is picked at most once.' })
    .describe('The trial picks that stand, in the order they were made: the last answer\'s `sportEventParticipantIds`. Empty for the screen as a member first sees it.'),
  change: z.uuid().optional().describe('The field row just tapped, taken on `sportEventParticipantIds` as a pick change is taken on an entry\'s: a row already picked is dropped; any other is added by the setup\'s own rule (a full tier swaps its newest pick, a full budget roster takes no one new, a row that cannot be picked changes nothing). The answer holds the picks that stand after it.'),
}).describe('Request payload for previewing a roster setup\'s pick screen.');
export type RosterPickPreviewRequest = z.infer<typeof RosterPickPreviewRequestSchema>;

export const RosterPickPreviewResponseSchema = z.object({
  sportEventId: z.uuid(),
  contestType: z.enum([ContestType.TIERED, ContestType.BUDGET_PICK]),
  rosterSize: z.number().int().describe('How many picks an entry makes under these rules: the tiers used times picks per tier, or the budget roster.'),
  selectionGroups: z.array(SelectionGroupDtoSchema).describe('The field as members pick from it: one group per tier, or the whole field dearest first in a budget setup. The trial picks are marked selected.'),
  sportEventParticipantIds: z.array(z.uuid()).describe('The trial picks that stand after `change`, in the order they were made. A client sends them back with its next tap and works no lineup out itself.'),
  pickCount: z.number().int().describe('How many of the trial picks are in the event\'s field.'),
  isComplete: z.boolean().describe('Whether the trial picks make a lineup an entry could submit: the full roster, each tier\'s picks, and in a budget setup within the salary cap.'),
  lineupSummary: SelectionBudgetLineupSummaryDtoSchema.nullable().describe('A budget setup\'s spend of the trial picks against the event\'s salary cap; null in a tiered setup.'),
}).describe('A roster setup\'s pick screen as members would see it, with the trial picks on it. Nothing is saved.');
export type RosterPickPreviewResponse = z.infer<typeof RosterPickPreviewResponseSchema>;

// --- Game setups: pick'em, bracket and survivor ---

export const GamePickPreviewRequestSchema = z.object({
  sportEventId: z.uuid().describe('The event the setup is for: its games and lines are the ones shown.'),
  rules: z.discriminatedUnion('contestType', [
    PickEmContestRulesSchema,
    // Last, with bracket, as in every rules union: see the note above `ContestRules`.
    SurvivorContestRulesSchema,
    BracketContestRulesSchema,
  ]).describe('The setup\'s rules as the form holds them now, unsaved: a pick\'em, bracket or survivor setup.'),
  picks: z.array(GamePickWriteSchema).max(PICK_PREVIEW_PICKS_MAX)
    .refine((picks) => new Set(picks.map((pick) => pick.sportEventRoundMatchId)).size === picks.length, {
      error: 'Each game is picked at most once.',
    })
    .describe('The trial picks that stand, one per game: the last answer\'s. An omitted `confidence` is none. Empty for the screen as a member first sees it.'),
  change: GamePickWriteSchema.optional().describe('The pick just tapped, taken on `picks` as a save takes one on an entry\'s: it replaces the game\'s pick, or a survivor week\'s one pick, keeps the confidence value it is not sent with (a first pick on a game takes the highest one free), and exchanges one another pick holds. The answer\'s games hold the picks that stand after it.'),
  pickBasis: z.enum(GamePickBasis).optional()
    .describe('A pick\'em setup\'s pick basis, from its template\'s scoring settings (#2018): against the spread shows each game\'s line. Left out for straight up, and for a bracket or survivor setup, whose picks are always straight up.'),
}).refine((request) => request.pickBasis !== GamePickBasis.AGAINST_THE_SPREAD || request.rules.contestType === ContestType.PICK_EM, {
  error: 'Only a pick\'em setup is scored against the spread.',
  path: ['pickBasis'],
}).describe('Request payload for previewing a game setup\'s pick screen.');
export type GamePickPreviewRequest = z.infer<typeof GamePickPreviewRequestSchema>;

export const GamePickPreviewPickDtoSchema = GamePickDtoSchema.omit({ pickedAt: true })
  .describe('A trial pick on one game, as it stands under the setup\'s rules: a pick of the pick screen with no pick time. It is never scored, so `outcome`, `points` and `survivorOutcome` are null.');
export type GamePickPreviewPickDto = z.infer<typeof GamePickPreviewPickDtoSchema>;

export const GamePickPreviewGameDtoSchema = GamePickGameDtoSchema.omit({ pick: true }).extend({
  locked: z.boolean().describe('Whether the game\'s pick would already be closed once the contest opens: its lock (`locksAt`) has passed or it has none yet.'),
  pick: GamePickPreviewPickDtoSchema.nullable().describe('The trial pick on the game; null when there is none, or it no longer stands (in a bracket, a later pick whose team an earlier trial pick knocked out).'),
}).describe('One game of the event with the trial pick on it.');
export type GamePickPreviewGameDto = z.infer<typeof GamePickPreviewGameDtoSchema>;

export const GamePickPreviewResponseSchema = z.object({
  sportEventId: z.uuid(),
  contestType: z.enum([ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR]),
  entryMethod: z.enum(ContestEntryMethod).describe('How an entry of the setup is made, from its contest type\'s definition (#4419): a whole bracket, or picks on a week\'s games.'),
  ownEntry: z.boolean().describe('Always true: the trial picks are the caller\'s own, so the pick screen draws them as an entry\'s.'),
  onePickPerRound: z.boolean().describe('Whether an entry makes one pick a round (a survivor\'s week) rather than one per game, from its contest type\'s definition (#4419).'),
  mode: z.enum(PickEmMode).nullable().describe('A pick\'em setup\'s mode; null in a bracket or survivor setup.'),
  againstTheSpread: z.boolean().describe('Whether picks would be scored against each game\'s spread. Only a pick\'em setup can be.'),
  slate: GamePicksSlateDtoSchema.nullable().describe('A ranked pick\'em setup\'s slate (#2165) on the event\'s week as it stands; null for every other setup. A trial pick outside it is dropped.'),
  pickedCount: z.number().int().describe('How many games hold a trial pick that stands.'),
  gameCount: z.number().int(),
  confidenceCount: z.number().int().nullable().describe('A confidence setup\'s values run 1 to this (#2674): the week\'s covered games, a postponed one included. Null outside a confidence pool.'),
  confidenceValues: z.array(z.number().int().min(1)).describe('The confidence values a pick may carry, largest first (#2629): 1 to `confidenceCount` in a confidence pool, each used once. Empty where picks carry none. A client offers these and holds no range of its own.'),
  bracket: GamePicksBracketDtoSchema.nullable().describe('The round a bracket is on and the champion the trial picks make (#4389), never out in a preview, whose picks show no outcome; null in the other pools.'),
  tiebreakerMatchId: z.uuid().nullable().describe('The game an entry\'s tiebreaker would guess the total points of: a bracket\'s final, a pick\'em week\'s last game. Null where there is none.'),
  tiebreakerSeriesFormat: z.enum(SeriesFormat).nullable().describe('How the match the tiebreaker guesses is won (#4622), which says what the guess is measured against: SINGLE_GAME the game\'s combined score, BEST_OF that of the last game played of the series, AGGREGATE that of every leg together. Null where there is no tiebreaker game.'),
  games: z.array(GamePickPreviewGameDtoSchema).describe('The games an entry would pick, in the order its pick screen lists them (#3140): a bracket by round then match, a pick\'em or survivor week by kickoff, then round and match. A client keeps this order. Cancelled games are left out.'),
}).describe('A game setup\'s pick screen as members would see it, with the trial picks on it, in the fields a pick screen reads of an entry\'s (`getGamePicks`). Nothing is saved.');
export type GamePickPreviewResponse = z.infer<typeof GamePickPreviewResponseSchema>;

registerSchema('RosterPickPreviewRequest', RosterPickPreviewRequestSchema);
registerSchema('RosterPickPreviewResponse', RosterPickPreviewResponseSchema);
registerSchema('GamePickPreviewRequest', GamePickPreviewRequestSchema);
registerSchema('GamePickPreviewResponse', GamePickPreviewResponseSchema);

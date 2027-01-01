/**
 * What each contest type is, as the API returns it (#4419): the `ContestTypeDefinition` domain
 * object, field for field. Codes and yes-or-no facts only: no words a member reads, which are
 * display strings keyed by the contest type.
 */
import { z } from 'zod';
import { ContestBoard, ContestEntryMethod, ContestFormat, ContestType, EnteredBy, PickPreviewRefusal, TierSetKind } from '@poolmaster/contract';
import { listResponse, oneShapeSchema } from './summary-detail';

const ContestTypeDefinitionDtoSchema = oneShapeSchema('ContestTypeDefinitionDto', {
  code: z.enum(ContestType).describe('Which contest type this is: the value a contest\'s and a setup\'s `contestType` holds.'),
  description: z.string().describe('What the type is, in English, for agents and root admins. Not shown to members: their words are display strings keyed by `code`.'),
  contestFormat: z.enum(ContestFormat).describe('The contest format the type plays: a roster type picks field members, a prediction type picks the winners of games, squares claims boxes on one game. The same value a contest of the type sends as `contestFormat`.'),
  board: z.enum(ContestBoard).describe('What a contest of the type has as its board: the leaderboard of that kind, or the squares grid. The same value a contest of the type sends as `board`.'),
  entryMethod: z.enum(ContestEntryMethod).describe('How an entry of the type is made: a lineup, game picks, a bracket or boxes. The same value `getContest` sends as `entryMethod`.'),
  membersPick: z.boolean().describe('Whether the type\'s members choose their own picks: false for a random draw, whose draw deals them.'),
  enteredBy: z.enum(EnteredBy).describe('What makes a team entered in a contest of the type while it takes entries: submitting an entry, holding a box, or joining.'),
  picksPlayers: z.boolean().describe('Whether the type\'s entries pick players rather than the event\'s own competitors: true for a Clutch Card.'),
  tierSetKind: z.enum(TierSetKind).nullable().describe('Which of a slot\'s sets of tiers and prices the type picks from: the field\'s or the players\'. Null for a type that reads neither tiers nor prices.'),
  onePickPerRound: z.boolean().describe('Whether an entry makes one pick a round (a survivor\'s week) rather than one per game, so a new pick replaces the round\'s other one.'),
  allowsSeasonCoverage: z.boolean().describe('Whether a setup of the type may cover a whole Season, every listed slot across its competitions.'),
  coversOneEvent: z.boolean().describe('Whether a contest of the type covers exactly one event, so its events never change.'),
  picksSlotBySlot: z.boolean().describe('Whether the type\'s entries pick and submit each covered slot on its own (a week at a time) rather than once for the whole contest.'),
  needsGameChosen: z.boolean().describe('Whether a contest of the type is played on one game its commissioner chooses as they create it: true for squares.'),
  hasAutomaticDraw: z.boolean().describe('Whether a contest of the type is drawn by the app at its lock when its commissioner has not drawn it: a squares board\'s numbers, a Sweepstakes\' deal.'),
  drawsWhenFull: z.boolean().describe('Whether a contest of the type is drawn as soon as it is full, before its lock: true for squares, once every box is claimed.'),
  fixedEntryLimit: z.number().int().nullable().describe('The entries-per-team limit the type fixes; null where the commissioner sets it.'),
  neverPreviewedReason: z.enum(PickPreviewRefusal).nullable().describe('Why a setup of the type never has a pick preview, whatever its event holds; null for a type whose picks can be previewed. Whether one can be previewed now is the setup\'s own `previewRefusal`.'),
  rosterSizeMin: z.number().int().nullable().describe('The rules limit: the fewest field members a roster may hold; null for a type with no such limit.'),
  rosterSizeMax: z.number().int().nullable().describe('The rules limit: the most field members a roster may hold; null for a type with no roster size rule.'),
  picksPerEntryMax: z.number().int().nullable().describe('The rules limit: the most field members a draw deals one entry; null for a type with no such rule.'),
  maxSquaresPerEntryMax: z.number().int().nullable().describe('The rules limit: the most boxes one entry may hold; null for a type with no such rule.'),
  livesMax: z.number().int().nullable().describe('The rules limit: the most lives an entry may have; null for a type with no lives.'),
}, {}, {
  what: 'What a contest type is',
  holds: 'its code, its description for agents and root admins, and every fact that is true of the type itself for every sport league: its format, its board, how an entry is made and entered, what it picks from, what it may cover and its rules\' limits',
});
export type ContestTypeDefinitionDto = z.infer<typeof ContestTypeDefinitionDtoSchema>;

export const ContestTypeDefinitionListResponseSchema = listResponse('ContestTypeDefinitionListResponse', 'contestTypeDefinitions', ContestTypeDefinitionDtoSchema, {
  purpose: 'What each contest type is (level 1 of three: the type, then a sport league\'s setups of it, then one contest\'s own settings), for a signed-in screen or an agent that needs a type\'s facts without a contest in hand. Every contest type, in the contest types\' declared order. The facts are fixed between deployments and the same for every sport league.',
  detail: 'ONE_SHAPE',
  dontUseFor: [
    { what: 'the Contest types page, which shows each switched-on sport league\'s setups by type with their names and descriptions', use: 'getContestTypesCatalog' },
    { what: 'How to Play', use: 'getHowToPlayCatalog' },
    { what: 'what a contest can be made from on an event', use: 'listContestConfigTemplateChoices' },
    { what: 'one contest\'s board, format or entry method, which the contest itself sends', use: 'getContest' },
  ],
});
export type ContestTypeDefinitionListResponse = z.infer<typeof ContestTypeDefinitionListResponseSchema>;

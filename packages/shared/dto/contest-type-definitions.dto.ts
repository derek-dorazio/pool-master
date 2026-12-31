/**
 * What each contest type is, as the API returns it (#4419): the `ContestTypeDefinition` domain
 * object, field for field. Codes and yes-or-no facts only: no words a member reads, which are
 * display strings keyed by the contest type.
 */
import { z } from 'zod';
import { ContestBoard, ContestEntryMethod, ContestFormat, ContestType } from '@poolmaster/contract';
import { listResponse, oneShapeSchema } from './summary-detail';

export const ContestTypeDefinitionDtoSchema = oneShapeSchema('ContestTypeDefinitionDto', {
  code: z.enum(ContestType).describe('Which contest type this is: the value a contest\'s and a setup\'s `contestType` holds.'),
  description: z.string().describe('What the type is, in English, for agents and root admins. Not shown to members: their words are display strings keyed by `code`.'),
  contestFormat: z.enum(ContestFormat).describe('The contest format the type plays: a roster type picks field members, a prediction type picks the winners of games, squares claims boxes on one game. The same value a contest of the type sends as `contestFormat`.'),
  board: z.enum(ContestBoard).describe('What a contest of the type has as its board: the leaderboard of that kind, or the squares grid. The same value a contest of the type sends as `board`.'),
  entryMethod: z.enum(ContestEntryMethod).describe('How an entry of the type is made: a lineup, game picks, a bracket or boxes. The same value `getContest` sends as `entryMethod`.'),
}, {}, {
  what: 'What a contest type is',
  holds: 'its code, its description for agents and root admins, and every fact that is true of the type itself for every sport league: its format, its board and how an entry is made',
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

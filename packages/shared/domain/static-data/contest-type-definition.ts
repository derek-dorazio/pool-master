/**
 * Static data: the eight contest type definitions (#4419). What each contest type IS, one entry
 * per `ContestType`, loaded by the static adapter (`staticDefinitionReader`) and read through
 * `ContestTypeDefinitionReader`. Read `README.md` beside this file before changing it.
 *
 * - Belongs here: a fact that is true of a contest type itself and changes only with a
 *   deployment (its format, its board, how an entry is made).
 * - Does not belong here: anything a root admin, a commissioner or a feed can change while the
 *   app runs, or a fact about one sport league, template or contest. Those are table rows
 *   (`ContestConfigTemplate`, `ContestConfiguration`). Nor words a member reads (display strings).
 * - To add a contest type: add the member to `ContestType`, and the compiler asks for its entry
 *   here with every fact. To add a fact: add the field to `ContestTypeDefinition`, and the
 *   compiler asks for it on every entry. No migration either way.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`); everything else reads a definition off
 * what carries it (`contest.typeDefinition`) or asks the reader, and may `import type` this
 * file to derive a compile-time type from the list with `typeof`.
 */
import { ContestBoard, ContestEntryMethod, ContestFormat, ContestType } from '@poolmaster/contract';
import type { ContestTypeDefinition } from '../contest-type-definition';

export const CONTEST_TYPE_DEFINITIONS = {
  [ContestType.TIERED]: {
    code: ContestType.TIERED,
    description: 'Each entry picks a lineup from the event\'s field, a set number from each tier of a tier set, and the lineup\'s counted scores are added up.',
    contestFormat: ContestFormat.ROSTER,
    board: ContestBoard.ROSTER,
    entryMethod: ContestEntryMethod.LINEUP,
  },
  [ContestType.BUDGET_PICK]: {
    code: ContestType.BUDGET_PICK,
    description: 'Each entry picks a lineup from the event\'s field under a budget, every field member having a price, and the lineup\'s counted scores are added up.',
    contestFormat: ContestFormat.ROSTER,
    board: ContestBoard.ROSTER,
    entryMethod: ContestEntryMethod.LINEUP,
  },
  [ContestType.RANDOM_DRAW]: {
    code: ContestType.RANDOM_DRAW,
    description: 'A sweepstake: members join, and a draw deals each entry its lineup from the field. Nobody chooses a pick.',
    contestFormat: ContestFormat.ROSTER,
    board: ContestBoard.ROSTER,
    entryMethod: ContestEntryMethod.LINEUP,
  },
  [ContestType.PICK_EM]: {
    code: ContestType.PICK_EM,
    description: 'Each entry picks the winner of every game of each covered week or round, and scores its right picks.',
    contestFormat: ContestFormat.PREDICTION,
    board: ContestBoard.PICK_EM,
    entryMethod: ContestEntryMethod.GAME_PICKS,
  },
  [ContestType.BRACKET]: {
    code: ContestType.BRACKET,
    description: 'Each entry picks the winner of every game of a knockout before it starts, through to the final, a later pick being a team it picked to get there.',
    contestFormat: ContestFormat.PREDICTION,
    board: ContestBoard.BRACKET,
    entryMethod: ContestEntryMethod.BRACKET,
  },
  [ContestType.SURVIVOR]: {
    code: ContestType.SURVIVOR,
    description: 'Each entry picks one team to win each week, each team once, and is out when its lives run out. The last entries standing win.',
    contestFormat: ContestFormat.PREDICTION,
    board: ContestBoard.SURVIVOR,
    entryMethod: ContestEntryMethod.GAME_PICKS,
  },
  [ContestType.SQUARES]: {
    code: ContestType.SQUARES,
    description: 'Teams claim boxes of a ten by ten grid on one game. A draw gives the rows and columns their digits, and a box wins when the score\'s last digits match it.',
    contestFormat: ContestFormat.SQUARES,
    board: ContestBoard.SQUARES,
    entryMethod: ContestEntryMethod.BOXES,
  },
  [ContestType.CLUTCH_CARD]: {
    code: ContestType.CLUTCH_CARD,
    description: 'Each entry picks a lineup of players, a set number from each tier of a player tier set, and scores what those players do in the covered games.',
    contestFormat: ContestFormat.ROSTER,
    board: ContestBoard.ROSTER,
    entryMethod: ContestEntryMethod.LINEUP,
  },
} as const satisfies Record<ContestType, ContestTypeDefinition>;

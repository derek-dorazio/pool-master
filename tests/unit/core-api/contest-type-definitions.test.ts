import { expect } from '@jest/globals';
import {
  ContestBoard,
  ContestEntryMethod,
  ContestFormat,
  ContestType,
  LeaderboardKind,
  LineupValue, PickWindow,
  TiebreakerKind,
  isPredictionContestType,
  isRosterContestType,
  type ContestTypeDefinition,
  type PredictionContestType,
  type RosterContestType,
} from '@poolmaster/shared/domain';
import { ContestTypeOrder, compareByEnumOrder, explicitOrder } from '@poolmaster/contract';
import { ContestTypeDefinitionListResponseSchema } from '@poolmaster/shared/dto';
import { staticDefinitionReader } from '../../../packages/core-api/src/adapters/static-definition-reader';
import { toContestTypeDefinitionListResponse } from '../../../packages/core-api/src/mappers/contest-type-definitions.mapper';
import { createContestTypeDefinitionHandlers } from '../../../packages/core-api/src/modules/contest-type-definitions/handler';
import { ContestTypeDefinitionService } from '../../../packages/core-api/src/modules/contest-type-definitions/service';
import { contestTypeDefinitions } from '../../support/contest-type-definitions';

/** Every contest type, in the order the enum declares for itself. */
const IN_DECLARED_ORDER = Object.values(ContestType).sort(compareByEnumOrder(ContestTypeOrder));

/** One fact of every contest type's definition, by the type's code. */
function byType<Fact>(fact: (definition: ContestTypeDefinition) => Fact) {
  return Object.fromEntries(contestTypeDefinitions.allDefinitions().map((definition) => [definition.code, fact(definition)]));
}

/** The types whose definition says yes to one fact. */
function typesWith(fact: (definition: ContestTypeDefinition) => boolean): ContestType[] {
  return contestTypeDefinitions.allDefinitions().filter(fact).map((definition) => definition.code);
}

describe('the contest type definitions, read through their reader', () => {
  it('answers one definition for every contest type, in the contest types\' declared order', () => {
    expect(contestTypeDefinitions.allDefinitions().map((definition) => definition.code)).toEqual(IN_DECLARED_ORDER);
  });

  it('answers each contest type with the definition carrying that type\'s own code and a description', () => {
    for (const contestType of Object.values(ContestType)) {
      const definition = contestTypeDefinitions.definitionOf(contestType);
      expect(definition.code).toBe(contestType);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('answers the same definition object for a type every time, so a holder carries it by reference', () => {
    expect(contestTypeDefinitions.definitionOf(ContestType.BRACKET)).toBe(contestTypeDefinitions.definitionOf(ContestType.BRACKET));
    expect(contestTypeDefinitions.allDefinitions()).toContain(contestTypeDefinitions.definitionOf(ContestType.BRACKET));
  });

  it('makes tiered, budget, random draw and Clutch Card roster contests, bracket, pick\'em and survivor prediction contests, and squares a format of its own', () => {
    expect(byType((definition) => definition.contestFormat)).toEqual({
      [ContestType.TIERED]: ContestFormat.ROSTER,
      [ContestType.BUDGET_PICK]: ContestFormat.ROSTER,
      [ContestType.RANDOM_DRAW]: ContestFormat.ROSTER,
      [ContestType.CLUTCH_CARD]: ContestFormat.ROSTER,
      [ContestType.BRACKET]: ContestFormat.PREDICTION,
      [ContestType.PICK_EM]: ContestFormat.PREDICTION,
      [ContestType.SURVIVOR]: ContestFormat.PREDICTION,
      [ContestType.SQUARES]: ContestFormat.SQUARES,
    });
  });

  it('gives every lineup contest the lineup leaderboard, each prediction contest its own board, and squares its grid', () => {
    expect(byType((definition) => definition.board)).toEqual({
      [ContestType.TIERED]: ContestBoard.ROSTER,
      [ContestType.BUDGET_PICK]: ContestBoard.ROSTER,
      [ContestType.RANDOM_DRAW]: ContestBoard.ROSTER,
      [ContestType.CLUTCH_CARD]: ContestBoard.ROSTER,
      [ContestType.BRACKET]: ContestBoard.BRACKET,
      [ContestType.PICK_EM]: ContestBoard.PICK_EM,
      [ContestType.SURVIVOR]: ContestBoard.SURVIVOR,
      [ContestType.SQUARES]: ContestBoard.SQUARES,
    });
  });

  it('has a board for every kind of leaderboard under the same value, and one more, the squares grid', () => {
    expect(Object.values(ContestBoard)).toEqual([...Object.values(LeaderboardKind), ContestBoard.SQUARES]);
  });

  it('has pick\'em and survivor entries pick a slot\'s games, a bracket entry a whole bracket, a squares entry boxes, and every other a lineup', () => {
    expect(byType((definition) => definition.entryMethod)).toEqual({
      [ContestType.TIERED]: ContestEntryMethod.LINEUP,
      [ContestType.BUDGET_PICK]: ContestEntryMethod.LINEUP,
      [ContestType.RANDOM_DRAW]: ContestEntryMethod.LINEUP,
      [ContestType.CLUTCH_CARD]: ContestEntryMethod.LINEUP,
      [ContestType.BRACKET]: ContestEntryMethod.BRACKET,
      [ContestType.PICK_EM]: ContestEntryMethod.GAME_PICKS,
      [ContestType.SURVIVOR]: ContestEntryMethod.GAME_PICKS,
      [ContestType.SQUARES]: ContestEntryMethod.BOXES,
    });
  });

  it('has tiered and Clutch Card entries pick by tier and budget entries by price, while a Clutch Card shows no tier beside its picks', () => {
    const TIER = { picksBy: LineupValue.TIER, lineupValueShown: LineupValue.TIER };
    const NEITHER = { picksBy: null, lineupValueShown: null };
    expect(byType(({ picksBy, lineupValueShown }) => ({ picksBy, lineupValueShown }))).toEqual({
      [ContestType.TIERED]: TIER,
      [ContestType.BUDGET_PICK]: { picksBy: LineupValue.PRICE, lineupValueShown: LineupValue.PRICE },
      [ContestType.RANDOM_DRAW]: NEITHER,
      [ContestType.CLUTCH_CARD]: { ...TIER, lineupValueShown: null },
      [ContestType.BRACKET]: NEITHER,
      [ContestType.PICK_EM]: NEITHER,
      [ContestType.SURVIVOR]: NEITHER,
      [ContestType.SQUARES]: NEITHER,
    });
  });

  it('ranks a roster\'s ties by the winning score to par, a pick\'em\'s and a bracket\'s by a game\'s total points, and a survivor\'s and squares\' by none', () => {
    expect(byType((definition) => definition.tiebreakerKind)).toEqual({
      [ContestType.TIERED]: TiebreakerKind.WINNING_SCORE_TO_PAR,
      [ContestType.BUDGET_PICK]: TiebreakerKind.WINNING_SCORE_TO_PAR,
      [ContestType.RANDOM_DRAW]: TiebreakerKind.WINNING_SCORE_TO_PAR,
      [ContestType.CLUTCH_CARD]: TiebreakerKind.WINNING_SCORE_TO_PAR,
      [ContestType.BRACKET]: TiebreakerKind.GAME_TOTAL_POINTS,
      [ContestType.PICK_EM]: TiebreakerKind.GAME_TOTAL_POINTS,
      [ContestType.SURVIVOR]: null,
      [ContestType.SQUARES]: null,
    });
  });

  it('plays squares alone on one game and ranks the entries of every other type, so squares alone writes no finishes', () => {
    expect(typesWith((definition) => definition.playedOnOneGame)).toEqual([ContestType.SQUARES]);
    expect(typesWith((definition) => !definition.ranksEntries)).toEqual([ContestType.SQUARES]);
  });

  it('voids a pick on a postponed or moved game in pick\'em and survivor only, as a bracket\'s postponed game is still played', () => {
    expect(new Set(typesWith((definition) => definition.voidsPicksOfUnplayedGames))).toEqual(new Set([ContestType.PICK_EM, ContestType.SURVIVOR]));
  });

  it('closes each pick at its own game\'s start in pick\'em and survivor, closes every other type\'s picks together at the event\'s start, and gives squares, which has no picks, no window', () => {
    expect(new Set(typesWith((definition) => definition.pickWindow === PickWindow.UNTIL_MATCH_START))).toEqual(new Set([ContestType.PICK_EM, ContestType.SURVIVOR]));
    expect(typesWith((definition) => definition.pickWindow === null)).toEqual([ContestType.SQUARES]);
  });

  it('carries an entry\'s earlier weeks into this one in survivor only, as a pick\'em week stands alone', () => {
    expect(typesWith((definition) => definition.readsEarlierWeeks)).toEqual([ContestType.SURVIVOR]);
  });

  it('narrows a definition to a roster type or a prediction type by its format, and squares to neither', () => {
    const narrowed = contestTypeDefinitions.allDefinitions().map((definition) => {
      if (isRosterContestType(definition)) {
        // Compiles only while the guard narrows the definition's code to a roster type.
        const rosterType: RosterContestType = definition.code;
        return [rosterType, 'roster'];
      }
      if (isPredictionContestType(definition)) {
        const predictionType: PredictionContestType = definition.code;
        return [predictionType, 'prediction'];
      }
      return [definition.code, 'neither'];
    });

    expect(Object.fromEntries(narrowed)).toEqual({
      [ContestType.TIERED]: 'roster',
      [ContestType.BUDGET_PICK]: 'roster',
      [ContestType.RANDOM_DRAW]: 'roster',
      [ContestType.CLUTCH_CARD]: 'roster',
      [ContestType.BRACKET]: 'prediction',
      [ContestType.PICK_EM]: 'prediction',
      [ContestType.SURVIVOR]: 'prediction',
      [ContestType.SQUARES]: 'neither',
    });
  });
});

describe('staticDefinitionReader', () => {
  const Colour = { RED: 'RED', BLUE: 'BLUE' } as const;
  type Colour = typeof Colour[keyof typeof Colour];
  const DEFINITIONS = {
    // Written out of order on purpose: the reader answers in the order given, not the list's.
    BLUE: { code: Colour.BLUE, description: 'Blue', warm: false },
    RED: { code: Colour.RED, description: 'Red', warm: true },
  } as const;

  it('answers all definitions in the order it is given, whatever order the list is written in', () => {
    const reader = staticDefinitionReader<Colour, typeof DEFINITIONS[Colour]>(DEFINITIONS, explicitOrder({ RED: 0, BLUE: 1 }));

    expect(reader.allDefinitions().map((definition) => definition.code)).toEqual([Colour.RED, Colour.BLUE]);
  });

  it('answers a code with the list\'s own entry for it', () => {
    const reader = staticDefinitionReader<Colour, typeof DEFINITIONS[Colour]>(DEFINITIONS, explicitOrder({ RED: 0, BLUE: 1 }));

    expect(reader.definitionOf(Colour.BLUE)).toBe(DEFINITIONS.BLUE);
  });
});

describe('staticDefinitionReader over a set whose members have facts of their own', () => {
  const Notice = { SOON: 'SOON', DIGEST: 'DIGEST' } as const;
  type Notice = typeof Notice[keyof typeof Notice];
  type NoticeDefinition =
    | { readonly code: typeof Notice.SOON; readonly description: string; readonly daysBefore: number }
    | { readonly code: typeof Notice.DIGEST; readonly description: string; readonly weekdays: readonly number[] };
  const reader = staticDefinitionReader<Notice, NoticeDefinition>({
    SOON: { code: Notice.SOON, description: 'Soon', daysBefore: 10 },
    DIGEST: { code: Notice.DIGEST, description: 'Digest', weekdays: [1] },
  }, explicitOrder({ SOON: 0, DIGEST: 1 }));

  it('answers one member as its own type, so a fact only that member has is read without a check', () => {
    // Each line compiles only while `definitionOf` narrows to the member asked for.
    const daysBefore: number = reader.definitionOf(Notice.SOON).daysBefore;
    const weekdays: readonly number[] = reader.definitionOf(Notice.DIGEST).weekdays;

    expect([daysBefore, weekdays]).toEqual([10, [1]]);
  });

  it('answers all members as the union, read by the facts every member has', () => {
    expect(reader.allDefinitions().map((definition) => definition.description)).toEqual(['Soon', 'Digest']);
  });
});

describe('listContestTypeDefinitions', () => {
  it('returns every definition the reader answers, each fact by name, in the reader\'s order', () => {
    const handlers = createContestTypeDefinitionHandlers(new ContestTypeDefinitionService(contestTypeDefinitions));

    const body = handlers.listContestTypeDefinitions();

    expect(ContestTypeDefinitionListResponseSchema.safeParse(body).success).toBe(true);
    expect(body.contestTypeDefinitions.map((definition) => definition.code)).toEqual(IN_DECLARED_ORDER);
    const { rulesLimits, ...facts } = contestTypeDefinitions.definitionOf(ContestType.SURVIVOR);
    // The rules' limits are fields of the row itself, each null where the type has no such rule.
    expect(body.contestTypeDefinitions.find((definition) => definition.code === ContestType.SURVIVOR)).toEqual({ ...facts, ...rulesLimits });
  });

  it('returns only the facts the contract names, leaving out anything else a definition object holds', () => {
    const withExtra = { ...contestTypeDefinitions.definitionOf(ContestType.TIERED), notInTheContract: true };

    const [dto] = toContestTypeDefinitionListResponse([withExtra]).contestTypeDefinitions;

    expect(dto).not.toHaveProperty('notInTheContract');
  });
});

import type { AssertTrue } from '@poolmaster/contract';
import type { ContestTypeDefinition, ContestTypeRulesLimits } from '@poolmaster/shared/domain';
import type { ContestTypeDefinitionDto, ContestTypeDefinitionListResponse } from '@poolmaster/shared/dto';

/**
 * The read returns every fact the definition has (#4419): a field added to
 * `ContestTypeDefinition` fails the typecheck here until the DTO and the mapper below carry it. Each of its
 * `rulesLimits` is a field of its own, as a row of the API holds plain values.
 */
export type EveryDefinitionFactIsReturned = AssertTrue<Exclude<keyof ContestTypeDefinition, 'rulesLimits'> | keyof ContestTypeRulesLimits extends keyof ContestTypeDefinitionDto ? true : false>;

/** One contest type's definition as the API sends it: each field picked by name, never spread. */
function toContestTypeDefinitionDto(definition: ContestTypeDefinition): ContestTypeDefinitionDto {
  return {
    code: definition.code,
    description: definition.description,
    contestFormat: definition.contestFormat,
    board: definition.board,
    entryMethod: definition.entryMethod,
    membersPick: definition.membersPick,
    enteredBy: definition.enteredBy,
    picksPlayers: definition.picksPlayers,
    tierSetKind: definition.tierSetKind,
    picksBy: definition.picksBy,
    lineupValueShown: definition.lineupValueShown,
    tiebreakerKind: definition.tiebreakerKind,
    ranksEntries: definition.ranksEntries,
    voidsPicksOfUnplayedGames: definition.voidsPicksOfUnplayedGames,
    onePickPerRound: definition.onePickPerRound,
    pickWindow: definition.pickWindow,
    readsEarlierWeeks: definition.readsEarlierWeeks,
    allowsSeasonCoverage: definition.allowsSeasonCoverage,
    coversOneEvent: definition.coversOneEvent,
    picksSlotBySlot: definition.picksSlotBySlot,
    playedOnOneGame: definition.playedOnOneGame,
    hasAutomaticDraw: definition.hasAutomaticDraw,
    drawsWhenFull: definition.drawsWhenFull,
    fixedEntryLimit: definition.fixedEntryLimit,
    neverPreviewedReason: definition.neverPreviewedReason,
    rosterSizeMin: definition.rulesLimits.rosterSizeMin,
    rosterSizeMax: definition.rulesLimits.rosterSizeMax,
    picksPerEntryMax: definition.rulesLimits.picksPerEntryMax,
    maxSquaresPerEntryMax: definition.rulesLimits.maxSquaresPerEntryMax,
    livesMax: definition.rulesLimits.livesMax,
  };
}

/** `listContestTypeDefinitions`' answer: every definition, in the order it was read. */
export function toContestTypeDefinitionListResponse(definitions: readonly ContestTypeDefinition[]): ContestTypeDefinitionListResponse {
  return { contestTypeDefinitions: definitions.map(toContestTypeDefinitionDto) };
}

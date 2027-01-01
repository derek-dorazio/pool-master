import { expect } from '@jest/globals';
import { compareByEnumOrder, ProviderSyncFindingActionOrder, ProviderSyncFindingKindOrder } from '@poolmaster/contract';
import {
  isIdentityMappedValueKind,
  isOverdueGameFindingKind,
  isResettleFindingKind,
  isTogetherFindingAction,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  type ProviderSyncFindingActionDefinition,
  type ProviderSyncFindingKindDefinition,
} from '@poolmaster/shared/domain';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

/** The kinds whose definition says yes to one fact, in no particular order. */
function kindsWith(fact: (definition: ProviderSyncFindingKindDefinition) => boolean): ProviderSyncFindingKind[] {
  return syncFindingKindDefinitions.allDefinitions().filter(fact).map((definition) => definition.code).sort();
}

/** The actions whose definition says yes to one fact, in the actions' declared order. */
function actionsWith(fact: (definition: ProviderSyncFindingActionDefinition) => boolean): ProviderSyncFindingAction[] {
  return syncFindingActionDefinitions.allDefinitions().filter(fact).map((definition) => definition.code);
}

describe('the sync finding kind definitions, read through their reader', () => {
  it('answers one definition for every finding kind, in the kinds\' declared order, each with its own code and a description', () => {
    expect(syncFindingKindDefinitions.allDefinitions().map((definition) => definition.code)).toEqual(Object.values(ProviderSyncFindingKind).sort(compareByEnumOrder(ProviderSyncFindingKindOrder)));
    for (const kind of Object.values(ProviderSyncFindingKind)) {
      const definition = syncFindingKindDefinitions.definitionOf(kind);
      expect(definition.code).toBe(kind);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('says only the two findings about a root admin\'s override are, so no other finding loses its resolve, waive and reopen', () => {
    expect(kindsWith((definition) => definition.isAboutOverride)).toEqual([ProviderSyncFindingKind.ADMIN_FILL_REPLACED, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE]);
  });

  it('has every finding about an override name that override, and no other kind name one', () => {
    expect(kindsWith((definition) => definition.ownSubjects.includes('adminOverrideId'))).toEqual(kindsWith((definition) => definition.isAboutOverride));
  });

  it('says the identity mapping action answers the five unmapped value kinds and no other', () => {
    expect(kindsWith(isIdentityMappedValueKind)).toEqual([
      ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
      ProviderSyncFindingKind.DIVISION_UNMAPPED,
      ProviderSyncFindingKind.POSITION_UNMAPPED,
      ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
      ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
    ]);
  });

  it('says only a changed result or changed stats settle a slot again by themselves, so a completed slot whose games no longer complete it waits for its root admin', () => {
    expect(kindsWith((definition) => definition.isSettledSlotCorrection)).toEqual([ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT]);
  });

  it('says a Re-settle corrects the two settled corrections and the completed slot that changed', () => {
    expect(kindsWith(isResettleFindingKind)).toEqual([
      ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
      ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
    ]);
  });

  it('says a slot\'s finish answers the slot not settled and the slot not played, and both name their slot', () => {
    const finished = kindsWith((definition) => definition.resolvesOnSlotFinish);

    expect(finished).toEqual([ProviderSyncFindingKind.SLOT_NOT_PLAYED, ProviderSyncFindingKind.SLOT_NOT_SETTLED]);
    expect(finished.every((kind) => syncFindingKindDefinitions.definitionOf(kind).ownSubjects.includes('seasonSlotId'))).toBe(true);
  });

  it('says the overdue games check raises the overdue game and the postponed game with no date', () => {
    expect(kindsWith(isOverdueGameFindingKind)).toEqual([ProviderSyncFindingKind.GAME_OVERDUE, ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE]);
  });

  it('says four kinds are about a missing or late start, which Upcoming starts shows on a row', () => {
    expect(kindsWith((definition) => definition.isStartFinding)).toEqual([
      ProviderSyncFindingKind.GAME_KICKOFF_MISSING,
      ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF,
      ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START,
      ProviderSyncFindingKind.START_TIME_MISSING,
    ]);
  });
});

describe('the sync finding action definitions, read through their reader', () => {
  it('answers one definition for every action, in the actions\' declared order, each with its own code and a description', () => {
    expect(syncFindingActionDefinitions.allDefinitions().map((definition) => definition.code)).toEqual(Object.values(ProviderSyncFindingAction).sort(compareByEnumOrder(ProviderSyncFindingActionOrder)));
    for (const action of Object.values(ProviderSyncFindingAction)) {
      const definition = syncFindingActionDefinitions.definitionOf(action);
      expect(definition.code).toBe(action);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('says removing an override and putting a value back change its value, so a closed championship year refuses those and still takes keeping and acknowledging', () => {
    expect(actionsWith((definition) => definition.changesOverrideValue)).toEqual([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.PUT_VALUE_BACK]);
  });

  it('says completing a slot, entering a kickoff or a slot start, and a Re-settle change an event or slot, so none is offered in a closed championship year', () => {
    expect(actionsWith((definition) => definition.changesEventOrSlot)).toEqual([
      ProviderSyncFindingAction.COMPLETE_SLOT,
      ProviderSyncFindingAction.ENTER_KICKOFF,
      ProviderSyncFindingAction.ENTER_SLOT_START,
      ProviderSyncFindingAction.RESETTLE,
    ]);
  });

  it('says a row\'s overrides are removed together and kept together, and take no other action together', () => {
    expect(actionsWith(isTogetherFindingAction)).toEqual([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]);
  });

  it('says resolving, waiving and reopening set the finding\'s status, and no other action sets one', () => {
    const statuses = syncFindingActionDefinitions.allDefinitions().flatMap((definition) => (definition.setsStatus === null ? [] : [[definition.code, definition.setsStatus]]));

    expect(statuses).toEqual([
      [ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingStatus.RESOLVED],
      [ProviderSyncFindingAction.WAIVE, ProviderSyncFindingStatus.WAIVED],
      [ProviderSyncFindingAction.REOPEN, ProviderSyncFindingStatus.OPEN],
    ]);
  });
});

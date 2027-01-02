import { AdminOverrideSubject, type ProviderSyncKind, type SyncProviderChangeState } from '@poolmaster/contract';
import { displayString, enumLabel, eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import type { SyncProviderChangeDto } from '@/lib/api';
import type { ConsequenceWords } from '@/lib/api-writes';

type StandingEntry = SyncProviderChangeDto['overrides'][number];

/** Where an admin's entry stands, by its place's shown name: its event, its Season, its Season slot or its participant. */
function entryPlace({ where }: StandingEntry): string {
  switch (where.subject) {
    case AdminOverrideSubject.SEASON:
      return where.sportLeagueSeason.name;
    case AdminOverrideSubject.PARTICIPANT:
      return where.participant.name;
    case AdminOverrideSubject.SEASON_SLOT:
      return displayString('page.rootAdmin.syncEntrySlotPlace', { season: where.sportLeagueSeason.name, slot: slotLabel(where.seasonSlot) });
    case AdminOverrideSubject.GAME_SIDE:
      return displayString('page.rootAdmin.syncEntrySidePlace', { event: eventNameLabel(where.sportEvent), side: where.sideNumber });
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
    case AdminOverrideSubject.EVENT:
      return eventNameLabel(where.sportEvent);
  }
}

/** One entry the change reaches: what it is, what the first sync does to it, and what the new provider sends. */
function entryLine(entry: StandingEntry): string {
  return displayString('page.rootAdmin.syncEntryLine', {
    place: entryPlace(entry),
    entry: enumLabel('AdminOverrideFact', entry.fact),
    outcome: enumLabel('SyncSwitchOverrideOutcome', entry.outcome),
    sends: enumLabel('SyncSwitchNewProviderValue', entry.newProviderValue),
  });
}

function kindNames(kinds: readonly ProviderSyncKind[]): string {
  return kinds.length === 0 ? displayString('page.rootAdmin.syncKindsNone') : kinds.map((kind) => enumLabel('ProviderSyncKind', kind)).join(', ');
}

/** The contests a change would strand, by name, and how many more there are. */
function strandedLines({ strandedClutchCardTotal, strandedClutchCards, strandedRankedContests }: SyncProviderChangeDto): string[] {
  const more = strandedClutchCardTotal - strandedClutchCards.length;
  return [
    ...strandedRankedContests.map(({ name, rankedTopN }) => displayString('page.rootAdmin.syncStrandedRanked', { name, top: rankedTopN })),
    ...strandedClutchCards.map(({ name }) => name),
    ...(more > 0 ? [displayString('page.rootAdmin.syncStrandedMore', { count: more })] : []),
  ];
}

const WORDS_OF_STATE: Record<SyncProviderChangeState, (preview: SyncProviderChangeDto) => ConsequenceWords> = {
  READY: ({ covered, overrides, uncovered }) => ({
    lead: displayString('page.rootAdmin.syncProviderCovers', { covered: kindNames(covered), uncovered: kindNames(uncovered) }),
    lines: overrides.map(entryLine),
  }),
  CHECKING: ({ state }) => ({
    lead: enumLabel('SyncProviderChangeState', state),
    notOffered: displayString('page.rootAdmin.syncProviderChecking'),
  }),
  BLOCKED: (preview) => ({
    lead: displayString('page.rootAdmin.syncProviderBlockedLead'),
    lines: [...preview.blockers.map((blocker) => enumLabel('SyncProviderChangeBlocker', blocker)), ...strandedLines(preview)],
    notOffered: displayString('page.rootAdmin.syncProviderBlocked'),
  }),
};

/** The API's preview of a change of provider, in the words of the state it is in. */
export function providerChangeWords(preview: SyncProviderChangeDto): ConsequenceWords {
  return WORDS_OF_STATE[preview.state](preview);
}

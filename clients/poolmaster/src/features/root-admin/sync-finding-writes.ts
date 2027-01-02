import { ProviderSyncFindingAction } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { QueryKey } from '@tanstack/react-query';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import {
  changeProviderSyncFindingStatusMutation,
  linkProviderSyncFindingSlotMutation,
  mapProviderSyncFindingParticipantMutation,
  previewEventSlotResettleOptions,
  previewEventSlotResettleQueryKey,
  rerunProviderSyncFindingRatingsMutation,
  resettleEventSlotMutation,
  writeSportLeagueProviderIdentityMappingsMutation,
  type ProviderSyncFindingDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { slotResettleQueuedText, slotResettleText } from './slot-resettle-text';
import { syncFindingTitle } from './sync-finding-labels';
import { syncFindingReads } from './sync-finding-reads';
import { activityReads } from './use-activity';
import { participantReads } from './use-sport-catalog';
import { sportLeagueAdminReads } from './use-sport-league-page';
import { sportLeagueOverviewReads } from './use-sport-league-overviews';
import { upcomingStartReads } from './use-upcoming-starts';

/** What a change to a finding makes stale: the findings, the Sports page's counts of them, and Starting soon, which lists the start findings. */
export function findingChangeReads(): QueryKey[] {
  return [...syncFindingReads(), ...sportLeagueOverviewReads(), ...upcomingStartReads()];
}

/** What a finding's write says once it is done: the action taken, and the finding it was taken on. */
function done(action: ProviderSyncFindingAction, finding: ProviderSyncFindingDto) {
  return { title: displayString('page.rootAdmin.findingActionDone', { action: enumLabel('ProviderSyncFindingAction', action), finding: syncFindingTitle(finding) }), tone: 'success' } as const;
}

/**
 * Resolves, waives (with a note) or reopens a finding, from the status the screen shows (#3022): a
 * finding a sync moved since is refused with SYNC_FINDING_STATUS_CHANGED, not overwritten.
 */
export const changeFindingStatusWrite = apiWrite(changeProviderSyncFindingStatusMutation, {
  invalidates: findingChangeReads,
  saved: ({ finding }) => ({
    title: displayString('page.rootAdmin.findingActionDone', { action: enumLabel('ProviderSyncFindingStatus', finding.status), finding: syncFindingTitle(finding) }),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.rootAdmin.findingNotChanged') },
  log: { feature: 'root-admin-findings', action: 'finding.status' },
});

/** Adds a tournament name finding's name as a pattern of a slot, which resolves it (#2011). */
export const linkFindingSlotWrite = apiWrite(linkProviderSyncFindingSlotMutation, {
  invalidates: () => [...findingChangeReads(), ...sportLeagueAdminReads(), ...seasonReads()],
  saved: ({ finding }) => ({ title: displayString('page.rootAdmin.findingLinked', { finding: syncFindingTitle(finding) }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.findingNotLinked') },
  log: { feature: 'root-admin-findings', action: 'finding.link-slot' },
});

/**
 * Maps an unmapped participant finding's feed id to a participant of its sport league, which
 * resolves it. The question names what the feed sent and the participant, as the page shows them;
 * the API states no consequence for it.
 */
export const mapFindingParticipantWrite = apiWrite(mapProviderSyncFindingParticipantMutation, {
  invalidates: () => [...findingChangeReads(), ...participantReads()],
  saved: ({ finding }, _request, _shown: { participantName: string; sent: string }) => done(ProviderSyncFindingAction.MAP_PARTICIPANT, finding),
  refused: { fallback: displayString('page.rootAdmin.mapParticipantNotMapped') },
  asks: {
    title: (_request, { participantName, sent }) => displayString('page.rootAdmin.mapParticipantTitle', { participant: participantName, sent }),
    confirmLabel: enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.MAP_PARTICIPANT),
  },
  log: { feature: 'root-admin-findings', action: 'finding.map-participant' },
});

/** Queues the rating job of a missing rating history finding's league (#2028). The finding stays open until a run finds the history. */
export const rerunFindingRatingsWrite = apiWrite(rerunProviderSyncFindingRatingsMutation, {
  invalidates: findingChangeReads,
  saved: ({ finding }) => done(ProviderSyncFindingAction.RERUN_RATINGS, finding),
  refused: { fallback: displayString('page.rootAdmin.findingRatingsNotRerun') },
  log: { feature: 'root-admin-findings', action: 'finding.rerun-ratings' },
});

/**
 * Writes the league's missing mapping rows from an unmapped value finding of a provider that names
 * our own keys (#3282), which resolves every finding about the values now mapped.
 */
export const writeIdentityMappingsWrite = apiWrite(writeSportLeagueProviderIdentityMappingsMutation, {
  invalidates: findingChangeReads,
  saved: (_answer, _request, { finding }: { finding: ProviderSyncFindingDto }) => done(ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS, finding),
  refused: { fallback: displayString('page.rootAdmin.findingDefinitionsNotMapped') },
  log: { feature: 'root-admin-findings', action: 'finding.write-identity-mappings' },
});

/** Every contest on the slot settled again, as the preview and the Re-settle itself name it. */
type ResettleRequest = { path: { eventId: string; seasonSlotId: string } };

/**
 * Re-settles the finding's slot (18.B): queues its job. The question says what it will do in the
 * API's own counts (#3300), read each time it opens, and is off when the answer says the slot has
 * nothing to settle. The finding resolves once every contest is settled again, in the background.
 */
export const resettleFindingSlotWrite = apiWrite(resettleEventSlotMutation, {
  invalidates: (_answer, request) => [
    ...findingChangeReads(),
    ...activityReads(),
    // Every finding on the slot shares its preview, whichever event the read named.
    readsOf(previewEventSlotResettleQueryKey, { path: { seasonSlotId: request.path.seasonSlotId } }),
  ],
  saved: ({ consequence }) => ({ title: slotResettleQueuedText(consequence), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.resettleNotDone') },
  asks: {
    title: () => displayString('page.rootAdmin.resettleTitle'),
    confirmLabel: enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.RESETTLE),
    consequence: askedConsequence({
      read: ({ path }: ResettleRequest) => previewEventSlotResettleOptions({ path }),
      words: ({ canResettle, consequence }) => ({
        lead: slotResettleText(consequence),
        notOffered: canResettle ? undefined : displayString('page.rootAdmin.resettleCannot'),
      }),
    }),
  },
  log: { feature: 'root-admin-findings', action: 'finding.resettle' },
});

import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ProviderSyncKind } from '@poolmaster/contract';
import {
  previewSyncProviderChangeOptions,
  queueProviderRemapMutation,
  selectSyncProvidersMutation,
  syncLeagueEventsMutation,
  updateProviderLeagueMutation,
  writeSportLeagueProviderIdentityMappingsMutation,
  type SelectSyncProvidersData,
} from '@/lib/api';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';
import { providerChangeWords } from './sync-provider-change-words';
import { activityReads } from './use-activity';
import { providerReads } from './use-providers-query';
import { leagueSyncReads } from './use-sport-league-page';
import { sportLeagueWriteReads } from './use-update-sport-league';

const FEATURE = 'root-admin-league-page';

type ChangeRequest = Pick<SelectSyncProvidersData, 'body' | 'path'>;

/** The syncs a request names, as words. */
function syncNames(kinds: readonly ProviderSyncKind[] = []): string {
  return kinds.map((kind) => enumLabel('ProviderSyncKind', kind)).join(', ');
}

/** Runs the league's event list sync now. */
export const syncLeagueEventsWrite = apiWrite(syncLeagueEventsMutation, {
  invalidates: (_answer, { path }) => leagueSyncReads(path.sportLeagueId),
  saved: () => ({ title: displayString('page.rootAdmin.syncQueued', { sync: enumLabel('ProviderSyncKind', 'EVENTS') }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.syncNotQueued') },
  log: { feature: FEATURE, action: 'leaguePage.syncNow' },
});

/** What a change of provider does, from the API's preview: what it covers and the admin entries it reaches, or why it cannot be taken yet. */
const changeConsequence = askedConsequence({
  read: ({ body, path }: ChangeRequest) => previewSyncProviderChangeOptions({
    path,
    query: {
      ...(body.providerLeagueId !== null && { providerLeagueId: body.providerLeagueId }),
      ...(body.syncKinds !== undefined && { syncKinds: body.syncKinds }),
    },
  }),
  words: providerChangeWords,
});

const providerChange = {
  invalidates: (_answer: unknown, { path }: ChangeRequest) => [...sportLeagueWriteReads(path.sportLeagueId), ...providerReads()],
  refused: { fallback: displayString('page.rootAdmin.syncProviderNotChanged') },
};

/** Moves syncs of a league to another provider league: the ones the request names, or with none every sync that provider league offers. */
export const changeSyncProviderWrite = apiWrite(selectSyncProvidersMutation, {
  ...providerChange,
  asks: {
    title: ({ body }: ChangeRequest) => (body.syncKinds === undefined
      ? displayString('page.rootAdmin.syncProviderChooseAsk')
      : displayString('page.rootAdmin.syncProviderChangeAsk', { sync: syncNames(body.syncKinds) })),
    consequence: changeConsequence,
    confirmLabel: displayString('page.rootAdmin.syncProviderUse'),
  },
  saved: () => ({ title: displayString('page.rootAdmin.syncProviderChanged'), tone: 'success' }),
  log: { feature: FEATURE, action: 'leaguePage.syncProviders' },
});

/** Turns one sync of a league off: no provider runs it. */
export const turnSyncOffWrite = apiWrite(selectSyncProvidersMutation, {
  ...providerChange,
  asks: {
    title: ({ body }: ChangeRequest) => displayString('page.rootAdmin.syncTurnOffAsk', { sync: syncNames(body.syncKinds) }),
    consequence: changeConsequence,
    confirmLabel: displayString('page.rootAdmin.syncTurnOff'),
    tone: 'danger',
  },
  saved: () => ({ title: displayString('page.rootAdmin.syncTurnedOff'), tone: 'success' }),
  log: { feature: FEATURE, action: 'leaguePage.syncOff' },
});

/** Queues the re-mapping a change of provider waits on. */
export const queueRemapWrite = apiWrite(queueProviderRemapMutation, {
  invalidates: () => activityReads(),
  saved: () => ({
    title: displayString('page.rootAdmin.syncRemapQueued'),
    description: displayString('page.rootAdmin.syncRemapQueuedNote'),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.rootAdmin.syncRemapNotQueued') },
  log: { feature: FEATURE, action: 'leaguePage.remap' },
});

/** Saves how often a provider league's documents are expected. */
export const saveExpectedLoadsWrite = apiWrite(updateProviderLeagueMutation, {
  invalidates: () => providerReads(),
  refused: { fallback: displayString('page.rootAdmin.syncExpectedNotSaved') },
  log: { feature: FEATURE, action: 'leaguePage.expectedLoads' },
});

/** Adds the mapping rows a league is missing at a provider whose documents name our own keys. Run again, it adds nothing. */
export const addMappingsWrite = apiWrite(writeSportLeagueProviderIdentityMappingsMutation, {
  invalidates: (_answer, { path }) => [...leagueSyncReads(path.sportLeagueId), ...syncFindingReads()],
  saved: ({ added }) => ({
    title: displayString('page.rootAdmin.syncMappingsAdded'),
    description: displayString('page.rootAdmin.syncMappingsAddedCounts', added),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.rootAdmin.syncMappingsNotAdded') },
  log: { feature: FEATURE, action: 'leaguePage.identityMappings' },
});

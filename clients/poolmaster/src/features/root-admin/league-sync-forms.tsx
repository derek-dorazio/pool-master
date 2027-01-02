import type { ProviderSyncKind } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zProviderRemapRequest, zSyncProviderChangeQuery, zUpdateProviderLeagueRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import type { SportLeagueSyncDto, SportLeagueSyncListResponse } from '@/lib/api';
import { changeSyncProviderWrite, queueRemapWrite, saveExpectedLoadsWrite } from './league-sync-writes';
import { syncProviderLeagueOptions } from './sync-provider-league-options';
import { useSyncableProviderLeaguesQuery } from './use-syncable-provider-leagues-query';

export type SyncProvider = NonNullable<SportLeagueSyncListResponse['provider']>;

// The change is asked for as its preview is, which always names a provider league: turning a sync off is an action of its own.
const providerSchema = zSyncProviderChangeQuery.pick({ providerLeagueId: true }).required();
const remapSchema = zProviderRemapRequest.pick({ syncProviderLeagueId: true });
// Left blank, the kind leaves the set: none is expected.
const expectedLoadsSchema = zUpdateProviderLeagueRequest.shape.loadExpectations.unwrap().element.pick({ expectedGapMinutes: true }).partial();

/**
 * Chooses the provider league one sync of a league reads, or with no `syncKind` every sync that
 * provider league offers (#3288). Saving asks first, with what the API says the change does.
 */
export function SyncProviderForm({ onClose, sportLeagueId, syncKind, testId }: { onClose: () => void; sportLeagueId: string; syncKind?: ProviderSyncKind; testId: string }) {
  const { data: leagues } = useSyncableProviderLeaguesQuery(sportLeagueId);
  if (leagues === undefined) return null;
  return (
    <FormDialog
      fields={(field) => [
        field.select('providerLeagueId', { label: displayString('page.rootAdmin.syncProviderNew'), options: syncProviderLeagueOptions(leagues) }),
      ]}
      onClose={onClose}
      open
      request={({ providerLeagueId }) => ({ path: { sportLeagueId }, body: { providerLeagueId, ...(syncKind !== undefined && { syncKinds: [syncKind] }) } })}
      schema={providerSchema}
      testId={testId}
      title={syncKind === undefined
        ? displayString('page.rootAdmin.syncProviderChooseTitle')
        : displayString('page.rootAdmin.syncProviderTitle', { sync: enumLabel('ProviderSyncKind', syncKind) })}
      values={{ providerLeagueId: '' }}
      write={changeSyncProviderWrite}
    />
  );
}

/** Re-maps one sync onto another provider league, which a change to it waits on. What cannot be matched shows in Findings. */
export function SyncRemapForm({ onClose, sportLeagueId, syncKind }: { onClose: () => void; sportLeagueId: string; syncKind: ProviderSyncKind }) {
  const { data: leagues } = useSyncableProviderLeaguesQuery(sportLeagueId);
  if (leagues === undefined) return null;
  return (
    <FormDialog
      creates={displayString('page.rootAdmin.syncRemapRun')}
      description={displayString('page.rootAdmin.syncRemapHelp')}
      fields={(field) => [
        field.select('syncProviderLeagueId', { label: displayString('page.rootAdmin.syncRemapOnto'), options: syncProviderLeagueOptions(leagues) }),
      ]}
      onClose={onClose}
      open
      request={({ syncProviderLeagueId }) => ({ path: { sportLeagueId }, body: { syncProviderLeagueId, syncKinds: [syncKind] } })}
      schema={remapSchema}
      testId="root-admin-league-sync-remap"
      title={displayString('page.rootAdmin.syncRemapTitle', { sync: enumLabel('ProviderSyncKind', syncKind) })}
      values={{ syncProviderLeagueId: '' }}
      write={queueRemapWrite}
    />
  );
}

/**
 * How often a document of one kind is expected. A provider league's gaps are saved as one set, so
 * the save sends the set the API listed with this kind's changed, or left out when blank.
 */
export function ExpectedLoadsForm({ onClose, provider, sync }: { onClose: () => void; provider: SyncProvider; sync: SportLeagueSyncDto }) {
  return (
    <FormDialog
      fields={(field) => [
        field.number('expectedGapMinutes', {
          label: displayString('page.rootAdmin.syncExpectedGap'),
          help: displayString('page.rootAdmin.syncExpectedGapHelp'),
          helperText: displayString('page.rootAdmin.syncExpectedGapBlank'),
        }),
      ]}
      onClose={onClose}
      open
      request={({ expectedGapMinutes }) => ({
        path: { providerId: provider.providerId, providerLeagueId: provider.providerLeagueId },
        body: {
          loadExpectations: [
            ...provider.loadExpectations.filter(({ syncKind }) => syncKind !== sync.kind),
            ...(expectedGapMinutes === undefined ? [] : [{ syncKind: sync.kind, expectedGapMinutes }]),
          ],
        },
      })}
      schema={expectedLoadsSchema}
      testId="root-admin-league-sync-expected"
      title={displayString('page.rootAdmin.syncExpectedTitle', { sync: enumLabel('ProviderSyncKind', sync.kind) })}
      values={{ expectedGapMinutes: sync.expectedGapMinutes ?? '' }}
      write={saveExpectedLoadsWrite}
    />
  );
}

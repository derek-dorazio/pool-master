import { enumLabel } from '@poolmaster/contract/display-strings';
import { ProviderDocumentDownload, SportLeagueSyncAction } from '@poolmaster/contract';
import { useState } from 'react';
import {
  Button,
  DialogSection,
  FormField,
  Input,
  LinkButton,
  ReadOnlyDetailModal,
  showToast,
  Text,
  useDisplayPreferences,
} from '@/features/shared/ui';
import type { SportLeagueSyncDto, SportLeagueSyncListResponse } from '@/lib/api';
import { writeSportLeagueProviderIdentityMappings } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { lastRunText, syncModeText } from './league-syncs-text';
import { buildLoadDocumentPath } from './manage-navigation';
import { syncFindingReads } from './sync-finding-reads';
import { LAST_LOADED_DOCUMENT_HELP, LAST_LOADED_DOCUMENT_LABEL, SAMPLE_DOCUMENT_HELP, useLastLoadedDocumentDownload, useSampleDocumentDownload } from './use-last-loaded-document';
import { useProviderSettingRanges } from './use-providers-query';
import { leagueSyncReads } from './use-sport-league-page';
import { useUpdateProviderLeague } from './use-update-provider';
import { wholeNumberIn } from './whole-number-field';
import { SyncProviderChangeSection } from './sync-provider-change';

const logger = getLogger().child({ feature: 'root-admin-league-page' });

type SyncProvider = NonNullable<SportLeagueSyncListResponse['provider']>;

/**
 * The expected gap between one kind's loads. The provider league's gaps are saved as one set, so
 * a save sends the set the API listed with this kind's gap changed, or left out when emptied.
 */
function ExpectedGapForm({ provider, sync }: { provider: SyncProvider; sync: SportLeagueSyncDto }) {
  const testId = 'root-admin-league-sync-dialog-gap';
  const ranges = useProviderSettingRanges();
  const saved = sync.expectedGapMinutes === null ? '' : String(sync.expectedGapMinutes);
  const [minutes, setMinutes] = useState(saved);
  const checked = minutes === '' ? undefined : wholeNumberIn(ranges?.loadGapMinutes).safeParse(minutes);
  const problem = checked === undefined || checked.success ? undefined : checked.error.issues.at(0)?.message;
  const save = useUpdateProviderLeague({
    providerId: provider.providerId,
    providerLeagueId: provider.providerLeagueId,
    onSuccess: () => showToast({ title: `Saved the expected gap for ${enumLabel('ProviderSyncKind', sync.kind)}`, tone: 'success' }),
  });

  return (
    <DialogSection testId={testId} title="Expected loads">
      <FormField
        error={problem ?? (save.error === null ? undefined : extractErrorMessage(save.error, { fallback: 'We could not save the expected gap.' }))}
        help="While one of the league's events is in play, a finding is raised when no document of this kind is loaded for longer than this. Leave it empty to expect none."
        label="Expected every, minutes"
      >
        <Input data-testid={`${testId}-input`} inputMode="numeric" onChange={(event) => setMinutes(event.target.value.trim())} value={minutes} />
      </FormField>
      <Button
        data-testid={`${testId}-save`}
        disabled={save.isPending || problem !== undefined || minutes === saved}
        onClick={() => save.mutate({
          loadExpectations: [
            ...provider.loadExpectations.filter((expectation) => expectation.syncKind !== sync.kind),
            ...(minutes === '' ? [] : [{ syncKind: sync.kind, expectedGapMinutes: Number(minutes) }]),
          ],
        })}
        size="sm"
        variant="secondary"
      >
        {save.isPending ? 'Saving...' : 'Save'}
      </Button>
    </DialogSection>
  );
}

/**
 * The documents of one sync: the downloads the API offers on its row (the last one loaded, or a
 * sample while nothing is loaded), and the way to load the next.
 */
function DocumentsSection({ sportLeagueId, sync }: { sportLeagueId: string; sync: SportLeagueSyncDto }) {
  const testId = 'root-admin-league-sync-dialog-documents';
  const download = useLastLoadedDocumentDownload({ sportLeagueId, kind: sync.kind });
  const sample = useSampleDocumentDownload({ sportLeagueId, kind: sync.kind });
  const offersLastLoaded = sync.documentDownloads.includes(ProviderDocumentDownload.LAST_LOADED);
  const offersSample = sync.documentDownloads.includes(ProviderDocumentDownload.SAMPLE);
  return (
    <DialogSection testId={testId} title="Documents">
      {offersLastLoaded ? <Text as="p" variant="meta">{LAST_LOADED_DOCUMENT_HELP}</Text> : null}
      {offersSample ? <Text as="p" variant="meta">{SAMPLE_DOCUMENT_HELP}</Text> : null}
      <div className="flex flex-wrap gap-2">
        {offersLastLoaded ? (
          <Button data-testid={`${testId}-download`} disabled={download.isPending} onClick={() => download.mutate()} size="sm" variant="secondary">
            {LAST_LOADED_DOCUMENT_LABEL}
          </Button>
        ) : null}
        {offersSample ? (
          <Button data-testid={`${testId}-sample`} disabled={sample.isPending} onClick={() => sample.mutate()} size="sm" variant="secondary">
            {enumLabel('ProviderDocumentDownload', ProviderDocumentDownload.SAMPLE)}
          </Button>
        ) : null}
        <LinkButton data-testid={`${testId}-load`} size="sm" to={buildLoadDocumentPath(sync, { sportLeagueId })} variant="secondary">
          {enumLabel('SportLeagueSyncAction', SportLeagueSyncAction.LOAD_DOCUMENT)}
        </LinkButton>
      </div>
    </DialogSection>
  );
}

/**
 * The mapping rows of a provider whose documents name our own keys: one button adds the rows the
 * league's slots, positions, conferences, divisions and seed groups are missing. Running it
 * again adds nothing.
 */
function IdentityMappingsSection({ sportLeagueId }: { sportLeagueId: string }) {
  const testId = 'root-admin-league-sync-dialog-mappings';
  const write = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await writeSportLeagueProviderIdentityMappings({ path: { sportLeagueId } });
      return response.data.added;
    },
    invalidates: [...leagueSyncReads(sportLeagueId), ...syncFindingReads()],
    onSuccess: (added) => showToast({
      title: `Added ${String(added.slots)} slot, ${String(added.positions)} position, ${String(added.conferences)} conference, ${String(added.divisions)} division, ${String(added.seedGroups)} seed group, ${String(added.seasons)} Season, ${String(added.events)} event, ${String(added.participants)} participant and ${String(added.games)} game mappings`,
      tone: 'success',
    }),
    onError: (error) => {
      logger.warn({ action: 'leaguePage.identityMappings.failed', data: { sportLeagueId }, err: error }, 'Identity mappings were refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not add the mappings right now.' }), tone: 'danger' });
    },
  });
  return (
    <DialogSection testId={testId} title="Mappings">
      <Text as="p" variant="meta">
        This provider&apos;s documents name slots, positions, conferences, divisions and seed groups by our own keys. This adds the mapping each one is missing, so a new one is recognised in the next load.
      </Text>
      <Button data-testid={`${testId}-write`} disabled={write.isPending} onClick={() => write.mutate()} size="sm" variant="secondary">
        Add the missing mappings
      </Button>
    </DialogSection>
  );
}

/**
 * One row of the league's Syncs card, opened (#3282): who provides it, what runs it and its last
 * run; for a provider that takes documents, the gap expected between loads and the documents
 * themselves; and the choice of the provider this one sync reads (#3288). What is offered follows
 * the row's action and the provider the API sent.
 */
export function LeagueSyncDialog({ onClose, provider, sportLeagueId, sync }: {
  onClose: () => void;
  provider: SportLeagueSyncListResponse['provider'];
  sportLeagueId: string;
  sync: SportLeagueSyncDto;
}) {
  const preferences = useDisplayPreferences();
  const takesDocuments = provider !== null && sync.action === SportLeagueSyncAction.LOAD_DOCUMENT;
  return (
    <ReadOnlyDetailModal
      detailContent={(
        <div className="space-y-6">
          {provider !== null && takesDocuments ? <ExpectedGapForm provider={provider} sync={sync} /> : null}
          {provider !== null && takesDocuments ? <DocumentsSection sportLeagueId={sportLeagueId} sync={sync} /> : null}
          {provider?.offersIdentityMappings === true ? <IdentityMappingsSection sportLeagueId={sportLeagueId} /> : null}
          <SyncProviderChangeSection isSynced={sync.providerName !== null} sportLeagueId={sportLeagueId} syncKind={sync.kind} testId="root-admin-league-sync-dialog-provider" />
        </div>
      )}
      details={[
        { id: 'provider', label: 'Provider', value: sync.providerName ?? 'None' },
        { id: 'runs', label: 'Runs', value: syncModeText(sync) },
        { id: 'last-run', label: 'Last run', value: lastRunText(sync, preferences) },
        {
          id: 'every-run',
          label: 'Every run',
          // The dialog opens on the league's Events tab: its Activity tab is the tab beside it.
          value: <LinkButton data-testid="root-admin-league-sync-dialog-activity" to="../activity" variant="link">The league&apos;s Activity</LinkButton>,
        },
      ]}
      onCancel={onClose}
      onOpenChange={(open) => { if (!open) onClose(); }}
      open
      testId="root-admin-league-sync-dialog"
      title={enumLabel('ProviderSyncKind', sync.kind)}
    />
  );
}

import type { SportLeagueSyncAction } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { actionOf, EnumBadge, SectionRow, type ActionData } from '@/features/shared/ui';
import type { SportLeagueSyncDto, SportLeagueSyncListResponse } from '@/lib/api';
import { ExpectedLoadsForm, SyncProviderForm, SyncRemapForm } from './league-sync-forms';
import { syncLeagueEventsWrite, turnSyncOffWrite } from './league-sync-writes';
import { syncRowWords } from './league-syncs-text';
import { buildLoadDocumentPath } from './manage-navigation';

/**
 * One sync on a league's Syncs card: its provider, health, last run and what runs it, with the one
 * thing the API offers for it first (#3282: Sync now, or a load of a document), then the choice of
 * its provider (#3288).
 */
export function LeagueSyncRow({ provider, sportLeagueId, sync }: {
  provider: SportLeagueSyncListResponse['provider'];
  sportLeagueId: string;
  sync: SportLeagueSyncDto;
}) {
  const [openForm, setOpenForm] = useState<'provider' | 'remap' | 'expected' | null>(null);
  const close = () => setOpenForm(null);
  const { action, kind } = sync;
  const testId = (name: string) => `root-admin-league-sync-${name}-${kind}`;
  const path = { sportLeagueId };

  const offered: Record<SportLeagueSyncAction, () => ActionData[]> = {
    SYNC_NOW: () => [
      actionOf.runs({ label: enumLabel('SportLeagueSyncAction', 'SYNC_NOW'), action: { write: syncLeagueEventsWrite, request: { path, body: {} } }, testId: testId('now') }),
    ],
    LOAD_DOCUMENT: () => [
      actionOf.goes({ label: enumLabel('SportLeagueSyncAction', 'LOAD_DOCUMENT'), to: buildLoadDocumentPath(sync, path), testId: testId('load-document') }),
      actionOf.opens({ label: displayString('page.rootAdmin.syncExpected'), opens: () => setOpenForm('expected'), testId: testId('expected') }),
    ],
  };
  const isOn = sync.providerName !== null;

  return (
    <>
      <SectionRow
        actions={[
          ...(action === null ? [] : offered[action]()),
          actionOf.opens({ label: displayString(isOn ? 'page.rootAdmin.syncProviderChange' : 'page.rootAdmin.syncProviderChoose'), opens: () => setOpenForm('provider'), testId: testId('provider') }),
          ...(isOn ? [
            actionOf.opens({ label: displayString('page.rootAdmin.syncRemap'), opens: () => setOpenForm('remap'), testId: testId('remap') }),
            actionOf.remove({
              label: displayString('page.rootAdmin.syncTurnOff'),
              action: { write: turnSyncOffWrite, request: { path, body: { providerLeagueId: null, syncKinds: [kind] } } },
              testId: testId('off'),
            }),
          ] : []),
        ]}
        aside={<EnumBadge enum="SportLeagueSyncHealth" value={sync.health} />}
        testId={`root-admin-league-sync-${kind}`}
        {...syncRowWords(sync)}
      />
      {openForm === 'provider' ? <SyncProviderForm onClose={close} sportLeagueId={sportLeagueId} syncKind={kind} testId="root-admin-league-sync-provider" /> : null}
      {openForm === 'remap' ? <SyncRemapForm onClose={close} sportLeagueId={sportLeagueId} syncKind={kind} /> : null}
      {openForm === 'expected' && provider !== null ? <ExpectedLoadsForm onClose={close} provider={provider} sync={sync} /> : null}
    </>
  );
}

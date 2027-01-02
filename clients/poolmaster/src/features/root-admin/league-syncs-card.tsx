import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { actionOf, SectionCard, SectionRows, type ActionData } from '@/features/shared/ui';
import { listSportLeagueSyncsOptions, type SportLeagueSyncListResponse } from '@/lib/api';
import { SyncProviderForm } from './league-sync-forms';
import { LeagueSyncRow } from './league-sync-row';
import { addMappingsWrite } from './league-sync-writes';
import { useSportLeagueSyncsQuery } from './use-sport-league-page';

/**
 * The Events tab's Syncs card (#1866): one row per sync that feeds the league's events. A league no
 * provider syncs chooses one for every sync it offers from the title bar (#3288); a league whose
 * provider's documents name our own keys adds the mappings it is missing there.
 */
export function LeagueSyncsCard({ sportLeagueId }: { sportLeagueId: string }) {
  const [isChoosing, setIsChoosing] = useState(false);
  // The card's own read, for the title bar's actions, which depend on the provider it answers.
  const { data: answer } = useSportLeagueSyncsQuery(sportLeagueId);

  return (
    <SectionCard
      failed={displayString('page.rootAdmin.syncsFailed')}
      headingLevel={3}
      loading={displayString('page.rootAdmin.syncsLoading')}
      reads={listSportLeagueSyncsOptions({ path: { sportLeagueId } })}
      testId="root-admin-league-syncs"
      title={displayString('page.rootAdmin.syncsTitle')}
      trailing={answer === undefined ? undefined : titleActions(answer.provider, { sportLeagueId, choose: () => setIsChoosing(true) })}
    >
      {({ provider, syncs }) => (
        <>
          <SectionRows>
            {syncs.map((sync) => <LeagueSyncRow key={sync.kind} provider={provider} sportLeagueId={sportLeagueId} sync={sync} />)}
          </SectionRows>
          {isChoosing ? <SyncProviderForm onClose={() => setIsChoosing(false)} sportLeagueId={sportLeagueId} testId="root-admin-league-syncs-provider" /> : null}
        </>
      )}
    </SectionCard>
  );
}

function titleActions(provider: SportLeagueSyncListResponse['provider'], { choose, sportLeagueId }: { choose: () => void; sportLeagueId: string }): ActionData[] {
  if (provider === null) {
    return [actionOf.opens({ label: displayString('page.rootAdmin.syncProviderChoose'), opens: choose, testId: 'root-admin-league-syncs-choose-provider' })];
  }
  return provider.offersIdentityMappings
    ? [actionOf.runs({
        label: displayString('page.rootAdmin.syncMappingsAdd'),
        action: { write: addMappingsWrite, request: { path: { sportLeagueId } } },
        testId: 'root-admin-league-syncs-add-mappings',
      })]
    : [];
}

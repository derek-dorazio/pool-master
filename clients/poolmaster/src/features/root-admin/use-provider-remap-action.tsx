import { useState } from 'react';
import type { SportLeagueDto } from '@/lib/api';
import { queueProviderRemap } from '@/lib/api';
import { Button, Select, showToast, type DetailAction } from '@/features/shared/ui';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

const logger = getLogger().child({ feature: 'root-admin-sport-league-settings' });
const TEST_ID = 'root-admin-sport-league-settings';

/** A provider league the league could switch to, as the settings form lists it. */
export interface ProviderLeagueChoice {
  id: string;
  label: string;
}

/**
 * Run re-mapping (#2032), the settings dialog's action before a provider switch: queues the
 * league's re-map onto the provider league picked here, one of its sport's other than the one it
 * syncs from. None for a league no provider syncs, or with no other provider league to pick.
 */
export function useProviderRemapAction({ providerLeagues, sportLeague }: { providerLeagues: readonly ProviderLeagueChoice[]; sportLeague: SportLeagueDto }): DetailAction | null {
  const selected = sportLeague.selectedProviderMapping;
  const others = providerLeagues.filter((league) => league.id !== selected?.providerLeagueId);
  const [targetId, setTargetId] = useState('');
  const chosen = others.some((league) => league.id === targetId) ? targetId : others[0]?.id ?? '';
  const remap = useInvalidatingMutation({
    mutationFn: async (syncProviderLeagueId: string) => {
      const response = await queueProviderRemap({ path: { sportLeagueId: sportLeague.id }, body: { syncProviderLeagueId } });
      if (!response.data?.job) throwApiError(response.error, 'Re-mapping response is missing data.');
      return response.data.job;
    },
    invalidates: [QueryKeys.rootAdmin.activity],
    onSuccess: () => showToast({ title: 'Re-mapping queued. What it cannot match shows in Findings.', tone: 'success' }),
    onError: (error) => {
      logger.warn({ action: 'sportLeague.remap.failed', data: { sportLeagueId: sportLeague.id }, err: error }, 'Run re-mapping was refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not queue the re-mapping right now.' }), tone: 'danger' });
    },
  });
  if (selected === null || others.length === 0) return null;
  return {
    id: 'remap',
    name: 'Run re-mapping',
    description: 'Before switching provider: checks the new provider league has this league\'s data, and maps its games, players and confirmed slot games there. Anything it cannot match is a finding.',
    control: (
      <div className="flex items-center gap-2">
        <Select aria-label="Provider league to re-map onto" data-testid={`${TEST_ID}-remap-target`} onChange={(event) => setTargetId(event.target.value)} value={chosen}>
          {others.map((league) => <option key={league.id} value={league.id}>{league.label}</option>)}
        </Select>
        <Button data-testid={`${TEST_ID}-remap-run`} disabled={remap.isPending || chosen === ''} onClick={() => remap.mutate(chosen)} size="sm" variant="secondary">
          Run
        </Button>
      </div>
    ),
    testId: `${TEST_ID}-action-remap`,
  };
}

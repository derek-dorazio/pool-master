import { useState } from 'react';
import type { SportLeagueDto } from '@/lib/api';
import { queueProviderRemap } from '@/lib/api';
import { Button, Select, Text, type DetailAction } from '@/features/shared/ui';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

const logger = getLogger().child({ feature: 'root-admin-sport-league-settings' });
const TEST_ID = 'root-admin-sport-league-settings';
const REMAP_QUEUED = 'Re-mapping queued. What it cannot match shows in Findings.';
const REMAP_FAILED = 'We could not queue the re-mapping right now.';

/** A provider league the league could switch to, as the settings form lists it. */
export interface ProviderLeagueChoice {
  id: string;
  label: string;
  /** Whether Run re-mapping may target it, as the API decides (#2032). */
  remapTarget: boolean;
}

/**
 * Run re-mapping (#2032), the settings dialog's action before a provider switch: queues the
 * league's re-map onto the provider league picked here, one the API marks as a re-map target (the
 * league syncs from another and is already mapped to it). None when the API marks none. Nothing is
 * picked to start with, and the outcome shows beside Run.
 */
export function useProviderRemapAction({ providerLeagues, sportLeague }: { providerLeagues: readonly ProviderLeagueChoice[]; sportLeague: SportLeagueDto }): DetailAction | null {
  const targets = providerLeagues.filter((league) => league.remapTarget);
  const [targetId, setTargetId] = useState('');
  const chosen = targets.some((league) => league.id === targetId) ? targetId : '';
  const remap = useInvalidatingMutation({
    mutationFn: async (syncProviderLeagueId: string) => {
      const response = await queueProviderRemap({ path: { sportLeagueId: sportLeague.id }, body: { syncProviderLeagueId } });
      if (!response.data?.job) throwApiError(response.error, 'Re-mapping response is missing data.');
      return response.data.job;
    },
    invalidates: [QueryKeys.rootAdmin.activity],
    onError: (error) => {
      logger.warn({ action: 'sportLeague.remap.failed', data: { sportLeagueId: sportLeague.id }, err: error }, 'Run re-mapping was refused');
    },
  });
  if (targets.length === 0) return null;
  return {
    id: 'remap',
    name: 'Run re-mapping',
    description: 'Before switching provider: checks the new provider league has this league\'s data, and maps its games, players and confirmed slot games there. Anything it cannot match is a finding.',
    control: (
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <Select
            aria-label="Provider league to re-map onto"
            data-testid={`${TEST_ID}-remap-target`}
            onChange={(event) => {
              setTargetId(event.target.value);
              remap.reset();
            }}
            value={chosen}
          >
            <option disabled value="">Choose a provider league</option>
            {targets.map((league) => <option key={league.id} value={league.id}>{league.label}</option>)}
          </Select>
          <Button data-testid={`${TEST_ID}-remap-run`} disabled={remap.isPending || chosen === ''} onClick={() => remap.mutate(chosen)} size="sm" variant="secondary">
            {remap.isPending ? 'Queuing…' : 'Run'}
          </Button>
        </div>
        {remap.isSuccess ? <Text as="p" data-testid={`${TEST_ID}-remap-result`} role="status" size="sm" tone="muted">{REMAP_QUEUED}</Text> : null}
        {remap.isError ? <Text as="p" data-testid={`${TEST_ID}-remap-result`} role="alert" size="sm" tone="danger">{extractErrorMessage(remap.error, { fallback: REMAP_FAILED })}</Text> : null}
      </div>
    ),
    testId: `${TEST_ID}-action-remap`,
  };
}

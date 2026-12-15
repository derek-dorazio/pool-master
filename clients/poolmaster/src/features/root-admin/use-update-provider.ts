import {
  updateProviderLeague,
  updateProviderSettings,
  type UpdateProviderLeagueData,
  type UpdateProviderSettingsData,
} from '@/lib/api';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { providerReads } from './use-providers-query';

const logger = getLogger().child({ feature: 'root-admin-providers' });

/** Saves a provider's settings (#1997); a refusal is logged and shown in the dialog. */
export function useUpdateProviderSettings({ providerId, onSuccess }: { providerId: string; onSuccess?: () => void }) {
  return useInvalidatingMutation({
    mutationFn: async (body: UpdateProviderSettingsData['body']) => {
      const response = await updateProviderSettings({ path: { providerId }, body });
      return response.data.provider;
    },
    invalidates: providerReads(),
    onSuccess,
    onError: (error) => {
      logger.warn({ action: 'provider.settings.failed', data: { providerId }, err: error }, 'Provider settings were refused');
    },
  });
}

/** Saves one of a provider's leagues (#1997); a refusal is logged and shown in the dialog. */
export function useUpdateProviderLeague({ providerId, providerLeagueId, onSuccess }: { providerId: string; providerLeagueId: string; onSuccess?: () => void }) {
  return useInvalidatingMutation({
    mutationFn: async (body: UpdateProviderLeagueData['body']) => {
      const response = await updateProviderLeague({ path: { providerId, providerLeagueId }, body });
      return response.data.league;
    },
    invalidates: providerReads(),
    onSuccess,
    onError: (error) => {
      logger.warn({ action: 'provider.league.failed', data: { providerId, providerLeagueId }, err: error }, 'Provider league settings were refused');
    },
  });
}

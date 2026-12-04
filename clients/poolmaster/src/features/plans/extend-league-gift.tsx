import { useQueryClient } from '@tanstack/react-query';
import { extendLeaguePlanRenewal, type LeagueDto } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { ExtendGiftForm } from './extend-gift-form';
import { useLeaguePlansQuery } from './use-league-plans-query';

/** A root admin extends one league's gifted plan, on its settings page (#986). */
export function ExtendLeagueGift({ league }: { league: LeagueDto }) {
  const displayPreferences = useDisplayPreferences();
  const queryClient = useQueryClient();
  // The gifted plan is named from the API's plan list (#2417).
  const giftPlan = useLeaguePlansQuery().data?.previewPlan;
  const previewPeriod = giftPlan ? `${enumLabel('LeaguePlan', giftPlan)} preview period` : 'preview period';
  const extendMutation = useInvalidatingMutation({
    mutationFn: async (months: number) => {
      const response = await extendLeaguePlanRenewal({ path: { id: league.id }, body: { months } });
      if (!response.data?.league) {
        throwApiError(response.error, 'Plan extension response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => syncLeagueCaches(queryClient, updated),
    // Root admin's league list shows each league's gift.
    invalidates: [QueryKeys.rootAdmin.manageLeagues],
  });

  return (
    <ExtendGiftForm
      errorMessage={extendMutation.isError
        ? extractErrorMessage(extendMutation.error, { fallback: 'We could not extend the preview period.' })
        : null}
      isPending={extendMutation.isPending}
      label={`Extend the ${previewPeriod} to`}
      onExtend={(months) => extendMutation.mutate(months)}
      result={extendMutation.data ? `The ${previewPeriod} now ends on ${formatDateDisplay(extendMutation.data.planRenewsAt, displayPreferences)}.` : undefined}
      testId="league-settings-plan-extend"
    />
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { extendLeaguePlanRenewal, type LeagueDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { ExtendGiftForm } from './extend-gift-form';
import { useLeaguePlansQuery } from './use-league-plans-query';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';

/** A root admin extends one league's gifted plan, on its settings page (#986). */
export function ExtendLeagueGift({ league }: { league: LeagueDto }) {
  const displayPreferences = useDisplayPreferences();
  const queryClient = useQueryClient();
  // The gifted plan is named from the API's plan list (#2417).
  const giftPlan = useLeaguePlansQuery().data?.previewPlan;
  const previewPeriod = giftPlan ? displayString('page.plans.extendGiftPlanPreviewPeriod', { plan: enumLabel('LeaguePlan', giftPlan) }) : displayString('page.plans.extendLeagueGiftPreviewPeriod');
  const extendMutation = useInvalidatingMutation({
    mutationFn: async (months: number) => {
      const response = await extendLeaguePlanRenewal({ path: { id: league.id }, body: { months } });
      return response.data.league;
    },
    onSuccess: (updated) => syncLeagueCaches(queryClient, updated),
    // Root admin's league list shows each league's gift.
    invalidates: customerLeagueReads(),
  });

  return (
    <ExtendGiftForm
      errorMessage={extendMutation.isError
        ? extractErrorMessage(extendMutation.error, { fallback: displayString('page.plans.extendLeagueGiftWeCouldNot') })
        : null}
      isPending={extendMutation.isPending}
      label={displayString('page.plans.extendGiftLabel', { period: previewPeriod })}
      onExtend={(months) => extendMutation.mutate(months)}
      result={extendMutation.data ? displayString('page.plans.extendGiftNowEnds', { period: previewPeriod, date: formatDateDisplay(extendMutation.data.planRenewsAt, displayPreferences) }) : undefined}
      testId="league-settings-plan-extend"
    />
  );
}

import { extendLeaguePlanRenewalMutation, type LeagueDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { leagueReads } from '@/features/leagues/league-cache';
import { formatDateDisplay, SectionCard, useDisplayPreferences, type DisplayPreferences } from '@/features/shared/ui';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { ExtendGiftForm } from './extend-gift-form';
import { useLeaguePlansQuery } from './use-league-plans-query';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';

const extendGiftWrite = apiWrite(extendLeaguePlanRenewalMutation, {
  // Root admin's league list shows each league's gift.
  invalidates: (answer) => [...leagueReads(answer.league), ...customerLeagueReads()],
  saved: (answer, _request, shown: { period: string; displayPreferences: DisplayPreferences }) => ({
    title: displayString('page.plans.extendGiftNowEnds', { period: shown.period, date: formatDateDisplay(answer.league.planRenewsAt, shown.displayPreferences) }),
    tone: 'success',
  }),
  log: { feature: 'extend-league-gift', action: 'league.gift.extend' },
});

/** League plan › Preview period, for a root admin alone: extends the league's gifted plan (#986). */
export function ExtendLeagueGift({ league }: { league: LeagueDto }) {
  const displayPreferences = useDisplayPreferences();
  // The gifted plan is named from the API's plan list (#2417).
  const giftPlan = useLeaguePlansQuery().data?.previewPlan;
  const previewPeriod = giftPlan ? displayString('page.plans.extendGiftPlanPreviewPeriod', { plan: enumLabel('LeaguePlan', giftPlan) }) : displayString('page.plans.extendLeagueGiftPreviewPeriod');
  const extend = useWrite(extendGiftWrite);

  return (
    <SectionCard padded testId="league-plan-gift" title={displayString('page.plans.leaguePlanPreviewPeriod')}>
      <ExtendGiftForm
        errorMessage={extend.error !== null
          ? extractErrorMessage(extend.error, { fallback: displayString('page.plans.extendLeagueGiftWeCouldNot') })
          : null}
        isPending={extend.isPending}
        label={displayString('page.plans.extendGiftLabel', { period: previewPeriod })}
        onExtend={(months) => void extend.run({ path: { id: league.id }, body: { months } }, { period: previewPeriod, displayPreferences })}
        testId="league-plan-extend"
      />
    </SectionCard>
  );
}

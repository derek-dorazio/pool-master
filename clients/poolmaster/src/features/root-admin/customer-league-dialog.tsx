import { explicitOrderValues, LeaguePlanOrder } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zUpdateCustomerLeaguePlanRequest } from '@poolmaster/contract/sdk/schemas';
import { useQuery } from '@tanstack/react-query';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { FormDialog, formatDateWords, useDisplayPreferences } from '@/features/shared/ui';
import { listCustomerLeaguesOptions, updateCustomerLeaguePlanMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { customerLeagueReads } from './use-customers-query';

const saveCustomerLeagueWrite = apiWrite(updateCustomerLeaguePlanMutation, {
  invalidates: () => [...customerLeagueReads(), ...leagueListReads()],
  refused: { fallback: displayString('page.rootAdmin.customerLeagueNotSaved') },
  log: { feature: 'root-admin-customer-leagues', action: 'customer-league.save' },
});

// The API reads an absent plan as "leave it as it is"; the form always shows one, so it requires it.
const customerLeagueSchema = zUpdateCustomerLeaguePlanRequest.required({ plan: true });

const PLANS = explicitOrderValues(LeaguePlanOrder).map((plan) => ({ value: plan, label: enumLabel('LeaguePlan', plan) }));

/**
 * Edits one league on Customers › Leagues: its plan, and how far its free preview runs, saved in
 * one request or not at all (#3132). The list's own read answers every league with all this form
 * shows, so the form takes its league from there; a link to a league that is gone opens nothing.
 */
export function CustomerLeagueDialog({ leagueId, onClose }: { leagueId: string; onClose: () => void }) {
  const preferences = useDisplayPreferences();
  const { data: league } = useQuery({
    ...listCustomerLeaguesOptions(),
    select: ({ leagues }) => leagues.find(({ id }) => id === leagueId),
  });
  if (league === undefined) return null;
  return (
    <FormDialog
      description={league.giftEndsAt === null
        ? displayString('page.rootAdmin.customerLeagueNoPreview')
        : displayString('page.rootAdmin.customerLeaguePreviewEnds', { date: formatDateWords(league.giftEndsAt, preferences, { timeStyle: null }) })}
      fields={(field) => [
        field.select('plan', { label: displayString('page.rootAdmin.customerLeaguesPlan'), options: PLANS }),
        field.number('extendRenewalMonths', {
          label: displayString('page.rootAdmin.customerLeagueExtend'),
          help: displayString('page.rootAdmin.customerLeagueExtendHelp'),
        }),
      ]}
      onClose={onClose}
      open
      // The API refuses a plan sent for an inactive league, even its own, so an unchanged one is left out.
      request={({ plan, ...extension }) => ({
        path: { id: league.id },
        body: plan === league.plan ? extension : { ...extension, plan },
      })}
      schema={customerLeagueSchema}
      testId="root-admin-customer-league"
      title={league.name}
      values={{ plan: league.plan, extendRenewalMonths: '' }}
      write={saveCustomerLeagueWrite}
    />
  );
}

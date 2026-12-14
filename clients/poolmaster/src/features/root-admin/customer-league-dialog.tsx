import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { explicitOrderValues, LeaguePlanOrder } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { updateCustomerLeaguePlan, type CustomerLeagueDto } from '@/lib/api';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { commissionerNames } from './customer-league-columns';
import { DateDisplay, DetailEditModal, FormField, LinkButton, Select, showToast } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { PREVIEW_EXTEND_MONTHS, previewExtendMonthsLabel } from '@/features/plans/preview-extend-months';
import {
  customerLeagueChange,
  customerLeagueFormSchema,
  customerLeagueFormValues,
  type CustomerLeagueChange,
  type CustomerLeagueFormValues,
} from './customer-league-edit';

/**
 * One league on Customers › Leagues (#1883): its Details, an Actions section that opens the league
 * itself, and Close and Edit. Edit changes the plan and moves the gifted preview's end, then comes
 * back to the view (rules/ux-rules.md §12 item 14).
 */
export function CustomerLeagueDialog({ league, onClose }: { league: CustomerLeagueDto; onClose: () => void }) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const testId = 'root-admin-customer-league-dialog';
  const form = useForm<CustomerLeagueFormValues>({
    resolver: zodResolver(customerLeagueFormSchema),
    defaultValues: customerLeagueFormValues(league),
    mode: 'onChange',
  });

  const saveMutation = useInvalidatingMutation({
    // One request (#3132): the plan and the preview's end are saved together or not at all.
    mutationFn: async ({ extendMonths, plan }: CustomerLeagueChange) => {
      const response = await updateCustomerLeaguePlan({
        path: { id: league.id },
        body: {
          ...(plan !== null ? { plan } : {}),
          ...(extendMonths !== null ? { extendRenewalMonths: extendMonths } : {}),
        },
      });
      if (!response.data) throwApiError(response.error, 'League plan save response is missing data.');
    },
    onSuccess: () => {
      showToast({ title: `Saved ${league.name}`, tone: 'success' });
      setMode('view');
    },
    invalidates: [QueryKeys.rootAdmin.manageLeagues, QueryKeys.leagues.all],
  });

  const cancelEdit = () => {
    form.reset(customerLeagueFormValues(league));
    saveMutation.reset();
    setMode('view');
  };

  return (
    <DetailEditModal
      actions={[{
        id: 'open-league',
        name: 'Open league',
        description: 'Goes to the league itself, as root admin.',
        control: (
          <LinkButton data-testid={`${testId}-open-league`} size="sm" to={buildLeaguePath(league.leagueCode)} variant="secondary">
            Open league ›
          </LinkButton>
        ),
        testId: `${testId}-action-open-league`,
      }]}
      canSave={form.formState.isValid && form.formState.isDirty}
      error={saveMutation.error}
      errorFallback="We could not save this league."
      facts={[
        { id: 'code', label: 'Code', value: league.leagueCode, testId: `${testId}-code` },
        { id: 'plan', label: 'Plan', value: enumLabel('LeaguePlan', league.plan), testId: `${testId}-plan` },
        {
          id: 'commissioners',
          label: 'Commissioners',
          value: commissionerNames(league),
          testId: `${testId}-commissioners`,
        },
        { id: 'members', label: 'Members', value: league.memberCount, testId: `${testId}-members` },
        { id: 'active-contests', label: 'Active contests', value: league.activeContestCount, testId: `${testId}-active-contests` },
        {
          id: 'preview',
          label: 'Preview',
          value: league.giftEndsAt === null ? 'None' : <>Ends <DateDisplay timeStyle={null} value={league.giftEndsAt} /></>,
          testId: `${testId}-preview`,
        },
      ]}
      isPending={saveMutation.isPending}
      mode={mode}
      onCancel={onClose}
      onCancelEdit={cancelEdit}
      onEdit={() => {
        form.reset(customerLeagueFormValues(league));
        setMode('edit');
      }}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSave={() => void form.handleSubmit((values) => saveMutation.mutate(customerLeagueChange(league, values)))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save"
      testId={testId}
      title={mode === 'view' ? league.name : `${league.name} · Edit`}
    >
      <div className="grid gap-4">
        <FormField label="Plan">
          <Select data-testid={`${testId}-plan-input`} {...form.register('plan')}>
            {explicitOrderValues(LeaguePlanOrder).map((plan) => <option key={plan} value={plan}>{enumLabel('LeaguePlan', plan)}</option>)}
          </Select>
        </FormField>
        <FormField help="Moves the end of the free preview to the months picked from today, and moves a league below the gifted plan up to it. An end already later stays as it is." label="Preview ends">
          <Select data-testid={`${testId}-extend-input`} {...form.register('extendMonths')}>
            <option value="">Keep as it is</option>
            {PREVIEW_EXTEND_MONTHS.map((months) => (
              <option key={months} value={String(months)}>
                {previewExtendMonthsLabel(months)}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
    </DetailEditModal>
  );
}

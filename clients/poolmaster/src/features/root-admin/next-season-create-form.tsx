import { formText } from '@/features/shared/ui/form-text';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { createSportLeagueSeason, type NextSportLeagueSeasonProposalResponse } from '@/lib/api';
import { useNextSeasonProposalQuery } from './use-next-season-proposal-query';
import {
  Button,
  DateTimeField,
  ErrorState,
  dateTimeLocalValueToIso,
  FormField,
  InlineError,
  Input,
  SectionCard,
  showToast,
  toDateTimeLocalValue,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { sportLeagueReads } from '@/features/contests/use-bracket-round-label';
import { syncFindingReads } from './sync-finding-reads';

const nextSeasonSchema = z.object({
  name: formText().min(1, 'A name is required'),
  championshipYear: z.string().regex(/^\d{4}$/, 'A four-digit year is required'),
  startsAt: z.string().min(1, 'Start is required'),
  endsAt: z.string().min(1, 'End is required'),
  providerSeasonId: formText().min(1, 'The provider\'s id is required'),
});

type NextSeasonValues = z.infer<typeof nextSeasonSchema>;

function valuesOf(proposal: NextSportLeagueSeasonProposalResponse | undefined, timeZone: string): NextSeasonValues {
  return {
    name: '',
    championshipYear: proposal?.championshipYear === null || proposal === undefined ? '' : String(proposal.championshipYear),
    startsAt: toDateTimeLocalValue(proposal?.startsAt ?? null, timeZone),
    endsAt: toDateTimeLocalValue(proposal?.endsAt ?? null, timeZone),
    providerSeasonId: '',
  };
}

/**
 * Adds the league's next Season (#1995). The admin enters its real-world facts, checked against
 * the league's published schedule; the API's proposal prefills the year and dates, and shows the
 * latest Season's name and provider id beside the inputs for reference only. Everything else the
 * API copies from the league's definitions. Dates are in the league's time zone.
 */
export function NextSeasonCreateForm({ sportLeagueId, timeZone }: { sportLeagueId: string; timeZone: string }) {
  const logger = getLogger().child({ feature: 'root-admin-next-season-create' });
  const proposalQuery = useNextSeasonProposalQuery(sportLeagueId);
  const proposal = proposalQuery.data;

  const form = useForm<NextSeasonValues>({
    resolver: zodResolver(nextSeasonSchema),
    defaultValues: valuesOf(undefined, timeZone),
  });
  const { reset } = form;
  useEffect(() => {
    if (proposal !== undefined) reset(valuesOf(proposal, timeZone));
  }, [proposal, reset, timeZone]);

  const createMutation = useInvalidatingMutation({
    mutationFn: async (values: NextSeasonValues) => {
      await createSportLeagueSeason({
        path: { sportLeagueId },
        body: {
          name: values.name,
          championshipYear: Number(values.championshipYear),
          startsAt: dateTimeLocalValueToIso(values.startsAt, timeZone) ?? values.startsAt,
          endsAt: dateTimeLocalValueToIso(values.endsAt, timeZone) ?? values.endsAt,
          providerSeasonId: values.providerSeasonId,
        },
      });
      return values.name;
    },
    // The league's "next Season missing" finding resolves with this write.
    invalidates: [...seasonReads(sportLeagueId), ...sportLeagueReads(sportLeagueId), ...syncFindingReads()],
    onSuccess: (name) => showToast({ title: `Added Season ${name}`, tone: 'success' }),
    onError: (error) => logger.warn({ action: 'season.create.failed', err: error }, 'Next Season creation was rejected'),
  });

  return (
    <SectionCard padded testId="root-admin-next-season-create" title="Add next Season">
      <form
        className="space-y-4"
        data-testid="root-admin-next-season-create-form"
        onSubmit={(e) => void form.handleSubmit((values) => createMutation.mutate(values))(e)}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField error={form.formState.errors.name?.message} helperText={proposal?.previousName ? `Latest: ${proposal.previousName}` : undefined} help="Enter the Season as the league and its provider name it. Its phases, competitions, slots, bracket seats and play-in links are copied from the league, and its events sync is queued." label="Season">
            <Input data-testid="root-admin-next-season-create-name" maxLength={32} {...form.register('name')} />
          </FormField>
          <FormField error={form.formState.errors.championshipYear?.message} label="Championship year">
            <Input data-testid="root-admin-next-season-create-year" inputMode="numeric" maxLength={4} {...form.register('championshipYear')} />
          </FormField>
          <FormField error={form.formState.errors.startsAt?.message} label="Starts">
            <DateTimeField data-testid="root-admin-next-season-create-start" {...form.register('startsAt')} />
          </FormField>
          <FormField error={form.formState.errors.endsAt?.message} label="Ends">
            <DateTimeField data-testid="root-admin-next-season-create-end" {...form.register('endsAt')} />
          </FormField>
          <FormField
            error={form.formState.errors.providerSeasonId?.message}
            helperText={proposal?.previousProviderSeasonId ? `Latest: ${proposal.previousProviderSeasonId}` : undefined}
            label="Provider season id"
          >
            <Input data-testid="root-admin-next-season-create-provider-season-id" maxLength={64} {...form.register('providerSeasonId')} />
          </FormField>
        </div>
        <div className="flex justify-end">
          <Button
            data-testid="root-admin-next-season-create-submit"
            isLoading={createMutation.isPending}
            type="submit"
            variant="secondary"
          >
            Add Season
          </Button>
        </div>
        {proposalQuery.isError ? (
          <ErrorState onRetry={() => void proposalQuery.refetch()} size="inline" testId="root-admin-next-season-create-proposal-error" />
        ) : null}
        {createMutation.isError ? (
          <InlineError>{extractErrorMessage(createMutation.error, { fallback: 'We could not add this Season.' })}</InlineError>
        ) : null}
      </form>
    </SectionCard>
  );
}

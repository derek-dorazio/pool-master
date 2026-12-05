import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { createSportLeagueSeason, getNextSportLeagueSeasonProposal, type NextSportLeagueSeasonProposalResponse } from '@/lib/api';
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
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

const nextSeasonSchema = z.object({
  name: z.string().trim().min(1, 'A name is required'),
  championshipYear: z.string().regex(/^\d{4}$/, 'A four-digit year is required'),
  startsAt: z.string().min(1, 'Start is required'),
  endsAt: z.string().min(1, 'End is required'),
  providerSeasonId: z.string().trim().min(1, 'The provider\'s id is required'),
});

type NextSeasonValues = z.infer<typeof nextSeasonSchema>;

/** The values the form starts from (#1995): the API's proposal, read once per league. */
function useNextSeasonProposalQuery(sportLeagueId: string) {
  return useQuery({
    queryKey: QueryKeys.sportLeagues.nextSeasonProposal(sportLeagueId),
    queryFn: async (): Promise<NextSportLeagueSeasonProposalResponse> => {
      const response = await getNextSportLeagueSeasonProposal({ path: { sportLeagueId } });
      if (!response.data) throwApiError(response.error, 'The next Season proposal response is missing data.');
      return response.data;
    },
    retry: false,
  });
}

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
      const response = await createSportLeagueSeason({
        path: { sportLeagueId },
        body: {
          name: values.name,
          championshipYear: Number(values.championshipYear),
          startsAt: dateTimeLocalValueToIso(values.startsAt, timeZone) ?? values.startsAt,
          endsAt: dateTimeLocalValueToIso(values.endsAt, timeZone) ?? values.endsAt,
          providerSeasonId: values.providerSeasonId,
        },
      });
      if (!response.data?.sportLeagueSeasonId) throwApiError(response.error, 'The Season creation response is missing data.');
      return values.name;
    },
    invalidates: [QueryKeys.sportLeagues.seasons(sportLeagueId), QueryKeys.sportLeagues.detail(sportLeagueId)],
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

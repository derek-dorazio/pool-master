import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { addSportLeagueSeasonProviderId, type SportLeagueSeasonDto } from '@/lib/api';
import { Button, FormField, InlineError, Input, Select, showToast } from '@/features/shared/ui';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { useSyncableProviderLeaguesQuery } from './use-syncable-provider-leagues-query';

const providerIdSchema = z.object({
  providerLeagueId: z.string().min(1, 'A provider league is required'),
  providerSeasonId: z.string().trim().min(1, 'The provider\'s id is required'),
});

type ProviderIdValues = z.infer<typeof providerIdSchema>;

/**
 * Enters a Season's id at another provider league the league is mapped to (#2596), as that
 * provider's feed names it. A Season added on this page has an id at the selected provider league
 * only, and a switch to another one waits until its id there is entered. Offers each provider
 * league the API lets the league re-map onto that has no id for the Season yet; shows nothing
 * when there is none.
 */
export function SeasonProviderIdForm({ season, sportLeagueId }: { season: SportLeagueSeasonDto; sportLeagueId: string }) {
  const logger = getLogger().child({ feature: 'root-admin-season-provider-id' });
  const providerLeaguesQuery = useSyncableProviderLeaguesQuery(sportLeagueId);
  const withId = new Set(season.providerMappings.map((mapping) => mapping.providerLeagueId));
  const options = (providerLeaguesQuery.data ?? []).filter((league) => league.remapTarget && !withId.has(league.providerLeagueId));

  const form = useForm<ProviderIdValues>({
    resolver: zodResolver(providerIdSchema),
    defaultValues: { providerLeagueId: '', providerSeasonId: '' },
  });

  const addMutation = useInvalidatingMutation({
    mutationFn: async (values: ProviderIdValues) => {
      const response = await addSportLeagueSeasonProviderId({
        path: { sportLeagueId, sportLeagueSeasonId: season.id },
        body: { providerLeagueId: values.providerLeagueId, providerSeasonId: values.providerSeasonId },
      });
      if (!response.data?.sportLeagueSeasonProviderMappingId) throwApiError(response.error, 'The Season provider id response is missing data.');
      return values.providerSeasonId;
    },
    invalidates: [QueryKeys.sportLeagues.seasons(sportLeagueId)],
    onSuccess: (providerSeasonId) => {
      form.reset();
      showToast({ title: `Added id ${providerSeasonId} to ${season.name}`, tone: 'success' });
    },
    onError: (error) => logger.warn({ action: 'season.providerId.failed', err: error }, 'A Season provider id was rejected'),
  });

  if (options.length === 0) return null;
  return (
    <form
      className="space-y-3"
      data-testid="root-admin-season-provider-id-form"
      onSubmit={(e) => void form.handleSubmit((values) => addMutation.mutate(values))(e)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          error={form.formState.errors.providerLeagueId?.message}
          help="Another provider league the league is mapped to with no id for this Season yet. Switching to it waits until the id is entered and re-mapping is run again from the league's settings."
          label="Provider league"
        >
          <Select data-testid="root-admin-season-provider-id-league" {...form.register('providerLeagueId')}>
            <option value="">Choose a provider league</option>
            {options.map((league) => (
              <option key={league.providerLeagueId} value={league.providerLeagueId}>{`${league.providerName} ${league.providerLeagueName}`}</option>
            ))}
          </Select>
        </FormField>
        <FormField error={form.formState.errors.providerSeasonId?.message} help="The Season's id as that provider's feed names it. Written once." label="Provider season id">
          <Input data-testid="root-admin-season-provider-id-value" maxLength={64} {...form.register('providerSeasonId')} />
        </FormField>
      </div>
      <div className="flex justify-end">
        <Button data-testid="root-admin-season-provider-id-submit" isLoading={addMutation.isPending} type="submit" variant="secondary">
          Add id
        </Button>
      </div>
      {addMutation.isError ? (
        <InlineError>{extractErrorMessage(addMutation.error, { fallback: 'We could not add this id.' })}</InlineError>
      ) : null}
    </form>
  );
}

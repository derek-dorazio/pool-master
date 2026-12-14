import { displayString } from '@poolmaster/shared/display-strings';
import { PointsProfileKind, PlanFeature } from '@poolmaster/shared/domain';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { UpdateLeagueCupSettingsRequestSchema } from '@poolmaster/shared/dto';
import { updateLeagueCupSettings, type ChampionshipProfilesResponse, type LeagueDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { formPageSave } from '@/lib/form-page-save';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/plan-locked-notice';
import { useChampionshipCalendarQuery, useChampionshipProfilesQuery } from './use-championship-query';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';
import { Checkbox, ChoiceCard, ChoiceCardText, FormField, FormPage, FormSection, Input, Notice, QueryState, Text, formatNumberList } from '@/features/shared/ui';
import {
  championshipProfileWords,
  customPlaces,
  parseCustomPoints,
  pointsProfileWords,
  previewRows,
  profileById,
  type CustomPointsLimits,
} from './cup-settings-view';

/** The form's choice for the league's own custom points, beside the platform profiles' ids. */
const CUSTOM_CHOICE = 'custom';

const CUP_NAME_MAX = requestMaxLength(UpdateLeagueCupSettingsRequestSchema.shape.cupName);

/** The form's checks, with the custom points bounds the profiles read sent. */
function championshipSettingsFormSchema(limits: CustomPointsLimits) {
  return z.object({
    cupName: z.string().trim().min(1, 'Championship name is required').max(CUP_NAME_MAX, `Championship name must be ${String(CUP_NAME_MAX)} characters or fewer`),
    pointsChoice: z.string().min(1),
    customPoints: z.string(),
    platformChampionshipProfileId: z.string().min(1),
    hallOfLameVisible: z.boolean(),
  }).superRefine((values, context) => {
    if (values.pointsChoice !== CUSTOM_CHOICE) {
      return;
    }
    const parsed = parseCustomPoints(values.customPoints, limits);
    if (parsed.error !== null) {
      context.addIssue({ code: 'custom', message: parsed.error, path: ['customPoints'] });
    }
  });
}

type ChampionshipSettingsFormValues = z.infer<ReturnType<typeof championshipSettingsFormSchema>>;

/**
 * Edit championships: the league championship's name, the points profile every cup and the
 * championship score on, which contests the championship counts, and whether the record book
 * shows its Hall of Lame. The choices and their previews come from the API (#2035). On a plan
 * without championship settings, the locked note instead; without the record book, no Hall of
 * Lame switch (#948).
 */
export function EditChampionshipSettingsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }
  // An inactive league is read-only; its settings page says why Edit is unavailable.
  if (!league.isActive) {
    return <Navigate replace to={buildLeagueAdminPath(league.leagueCode)} />;
  }
  if (!hasPlanFeature(league, PlanFeature.CUP_SETTINGS)) {
    return <PlanLockedNotice feature={PlanFeature.CUP_SETTINGS} managesLeague={viewer.managesLeague} leagueCode={league.leagueCode} />;
  }
  return <ChampionshipSettingsLoader league={league} />;
}

/** Reads the league's current year and what its settings pick from, then the form. */
function ChampionshipSettingsLoader({ league }: { league: LeagueDto }) {
  // The year the counts are for, and shown in front of the name, is the league's current one (#2021).
  const currentYear = useChampionshipCalendarQuery(league.id).data?.currentYear ?? null;
  const profilesQuery = useChampionshipProfilesQuery(league.id, currentYear);
  return (
    <QueryState error={displayString('page.championships.championshipSettingsWeCouldNot')} loading={displayString('page.championships.championshipSettingsLoadingTheChampionship')} query={profilesQuery} testId="edit-championships">
      {(profiles) => (
        // Keyed by the league so a background refetch never overwrites the draft
        // (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
        <ChampionshipSettingsForm currentYear={currentYear} key={league.id} league={league} profiles={profiles} />
      )}
    </QueryState>
  );
}

/** What the first places earn on the points chosen, so the commissioner sees what it pays. */
function PointsPreview({ places }: { places: readonly { place: number; points: number }[] | null }) {
  if (places === null) {
    return <Text as="p" data-testid="championship-points-preview-empty" variant="meta">{displayString('page.championships.championshipSettingsEnterTheCustom')}</Text>;
  }
  return (
    <div className="space-y-2" data-testid="championship-points-preview">
      <ol className="grid grid-cols-5 gap-2 text-center text-sm">
        {previewRows(places).map((row) => (
          <li className="rounded-xl bg-muted/40 px-2 py-2" data-testid={`championship-points-preview-${row.place}`} key={row.place}>
            <Text className="block" variant="caption">{row.place}</Text>
            <Text size="inherit" variant="value" weight="semibold">{row.points}</Text>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ChampionshipSettingsForm({ currentYear, league, profiles }: { currentYear: number | null; league: LeagueDto; profiles: ChampionshipProfilesResponse }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settingsPath = buildLeagueAdminPath(league.leagueCode);
  // The platform profiles are offered by name; the league's own custom points are the Custom choice.
  const platformProfiles = profiles.pointsProfiles.filter((profile) => profile.code !== null);
  const current = profileById(profiles.pointsProfiles, league.platformPointsProfileId);
  const form = useForm<ChampionshipSettingsFormValues>({
    resolver: zodResolver(championshipSettingsFormSchema(profiles)),
    defaultValues: {
      cupName: league.cupName,
      pointsChoice: current?.code === null ? CUSTOM_CHOICE : league.platformPointsProfileId,
      customPoints: current?.code === null ? formatNumberList(current.places.map((row) => row.points)) : '',
      platformChampionshipProfileId: league.platformChampionshipProfileId,
      hallOfLameVisible: league.hallOfLameVisible,
    },
  });
  const pointsChoice = form.watch('pointsChoice');
  const customPoints = form.watch('customPoints');
  const championshipChoice = form.watch('platformChampionshipProfileId');
  const cupName = form.watch('cupName').trim();
  const hallOfLameVisible = form.watch('hallOfLameVisible');
  const chosenProfile = profileById(platformProfiles, pointsChoice);
  const typed = pointsChoice === CUSTOM_CHOICE ? parseCustomPoints(customPoints, profiles) : null;
  const previewPlaces = typed === null ? chosenProfile?.preview ?? null : typed.points === null ? null : customPlaces(typed.points);
  const chosenCounting = profileById(profiles.championshipProfiles, championshipChoice);

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: ChampionshipSettingsFormValues) => {
      const isCustom = values.pointsChoice === CUSTOM_CHOICE;
      const response = await updateLeagueCupSettings({
        path: { id: league.id },
        body: {
          cupName: values.cupName,
          platformPointsProfileId: isCustom ? null : values.pointsChoice,
          // The resolver has checked the custom points; a picked profile sends none.
          customPoints: isCustom ? customPlaces(parseCustomPoints(values.customPoints, profiles).points ?? []) : null,
          platformChampionshipProfileId: values.platformChampionshipProfileId,
          hallOfLameVisible: values.hallOfLameVisible,
        },
      });
      if (!response.data?.league) {
        throwApiError(response.error, 'Championship settings response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
      void navigate(settingsPath);
    },
    // Open cups and the open year score on the profiles as they stand, and the championship is named by the cup name.
    invalidates: [QueryKeys.cups.all, QueryKeys.championship.all],
  });

  return (
    <FormPage
      cancelTo={settingsPath}
      {...formPageSave(form, saveMutation, displayString('page.championships.championshipSettingsWeCouldNot2'))}
      pendingLabel={displayString('page.championships.championshipSettingsSaving')}
      submitLabel={displayString('page.championships.championshipSettingsSaveSettings')}
      submitTestId="edit-championships-save"
      testId="edit-championships-page"
      title={displayString('page.championships.championshipSettingsEditChampionships')}
    >
      <FormSection
        help={cupName && currentYear !== null
          ? displayString('page.championships.settingsNameHelpExample', { year: currentYear, cup: cupName })
          : displayString('page.championships.settingsNameHelp')}
        testId="edit-championships-name-section"
        title={displayString('page.championships.championshipSettingsName')}
      >
        <FormField error={form.formState.errors.cupName?.message} id="edit-championships-name" label={displayString('page.championships.championshipSettingsChampionshipName')}>
          <Input
            data-testid="edit-championships-name"
            disabled={saveMutation.isPending}
            id="edit-championships-name"
            type="text"
            {...form.register('cupName')}
          />
        </FormField>
      </FormSection>

      <FormSection
        help={chosenProfile?.kind === PointsProfileKind.FIELD_BEATEN
          ? displayString('page.championships.settingsPointsHelpPreview', { n: profiles.previewEntryCount })
          : displayString('page.championships.settingsPointsHelp')}
        testId="edit-championships-points-section"
        title={displayString('page.championships.championshipSettingsPoints')}
      >
        <div aria-label={displayString('page.championships.championshipSettingsPoints')} className="grid gap-2" role="radiogroup">
          {platformProfiles.map((profile) => {
            const words = pointsProfileWords(profile);
            return (
              <ChoiceCard
                isDisabled={saveMutation.isPending}
                isSelected={profile.id === pointsChoice}
                key={profile.id}
                onSelect={() => form.setValue('pointsChoice', profile.id, { shouldDirty: true })}
                testId={`edit-championships-points-${profile.code ?? profile.id}`}
              >
                <ChoiceCardText description={words.description ?? undefined} label={words.name} />
              </ChoiceCard>
            );
          })}
          <ChoiceCard
            isDisabled={saveMutation.isPending}
            isSelected={pointsChoice === CUSTOM_CHOICE}
            onSelect={() => form.setValue('pointsChoice', CUSTOM_CHOICE, { shouldDirty: true })}
            testId="edit-championships-points-custom"
          >
            <ChoiceCardText description={displayString('page.championships.championshipSettingsYourOwnPoints')} label={displayString('page.championships.championshipSettingsCustom')} />
          </ChoiceCard>
        </div>

        {pointsChoice === CUSTOM_CHOICE ? (
          <FormField
            error={form.formState.errors.customPoints?.message}
            id="edit-championships-custom-points"
            label={displayString('page.championships.championshipSettingsCustomPoints')}
          >
            <Input
              data-testid="edit-championships-custom-points"
              disabled={saveMutation.isPending}
              id="edit-championships-custom-points"
              inputMode="numeric"
              placeholder="10, 6, 4, 3, 2, 1"
              type="text"
              {...form.register('customPoints')}
            />
          </FormField>
        ) : null}

        <div className="space-y-2">
          <Text as="div" variant="strong">{displayString('page.championships.championshipSettingsWhatEachPlace')}</Text>
          <PointsPreview places={previewPlaces} />
        </div>
      </FormSection>

      <FormSection
        help={currentYear === null
          ? displayString('page.championships.settingsCountedHelp')
          : displayString('page.championships.settingsCountedHelpYear', { year: currentYear })}
        testId="edit-championships-counting-section"
        title={displayString('page.championships.championshipSettingsContestsCounted')}
      >
        <div aria-label={displayString('page.championships.championshipSettingsContestsCounted')} className="grid gap-2" role="radiogroup">
          {profiles.championshipProfiles.map((profile) => {
            const words = championshipProfileWords(profile);
            return (
              <ChoiceCard
                isDisabled={saveMutation.isPending}
                isSelected={profile.id === championshipChoice}
                key={profile.id}
                onSelect={() => form.setValue('platformChampionshipProfileId', profile.id, { shouldDirty: true })}
                testId={`edit-championships-counting-${profile.code}`}
              >
                <ChoiceCardText
                  description={`${words.description ?? ''} ${displayString('page.championships.settingsCountedSoFar', { counted: profile.countedContestCount, final: profiles.finalContestCount })}`.trim()}
                  label={words.name}
                />
              </ChoiceCard>
            );
          })}
        </div>
        {chosenCounting !== null && chosenCounting.countedContestCount === 0 && profiles.finalContestCount > 0 ? (
          <Notice data-testid="championship-counting-none-note" tone="warning">
            {displayString('page.championships.championshipSettingsThisChoiceCounts')}
          </Notice>
        ) : null}
      </FormSection>

      <Notice data-testid="championship-points-change-note">
        {displayString('page.championships.championshipSettingsAChangeRescores')}
      </Notice>

      {hasPlanFeature(league, PlanFeature.RECORD_BOOK) ? (
        <FormSection
          help={displayString('page.championships.championshipSettingsTheRecordBook')}
          testId="edit-championships-record-book-section"
          title={displayString('page.championships.championshipSettingsRecordBook')}
        >
          <label className="flex items-center gap-3">
            <Checkbox
              checked={hallOfLameVisible}
              data-testid="edit-championships-hall-of-lame"
              disabled={saveMutation.isPending}
              onChange={(event) => form.setValue('hallOfLameVisible', event.target.checked, { shouldDirty: true })}
            />
            <Text variant="strong">{displayString('page.championships.championshipSettingsShowTheHall')}</Text>
          </label>
        </FormSection>
      ) : null}
    </FormPage>
  );
}

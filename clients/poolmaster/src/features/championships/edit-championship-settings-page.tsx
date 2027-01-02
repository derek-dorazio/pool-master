import { zUpdateLeagueChampionshipSettingsRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueFeatureSwitch, PointsProfileKind, PointsSource, PlanFeature } from '@poolmaster/contract';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { getLeagueQueryKey, listLeaguesQueryKey, updateLeagueChampionshipSettingsMutation, type ChampionshipProfilesResponse, type LeagueDto } from '@/lib/api';
import { formPageSave } from '@/lib/form-page-save';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { leagueContextReads } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath, buildLeaguePath, isOpenedFromSetupGuide } from '@/features/leagues/league-routing';
import { ActiveLeaguePage } from '@/features/leagues/active-league-page';
import { setupGuideReads } from '@/features/leagues/components';
import { planUnlocking } from '@/features/plans/plan-features';
import { PlanNote } from '@/features/plans/components';
import { championshipReads, useCurrentChampionshipYear, useChampionshipProfilesQuery } from './use-championship-query';
import { cupReads } from './use-cups-query';
import { Checkbox, ChoiceCard, ChoiceCardText, FormField, HandWiredFormPage, FormSection, Input, Notice, QueryState, Text, formatNumberList, formText, requestMaxLength } from '@/features/shared/ui';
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

const CUP_NAME_MAX = requestMaxLength(zUpdateLeagueChampionshipSettingsRequest.options[0].shape.cupName);

/** The form's checks, with the custom points bounds the profiles read sent. */
function championshipSettingsFormSchema(limits: CustomPointsLimits) {
  return z.object({
    isChampionshipOn: z.boolean(),
    areCupsOn: z.boolean(),
    cupName: formText()
      .min(1, { error: () => displayString('page.championships.championshipSettingsNameRequired') })
      .max(CUP_NAME_MAX, { error: () => displayString('page.championships.championshipSettingsNameTooLong', { max: CUP_NAME_MAX }) }),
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

const championshipSettingsWrite = apiWrite(updateLeagueChampionshipSettingsMutation, {
  // Open cups and the open year score on the profiles as they stand, and the championship is
  // named by the cup name. The first save does the setup guide's step. The answer is the league
  // alone, which is no read's whole answer, so the league's reads are asked again.
  invalidates: (answer, request) => [
    ...cupReads(request.path.id),
    ...championshipReads(request.path.id),
    ...setupGuideReads(request.path.id),
    ...leagueContextReads(answer.league.leagueCode),
    readsOf(getLeagueQueryKey, { path: { id: request.path.id } }),
    listLeaguesQueryKey(),
  ],
  saved: () => ({ title: displayString('page.championships.championshipSettingsSaved'), tone: 'success' }),
  log: { feature: 'edit-championship-settings-page', action: 'league.championshipSettings.save' },
});

type ChampionshipSettingsFormValues = z.infer<ReturnType<typeof championshipSettingsFormSchema>>;

/**
 * Championship settings: the one place to set up a league's championship and cups (#4123). Whether
 * each shows (#2667), the championship's name, the points profile every cup and the championship
 * score on, which contests the championship counts, and whether the record book shows its Hall of
 * Lame, all in one save. The choices and their previews come from the API (#2035). The page opens
 * on every plan: a setting the plan leaves out is disabled, with the lowest plan that has it.
 */
export function EditChampionshipSettingsPage() {
  return <ActiveLeaguePage>{(league) => <ChampionshipSettingsLoader league={league} />}</ActiveLeaguePage>;
}

/** Reads the league's current year and what its settings pick from, then the form. */
function ChampionshipSettingsLoader({ league }: { league: LeagueDto }) {
  // The year the counts are for, and shown in front of the name, is the league's current one (#2021).
  const currentYear = useCurrentChampionshipYear(league.id);
  const { data, error, errorUpdatedAt, isError, isFetching, isSuccess, refetch } = useChampionshipProfilesQuery(league.id, currentYear);
  // The form takes the league's points once, as it opens, so it opens on the API's latest answer:
  // after a save, the one still in the cache names the points the league was on before.
  const [isOpen, setIsOpen] = useState(false);
  const isLatest = !isFetching && isSuccess;
  if (isLatest && !isOpen) setIsOpen(true);
  const profilesQuery = { data: isOpen || isLatest ? data : undefined, error, errorUpdatedAt, isError, isFetching, refetch };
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
            <Text as="div" variant="caption">{row.place}</Text>
            <Text size="inherit" variant="value" weight="semibold">{row.points}</Text>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One of the page's on or off settings: its box, its name and what it is, and the plan note when the plan leaves it out. */
function OnOffSetting({ description, feature, isChecked, isPending, league, name, onChange, testId }: {
  description?: string;
  feature: PlanFeature;
  isChecked: boolean;
  isPending: boolean;
  league: LeagueDto;
  name: string;
  onChange: (isChecked: boolean) => void;
  testId: string;
}) {
  const unlockedBy = planUnlocking(league, feature);
  const isLocked = unlockedBy !== null;
  return (
    <div className="space-y-1">
      <label className="flex items-start gap-3">
        <Checkbox checked={isChecked} data-testid={testId} disabled={isPending || isLocked} onChange={(event) => onChange(event.target.checked)} />
        <div>
          <Text as="div" tone={isLocked ? 'muted' : undefined} variant="strong">{name}</Text>
          {description ? <Text as="div" variant="meta">{description}</Text> : null}
        </div>
      </label>
      {unlockedBy === null ? null : <PlanNote leagueCode={league.leagueCode} plan={unlockedBy} testId={`${testId}-plan`} />}
    </div>
  );
}

function ChampionshipSettingsForm({ currentYear, league, profiles }: { currentYear: number | null; league: LeagueDto; profiles: ChampionshipProfilesResponse }) {
  const navigate = useNavigate();
  const location = useLocation();
  // Save and Cancel go back to where the page was opened: League Home's setup guide, or League settings.
  const returnPath = isOpenedFromSetupGuide(location.state) ? buildLeaguePath(league.leagueCode) : buildLeagueAdminPath(league.leagueCode);
  const { currentPoints, pointsProfiles } = profiles;
  const form = useForm<ChampionshipSettingsFormValues>({
    resolver: zodResolver(championshipSettingsFormSchema(profiles)),
    defaultValues: {
      isChampionshipOn: league.championshipSwitch === LeagueFeatureSwitch.ON,
      areCupsOn: league.cupsSwitch === LeagueFeatureSwitch.ON,
      cupName: league.cupName,
      pointsChoice: currentPoints.pointsSource === PointsSource.CUSTOM ? CUSTOM_CHOICE : currentPoints.platformPointsProfileId,
      customPoints: currentPoints.pointsSource === PointsSource.CUSTOM ? formatNumberList(currentPoints.customPoints) : '',
      platformChampionshipProfileId: league.platformChampionshipProfileId,
      hallOfLameVisible: league.hallOfLameVisible,
    },
  });
  const pointsChoice = form.watch('pointsChoice');
  const customPoints = form.watch('customPoints');
  const championshipChoice = form.watch('platformChampionshipProfileId');
  const cupName = formText().parse(form.watch('cupName'));
  const hallOfLameVisible = form.watch('hallOfLameVisible');
  const isChampionshipOn = form.watch('isChampionshipOn');
  const areCupsOn = form.watch('areCupsOn');
  // The name, the points and the contests counted are one feature of the plan.
  const cupSettingsUnlockedBy = planUnlocking(league, PlanFeature.CUP_SETTINGS);
  const isCupSettingsLocked = cupSettingsUnlockedBy !== null;
  const cupSettingsNote = (testId: string) => (cupSettingsUnlockedBy === null
    ? null
    : <PlanNote leagueCode={league.leagueCode} plan={cupSettingsUnlockedBy} testId={testId} />);
  const chosenProfile = profileById(pointsProfiles, pointsChoice);
  const typed = pointsChoice === CUSTOM_CHOICE ? parseCustomPoints(customPoints, profiles) : null;
  const previewPlaces = typed === null ? chosenProfile?.preview ?? null : typed.points === null ? null : customPlaces(typed.points);
  const chosenCounting = profileById(profiles.championshipProfiles, championshipChoice);

  const save = useWrite(championshipSettingsWrite);
  const requestOf = (values: ChampionshipSettingsFormValues) => {
    // Points the plan locks go back as the league has them. The resolver has checked custom points.
    const points = isCupSettingsLocked
      ? currentPoints
      : values.pointsChoice === CUSTOM_CHOICE
        ? { pointsSource: PointsSource.CUSTOM, customPoints: parseCustomPoints(values.customPoints, profiles).points ?? [] }
        : { pointsSource: PointsSource.PROFILE, platformPointsProfileId: values.pointsChoice };
    return {
      path: { id: league.id },
      body: {
        championshipSwitch: values.isChampionshipOn ? LeagueFeatureSwitch.ON : LeagueFeatureSwitch.OFF,
        cupsSwitch: values.areCupsOn ? LeagueFeatureSwitch.ON : LeagueFeatureSwitch.OFF,
        cupName: values.cupName,
        ...points,
        platformChampionshipProfileId: values.platformChampionshipProfileId,
        hallOfLameVisible: values.hallOfLameVisible,
      },
    };
  };

  return (
    <HandWiredFormPage
      cancelTo={returnPath}
      {...formPageSave(form, save, {
        errorFallback: displayString('page.championships.championshipSettingsWeCouldNot2'),
        request: requestOf,
        then: () => void navigate(returnPath),
      })}
      pendingLabel={displayString('page.championships.championshipSettingsSaving')}
      submitLabel={displayString('page.championships.championshipSettingsSaveSettings')}
      submitTestId="edit-championships-save"
      testId="edit-championships-page"
      title={displayString('page.championships.championshipSettingsTitle')}
    >
      <FormSection help={displayString('page.leagues.switchesHelp')} testId="edit-championships-switches" title={displayString('page.leagues.switchesTitle')}>
        <OnOffSetting
          description={displayString('page.leagues.switchesChampionshipPitch', { cup: league.cupName })}
          feature={PlanFeature.CHAMPIONSHIP}
          isChecked={isChampionshipOn}
          isPending={save.isPending}
          league={league}
          name={displayString('page.leagues.switchesChampionship')}
          onChange={(isChecked) => form.setValue('isChampionshipOn', isChecked, { shouldDirty: true })}
          testId="edit-championships-championship"
        />
        <OnOffSetting
          description={displayString('page.leagues.switchesCupsPitch')}
          feature={PlanFeature.CUP_STANDINGS}
          isChecked={areCupsOn}
          isPending={save.isPending}
          league={league}
          name={displayString('page.leagues.switchesCups')}
          onChange={(isChecked) => form.setValue('areCupsOn', isChecked, { shouldDirty: true })}
          testId="edit-championships-cups"
        />
        {isChampionshipOn && areCupsOn ? null : (
          <Notice data-testid="edit-championships-off-note">{displayString('page.leagues.switchesOffNote')}</Notice>
        )}
      </FormSection>

      <FormSection
        help={cupName && currentYear !== null
          ? displayString('page.championships.settingsNameHelpExample', { year: currentYear, cup: cupName })
          : displayString('page.championships.settingsNameHelp')}
        testId="edit-championships-name-section"
        title={displayString('page.championships.championshipSettingsName')}
      >
        {cupSettingsNote('edit-championships-name-plan')}
        <FormField error={form.formState.errors.cupName?.message} id="edit-championships-name" label={displayString('page.championships.championshipSettingsChampionshipName')}>
          <Input
            data-testid="edit-championships-name"
            disabled={save.isPending || isCupSettingsLocked}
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
        {cupSettingsNote('edit-championships-points-plan')}
        <div aria-label={displayString('page.championships.championshipSettingsPoints')} className="grid gap-2" role="radiogroup">
          {pointsProfiles.map((profile) => {
            const words = pointsProfileWords(profile);
            return (
              <ChoiceCard
                isDisabled={save.isPending || isCupSettingsLocked}
                isSelected={profile.id === pointsChoice}
                key={profile.id}
                onSelect={() => form.setValue('pointsChoice', profile.id, { shouldDirty: true })}
                testId={`edit-championships-points-${profile.code}`}
              >
                <ChoiceCardText description={words.description ?? undefined} label={words.name} />
              </ChoiceCard>
            );
          })}
          <ChoiceCard
            isDisabled={save.isPending || isCupSettingsLocked}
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
              disabled={save.isPending || isCupSettingsLocked}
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
        {cupSettingsNote('edit-championships-counting-plan')}
        <div aria-label={displayString('page.championships.championshipSettingsContestsCounted')} className="grid gap-2" role="radiogroup">
          {profiles.championshipProfiles.map((profile) => {
            const words = championshipProfileWords(profile);
            return (
              <ChoiceCard
                isDisabled={save.isPending || isCupSettingsLocked}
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

      <FormSection
        help={displayString('page.championships.championshipSettingsTheRecordBook')}
        testId="edit-championships-record-book-section"
        title={displayString('page.championships.championshipSettingsRecordBook')}
      >
        <OnOffSetting
          feature={PlanFeature.RECORD_BOOK}
          isChecked={hallOfLameVisible}
          isPending={save.isPending}
          league={league}
          name={displayString('page.championships.championshipSettingsShowTheHall')}
          onChange={(isChecked) => form.setValue('hallOfLameVisible', isChecked, { shouldDirty: true })}
          testId="edit-championships-hall-of-lame"
        />
      </FormSection>
    </HandWiredFormPage>
  );
}

import { zUpdateLeagueChampionshipSettingsRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { LeagueFeatureSwitch, PointsProfileKind, PointsSource, PlanFeature } from '@poolmaster/contract';
import { useLocation, useNavigate, useParams } from 'react-router';
import { getLeagueQueryKey, listLeaguesQueryKey, updateLeagueChampionshipSettingsMutation, type ChampionshipProfilesResponse, type LeagueDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueContextReads } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath, buildLeaguePath, isOpenedFromSetupGuide } from '@/features/leagues/league-routing';
import { setupGuideReads } from '@/features/leagues/components';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import { planUnlocking } from '@/features/plans/plan-features';
import { FormPage, PageByRead, refusalOf } from '@/features/shared/ui';
import type { StatedRefusal } from '@/features/shared/ui';
import { championshipProfilesQueryOptions, championshipReads, useCurrentChampionshipYear } from './use-championship-query';
import { cupReads } from './use-cups-query';
import { championshipProfileWords, pointsProfileWords, previewRows } from './cup-settings-view';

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
  refused: { fallback: displayString('page.championships.championshipSettingsWeCouldNot2') },
  log: { feature: 'edit-championship-settings-page', action: 'league.championshipSettings.save' },
});

const SWITCH_OPTIONS = [LeagueFeatureSwitch.ON, LeagueFeatureSwitch.OFF].map((value) => ({
  value,
  get label() {
    return enumLabel('LeagueFeatureSwitch', value);
  },
}));

/** The line naming the plan that has a setting the league's plan leaves out; undefined when it has it. */
function lockedBy(league: LeagueDto, feature: PlanFeature): string | undefined {
  const plan = planUnlocking(league, feature);
  return plan === null ? undefined : displayString('page.leagues.settingsIncludedWith', { plan: enumLabel('LeaguePlan', plan) });
}

/** What each place earns, on one line: "1st 10 · 2nd 6". */
function placesLine(places: readonly { place: number; points: number | string }[]): string {
  return previewRows(places).map(({ place, points }) => `${place} ${points}`).join(' · ');
}

/**
 * Championship settings: the one place to set up a league's championship and cups (#4123). Whether
 * each shows (#2667), the championship's name, the points every cup and the championship score on,
 * which contests the championship counts, and whether the record book shows its Hall of Lame, all
 * in one save. The choices and their previews come from the API (#2035). The page opens on every
 * plan: a setting the plan leaves out is locked at what is saved, naming the lowest plan with it.
 */
export function EditChampionshipSettingsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const leagueId = useLeagueContext(leagueCode).league?.id ?? '';
  // The year the counts are for, and shown in front of the name, is the league's current one (#2021).
  const currentYear = useCurrentChampionshipYear(leagueId);
  const back = { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } };
  return (
    <PageByRead
      failed={displayString('page.championships.championshipSettingsWeCouldNot')}
      loading={displayString('page.championships.championshipSettingsLoadingTheChampionship')}
      reads={{ context: leagueContextQueryOptions(leagueCode), profiles: championshipProfilesQueryOptions(leagueId, currentYear) }}
      testId="edit-championships"
      wayBack={{ context: back, profiles: back }}
    >
      {({ context: { changeRefusal, league }, profiles }) => (
        // Keyed by the league so another league starts its own form.
        <ChampionshipSettingsForm currentYear={currentYear} key={league.id} league={league} profiles={profiles} refusal={refusalOf('LeagueChangeRefusal', changeRefusal)} />
      )}
    </PageByRead>
  );
}

function ChampionshipSettingsForm({ currentYear, league, profiles, refusal }: { currentYear: number | null; league: LeagueDto; profiles: ChampionshipProfilesResponse; refusal: StatedRefusal | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  // Save and Cancel go back to where the page was opened: League Home's setup guide, or League settings.
  const returnPath = isOpenedFromSetupGuide(location.state) ? buildLeaguePath(league.leagueCode) : buildLeagueAdminPath(league.leagueCode);
  const { championshipProfiles, currentPoints, finalContestCount, pointsProfiles, previewEntryCount } = profiles;
  // The name, the points and the contests counted are one feature of the plan.
  const cupSettingsLocked = lockedBy(league, PlanFeature.CUP_SETTINGS);
  const championshipLocked = lockedBy(league, PlanFeature.CHAMPIONSHIP);
  const cupsLocked = lockedBy(league, PlanFeature.CUP_STANDINGS);
  const recordBookLocked = lockedBy(league, PlanFeature.RECORD_BOOK);
  const isAnyLocked = [cupSettingsLocked, championshipLocked, cupsLocked, recordBookLocked].some((line) => line !== undefined);

  /** The line under Points: what the chosen profile, or the points typed, pay each place. */
  const pointsLine = (profileId: string, isCustom: boolean, typed: readonly (number | string)[]): string => {
    if (isCustom) {
      return typed.length === 0
        ? displayString('page.championships.championshipSettingsEnterTheCustom')
        : placesLine(typed.map((points, index) => ({ place: index + 1, points })));
    }
    const chosen = pointsProfiles.find((profile) => profile.id === profileId);
    if (chosen === undefined) return '';
    const line = placesLine(chosen.preview);
    // Field-beaten points depend on how many entered, so the line says the field it is for.
    return chosen.kind === PointsProfileKind.FIELD_BEATEN ? displayString('page.championships.pointsPreviewOfField', { n: previewEntryCount, line }) : line;
  };

  return (
    <FormPage
      cancelTo={returnPath}
      fields={(field) => [
        field.section({ title: displayString('page.leagues.switchesTitle'), help: displayString('page.leagues.switchesHelp') }, [
          field.choice('championshipSwitch', {
            label: displayString('page.leagues.switchesChampionship'),
            locked: championshipLocked,
            options: SWITCH_OPTIONS,
            helperText: ({ championshipSwitch }) => (championshipSwitch === LeagueFeatureSwitch.OFF
              ? displayString('page.leagues.switchesOffNote')
              : displayString('page.leagues.switchesChampionshipPitch', { cup: league.cupName })),
          }),
          field.choice('cupsSwitch', {
            label: displayString('page.leagues.switchesCups'),
            locked: cupsLocked,
            options: SWITCH_OPTIONS,
            helperText: ({ cupsSwitch }) => displayString(cupsSwitch === LeagueFeatureSwitch.OFF ? 'page.leagues.switchesOffNote' : 'page.leagues.switchesCupsPitch'),
          }),
        ]),
        field.section({
          title: displayString('page.championships.championshipSettingsName'),
          help: currentYear !== null
            ? displayString('page.championships.settingsNameHelpExample', { year: currentYear, cup: league.cupName })
            : displayString('page.championships.settingsNameHelp'),
        }, [
          field.text('cupName', { label: displayString('page.championships.championshipSettingsChampionshipName'), locked: cupSettingsLocked }),
        ]),
        field.section({ title: displayString('page.championships.championshipSettingsPoints'), help: displayString('page.championships.settingsPointsHelp') }, [
          field.choice('pointsSource', {
            label: displayString('page.championships.settingsPointsLabel'),
            locked: cupSettingsLocked,
            look: 'cards',
            options: [
              ...pointsProfiles.map((profile) => {
                const words = pointsProfileWords(profile);
                return { value: PointsSource.PROFILE, sets: { field: 'platformPointsProfileId' as const, value: profile.id }, label: words.name, description: words.description ?? undefined };
              }),
              { value: PointsSource.CUSTOM, label: displayString('page.championships.championshipSettingsCustom'), description: displayString('page.championships.championshipSettingsYourOwnPoints') },
            ],
            helperText: ({ customPoints, platformPointsProfileId, pointsSource }) => pointsLine(platformPointsProfileId, pointsSource === PointsSource.CUSTOM, customPoints),
          }),
          field.numbers('customPoints', { label: displayString('page.championships.championshipSettingsCustomPoints'), locked: cupSettingsLocked }),
        ]),
        field.section({
          title: displayString('page.championships.championshipSettingsContestsCounted'),
          help: currentYear === null
            ? displayString('page.championships.settingsCountedHelp')
            : displayString('page.championships.settingsCountedHelpYear', { year: currentYear }),
        }, [
          field.choice('platformChampionshipProfileId', {
            label: displayString('page.championships.settingsCountedLabel'),
            locked: cupSettingsLocked,
            look: 'cards',
            options: championshipProfiles.map((profile) => {
              const words = championshipProfileWords(profile);
              const soFar = displayString('page.championships.settingsCountedSoFar', { counted: profile.countedContestCount, final: finalContestCount });
              return { value: profile.id, label: words.name, description: `${words.description ?? ''} ${soFar}`.trim() };
            }),
            helperText: ({ platformChampionshipProfileId }) => {
              const countsNone = finalContestCount > 0 && championshipProfiles.find((profile) => profile.id === platformChampionshipProfileId)?.countedContestCount === 0;
              const rescores = displayString('page.championships.championshipSettingsAChangeRescores');
              return countsNone ? `${displayString('page.championships.championshipSettingsThisChoiceCounts')} ${rescores}` : rescores;
            },
          }),
        ]),
        field.section({ title: displayString('page.championships.championshipSettingsRecordBook'), help: displayString('page.championships.championshipSettingsTheRecordBook') }, [
          field.yesNo('hallOfLameVisible', { label: displayString('page.championships.championshipSettingsShowTheHall'), locked: recordBookLocked }),
        ]),
      ]}
      key={league.id}
      otherWay={isAnyLocked ? { label: displayString('page.shared.lockedSeePlans'), to: pathTo('leaguePlan', { leagueCode: league.leagueCode }) } : undefined}
      refusal={refusal}
      request={(values) => ({ path: { id: league.id }, body: values })}
      schema={zUpdateLeagueChampionshipSettingsRequest}
      testId="edit-championships"
      then={() => void navigate(returnPath)}
      title={displayString('page.championships.championshipSettingsTitle')}
      values={{
        championshipSwitch: league.championshipSwitch,
        cupsSwitch: league.cupsSwitch,
        cupName: league.cupName,
        pointsSource: currentPoints.pointsSource,
        platformPointsProfileId: 'platformPointsProfileId' in currentPoints ? currentPoints.platformPointsProfileId : '',
        customPoints: 'customPoints' in currentPoints ? currentPoints.customPoints : [],
        platformChampionshipProfileId: league.platformChampionshipProfileId,
        hallOfLameVisible: league.hallOfLameVisible,
      }}
      write={championshipSettingsWrite}
    />
  );
}

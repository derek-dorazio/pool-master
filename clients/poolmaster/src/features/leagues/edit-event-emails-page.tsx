import { displayString } from '@poolmaster/contract/display-strings';
import { useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { EventEmailDelivery, LeagueStatus } from '@poolmaster/contract';
import { Star } from 'lucide-react';
import { updateLeagueEventEmailSettingsMutation, type LeagueDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import {
  Button,
  ChoiceCard,
  ChoiceCardText,
  HandWiredFormPage,
  FormSection,
  Icon,
  LockedSection,
  QueryState,
  SectionRow,
  SectionRows,
  Stack,
  Text,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import {
  EVENT_EMAIL_DELIVERIES,
  EVENT_EMAIL_DELIVERY_COPY,
  describeFavoriteSportsPage,
  groupEventEmailSportLeagues,
  weeklyDigestUnlockedBy,
  type EventEmailSport,
} from './event-emails-view';
import { IncludedWithPlan, PlanNote } from '@/features/plans/components';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueReads } from './league-cache';
import { buildLeagueAdminPath } from './league-routing';
import { useLeagueContext } from './use-league-context';
import { createContestMenuReads } from '@/features/contests/create-contest/use-create-contest-menu-query';
import { useLeagueSettingsQuery, leagueSettingsReads } from './use-league-settings-query';

const favoriteSportsWrite = apiWrite(updateLeagueEventEmailSettingsMutation, {
  // The league (its delivery choice), the League settings read, and Create contest's menu, whose
  // "Your leagues" group lists them.
  invalidates: (answer, request) => [
    ...leagueReads(answer.league),
    ...leagueSettingsReads(request.path.id),
    ...createContestMenuReads(request.path.id),
  ],
  saved: () => ({ title: displayString('page.leagues.favoriteSportsSaved'), tone: 'success' }),
  log: { feature: 'edit-event-emails-page', action: 'league.eventEmails.save' },
});

/**
 * Favorite sports (#2709, was Edit event emails #851): the league's favorite sport leagues,
 * starred in groups by sport, and how its commissioners hear about upcoming events. Favorites
 * never restrict anything: they come first, Create contest opens on the first one's sport, and
 * on a plan with event emails the commissioners are emailed about favorites only (no favorites:
 * every sport league). Every plan can choose favorites; the delivery choice is greyed, with the
 * plan that has it, on a plan without the weekly digest (#4123).
 */
export function EditEventEmailsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league } = useLeagueContext(leagueCode);
  const sportLeaguesQuery = useSportLeaguesQuery();
  const settingsQuery = useLeagueSettingsQuery(league?.id ?? '', { enabled: league?.status === LeagueStatus.ACTIVE });
  const sports = useMemo(() => groupEventEmailSportLeagues(sportLeaguesQuery.data ?? []), [sportLeaguesQuery.data]);

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }
  // An inactive league is read-only; its settings page says why Edit is unavailable.
  if (league.status !== LeagueStatus.ACTIVE) {
    return <Navigate replace to={buildLeagueAdminPath(league.leagueCode)} />;
  }
  // The plan that has the event emails, when the league's has none.
  const eventEmailsUnlockedBy = league.planEntitlements.favoriteSportEmailsUnlockedBy;
  // Keyed by the league so a background refetch never overwrites the draft
  // (rules/react-ui-rules.md §5 Server Data Form-State Hazard). Nothing to save until the sport
  // leagues and the favorites are in.
  return (
    <QueryState
      empty={displayString('page.leagues.editEventThereAreNo')}
      error={extractErrorMessage(sportLeaguesQuery.error, { fallback: displayString('page.leagues.eventEmailsLoadFailed') })}
      isEmpty={(sportLeagues) => sportLeagues.length === 0}
      loading={displayString('page.leagues.editEventLoadingSportLeagues')}
      query={sportLeaguesQuery}
      testId="edit-event-emails"
    >
      {() => (
        <QueryState
          error={extractErrorMessage(settingsQuery.error, { fallback: displayString('page.leagues.favoriteSportsLoadFailed') })}
          loading={displayString('page.leagues.editEventLoadingSportLeagues')}
          query={settingsQuery}
          testId="edit-event-emails-favorites"
        >
          {(settings) => (
            <Stack gap="section">
              <FavoriteSportsForm comingUpEmailLeadDays={settings.comingUpEmailLeadDays} favoriteSportLeagueIds={settings.favoriteSportLeagueIds} key={league.id} league={league} sports={sports} />
              {eventEmailsUnlockedBy === null ? null : (
                <LockedSection plansTo={pathTo('leaguePlan', { leagueCode })} testId="edit-event-emails-locked" title={displayString('page.leagues.editEventEventEmails')}>
                  <IncludedWithPlan plan={eventEmailsUnlockedBy} />
                </LockedSection>
              )}
            </Stack>
          )}
        </QueryState>
      )}
    </QueryState>
  );
}

function FavoriteSportsForm({ comingUpEmailLeadDays, favoriteSportLeagueIds, league, sports }: { comingUpEmailLeadDays: number; favoriteSportLeagueIds: readonly string[]; league: LeagueDto; sports: EventEmailSport[] }) {
  const navigate = useNavigate();
  const { locale } = useDisplayPreferences();
  const settingsPath = buildLeagueAdminPath(league.leagueCode);
  // A favorite no longer listed (its sport league is not active) stays a favorite: the save sends it back.
  const [favorites, setFavorites] = useState(() => new Set(favoriteSportLeagueIds));
  const digestUnlockedBy = weeklyDigestUnlockedBy(league);
  const offersDigest = digestUnlockedBy === null;
  // On a plan without the digest, a saved digest choice goes back to an email for each event.
  const [delivery, setDelivery] = useState<EventEmailDelivery>(() => (offersDigest ? league.eventEmailDelivery : EventEmailDelivery.PER_EVENT));

  const toggleFavorite = (id: string) => {
    setFavorites((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const save = useWrite(favoriteSportsWrite);
  const saveSettings = async () => {
    const outcome = await save.run({
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [...favorites], eventEmailDelivery: delivery },
    });
    if (outcome.saved) void navigate(settingsPath);
  };
  const isPending = save.isPending;

  return (
    <HandWiredFormPage
      cancelTo={settingsPath}
      help={describeFavoriteSportsPage(league, formatNumber(comingUpEmailLeadDays, locale))}
      errorMessage={save.error !== null
        ? extractErrorMessage(save.error, { fallback: displayString('page.leagues.favoriteSportsSaveFailed') })
        : null}
      isPending={isPending}
      onSubmit={(event) => {
        event.preventDefault();
        void saveSettings();
      }}
      pendingLabel={displayString('page.leagues.editEventSaving')}
      submitLabel={displayString('page.leagues.editEventSaveSettings')}
      submitTestId="edit-event-emails-save"
      testId="edit-event-emails-page"
      title={displayString('page.leagues.favoriteSportsTitle')}
    >
      <FormSection
        help={displayString('page.leagues.favoriteSportsHelp')}
        testId="edit-event-emails-leagues"
        title={displayString('page.leagues.favoriteSportsSection')}
      >
        <div className="flex flex-wrap gap-2">
          <Button data-testid="edit-event-emails-none" disabled={isPending || favorites.size === 0} onClick={() => setFavorites(new Set())} size="sm" type="button" variant="secondary">
            {displayString('page.leagues.favoriteSportsClear')}
          </Button>
        </div>

        {sports.map((sport) => {
          const favoriteCount = sport.sportLeagues.filter((sportLeague) => favorites.has(sportLeague.id)).length;
          return (
            // A sport's header row and count over its sport leagues' rows: no card inside the
            // form's card.
            <div
              aria-label={sport.name}
              data-testid={`edit-event-emails-sport-${sport.sport}`}
              key={sport.sport}
              role="group"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
                <Text variant="label">{sport.name}</Text>
                <Text data-testid={`edit-event-emails-sport-${sport.sport}-count`} variant="caption">
                  {displayString('page.leagues.favoriteSportsCount', { n: formatNumber(favoriteCount, locale), count: favoriteCount })}
                </Text>
              </div>
              <SectionRows>
                {sport.sportLeagues.map((sportLeague) => {
                  const isFavorite = favorites.has(sportLeague.id);
                  return (
                    <SectionRow
                      control={(
                        <Button
                          aria-label={displayString('page.leagues.favoriteSportsToggle', { name: sportLeague.name })}
                          aria-pressed={isFavorite}
                          data-testid={`edit-event-emails-league-${sportLeague.id}`}
                          disabled={isPending}
                          onClick={() => toggleFavorite(sportLeague.id)}
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          <Icon fill={isFavorite ? 'currentColor' : 'none'} icon={Star} size={18} tone={isFavorite ? 'primary' : 'muted'} />
                        </Button>
                      )}
                      isSelected={isFavorite}
                      key={sportLeague.id}
                      name={sportLeague.name}
                      testId={`edit-event-emails-row-${sportLeague.id}`}
                    />
                  );
                })}
              </SectionRows>
            </div>
          );
        })}
      </FormSection>

      <FormSection testId="edit-event-emails-delivery" title={displayString('page.leagues.editEventHowYouGet')}>
        {digestUnlockedBy === null ? null : <PlanNote leagueCode={league.leagueCode} plan={digestUnlockedBy} testId="edit-event-emails-delivery-plan" />}
        <div aria-label={displayString('page.leagues.editEventHowYouGet')} className="grid gap-2" role="radiogroup">
          {EVENT_EMAIL_DELIVERIES.map((option) => (
            <ChoiceCard
              isDisabled={isPending || !offersDigest}
              isSelected={option === delivery}
              key={option}
              onSelect={() => setDelivery(option)}
              testId={`edit-event-emails-delivery-${option}`}
            >
              <ChoiceCardText description={EVENT_EMAIL_DELIVERY_COPY[option].description} label={EVENT_EMAIL_DELIVERY_COPY[option].label} />
            </ChoiceCard>
          ))}
        </div>
      </FormSection>
    </HandWiredFormPage>
  );
}

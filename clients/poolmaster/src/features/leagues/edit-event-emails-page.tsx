import { useParams } from 'react-router';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zUpdateLeagueEventEmailSettingsRequest } from '@poolmaster/contract/sdk/schemas';
import { updateLeagueEventEmailSettingsMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { IncludedWithPlan } from '@/features/plans/components';
import { createContestMenuReads } from '@/features/contests/create-contest/use-create-contest-menu-query';
import { formatNumber, FormPage, LockedSection, Page, refusalOf, useDisplayPreferences } from '@/features/shared/ui';
import { describeFavoriteSportsPage, EVENT_EMAIL_DELIVERIES, EVENT_EMAIL_DELIVERY_COPY, weeklyDigestUnlockedBy } from './event-emails-view';
import { leagueReads } from './league-cache';
import { leagueContextQueryOptions, useLeagueContext } from './use-league-context';
import { leagueSettingsQueryOptions, leagueSettingsReads } from './use-league-settings-query';

const favoriteSportsWrite = apiWrite(updateLeagueEventEmailSettingsMutation, {
  // The league (its delivery choice), the League settings read, and Create contest's menu, whose
  // "Your leagues" group lists them.
  invalidates: (answer, request) => [
    ...leagueReads(answer.league),
    ...leagueSettingsReads(request.path.id),
    ...createContestMenuReads(request.path.id),
  ],
  saved: () => ({ title: displayString('page.leagues.favoriteSportsSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.favoriteSportsSaveFailed') },
  log: { feature: 'edit-event-emails-page', action: 'league.eventEmails.save' },
});

/**
 * Favorite sports (#2709, was Edit event emails #851): the league's favorite sport leagues,
 * ticked in one list in the platform's order, and how its commissioners hear about upcoming
 * events, saved together. Favorites never restrict anything: they come first, Create contest
 * opens on the first one's sport, and on a plan with event emails the commissioners are emailed
 * about favorites only (no favorites: every sport league). Every plan can choose favorites; on a
 * plan without the weekly digest the delivery choice is locked at what is saved (#4123).
 */
export function EditEventEmailsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { locale } = useDisplayPreferences();
  const leagueId = useLeagueContext(leagueCode).league?.id ?? '';
  const back = { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } };
  return (
    <Page
      failed={displayString('page.leagues.favoriteSportsLoadFailed')}
      header={() => ({ title: displayString('page.leagues.favoriteSportsTitle') })}
      loading={displayString('page.leagues.editEventLoadingSportLeagues')}
      reads={{ context: leagueContextQueryOptions(leagueCode), settings: leagueSettingsQueryOptions(leagueId) }}
      testId="edit-event-emails-page"
      wayBack={{ context: back, settings: back }}
    >
      {({ context: { changeRefusal, league }, settings }) => {
        const digestUnlockedBy = weeklyDigestUnlockedBy(league);
        // The plan that has the event emails, when the league's has none.
        const eventEmailsUnlockedBy = league.planEntitlements.favoriteSportEmailsUnlockedBy;
        return (
          <>
            <FormPage
              fields={(field) => [
                field.checks('favoriteSportLeagueIds', {
                  label: displayString('page.leagues.favoriteSportsSection'),
                  help: displayString('page.leagues.favoriteSportsHelp'),
                  helperText: settings.choosableSportLeagues.length === 0 ? displayString('page.leagues.editEventThereAreNo') : undefined,
                  options: settings.choosableSportLeagues.map(({ id, name }) => ({ value: id, label: name })),
                }),
                field.choice('eventEmailDelivery', {
                  label: displayString('page.leagues.editEventHowYouGet'),
                  look: 'cards',
                  locked: digestUnlockedBy === null ? undefined : displayString('page.leagues.settingsIncludedWith', { plan: enumLabel('LeaguePlan', digestUnlockedBy) }),
                  options: EVENT_EMAIL_DELIVERIES.map((value) => ({ value, ...EVENT_EMAIL_DELIVERY_COPY[value] })),
                }),
              ]}
              help={describeFavoriteSportsPage(league, formatNumber(settings.comingUpEmailLeadDays, locale))}
              inSection
              key={league.id}
              refusal={refusalOf('LeagueChangeRefusal', changeRefusal)}
              request={(values) => ({ path: { id: league.id }, body: values })}
              savedValues={(answer) => ({ favoriteSportLeagueIds: answer.favoriteSportLeagueIds, eventEmailDelivery: answer.league.eventEmailDelivery })}
              schema={zUpdateLeagueEventEmailSettingsRequest}
              testId="edit-event-emails"
              title={displayString('page.leagues.favoriteSportsFormTitle')}
              values={{ favoriteSportLeagueIds: settings.favoriteSportLeagueIds, eventEmailDelivery: league.eventEmailDelivery }}
              write={favoriteSportsWrite}
            />
            {eventEmailsUnlockedBy === null ? null : (
              <LockedSection plansTo={pathTo('leaguePlan', { leagueCode })} testId="edit-event-emails-locked" title={displayString('page.leagues.editEventEventEmails')}>
                <IncludedWithPlan plan={eventEmailsUnlockedBy} />
              </LockedSection>
            )}
          </>
        );
      }}
    </Page>
  );
}

import { useMemo } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { LeagueRole, PlanCap, PlanFeature, LeagueStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import {
  formatDateDisplay,
  IconAvatar,
  LinkButton,
  loadingText,
  LockedSection,
  Notice,
  PageHeader,
  SectionBody,
  SectionCard,
  SectionRow,
  SectionRows,
  SectionStack,
  Text,
  useDisplayPreferences,
  WebAddressBox,
} from '@/features/shared/ui';
import { LeaguePaymentsSection } from '@/features/billing/payment-history-sections';
import { IncludedWithPlan, PlanNote } from '@/features/plans/plan-note';
import { ExtendLeagueGift } from '@/features/plans/extend-league-gift';
import { useAuth } from '@/features/auth/auth-context';
import {
  EVENT_EMAIL_DELIVERY_COPY,
  EVENT_EMAIL_FEATURES,
  describeFavoriteSportLeagues,
  describeFavoriteSportsSection,
  hasEventEmails,
  hasWeeklyDigest,
} from './event-emails-view';
import { LeagueDangerZone } from './league-danger-zone';
import { LeagueIcon } from './league-icon';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import {
  buildLeagueAdminChampionshipsEditPath,
  buildLeagueAdminEditPath,
  isLeagueSettingsEditOpenedInApp,
  LEAGUE_SETTINGS_EDIT_OPENED_IN_APP_STATE,
  LEAGUE_SETTINGS_EDIT_PARAM,
  buildLeagueAdminEventEmailsEditPath,
  buildLeagueAdminPlanPath,
  buildLeagueAdminTeamsPath,
  buildLeagueWebAddress,
} from './league-routing';
import { useLeagueContext } from './use-league-context';
import { LeagueSettingsSetupStep } from './league-settings-setup-step';
import { useLeagueFavoriteSportLeaguesQuery } from './use-league-favorite-sport-leagues-query';
import { useLeagueMembersQuery } from './use-league-members-query';
import { EditLeagueDialog } from './edit-league-dialog';

/**
 * League settings, the first page of Commissioner tools: the league's properties with one Edit
 * for all of them, one row opening the Championship settings page (#4123), the league's favorite sports
 * (#2709; on a plan with event emails, #851, the ones its commissioners hear about) with theirs,
 * the league's plan (#945) with its Change, then the danger zone.
 */
export function LeagueSettingsPage() {
  const displayPreferences = useDisplayPreferences();
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const { members } = useLeagueMembersQuery(leagueId);
  const favoritesQuery = useLeagueFavoriteSportLeaguesQuery(leagueId);
  const { isRootAdmin } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  // A commissioner is a membership role, and the membership carries the member (#1202). The API
  // lists active members only, in the order they joined, so they are named in it (#3140).
  const commissionerNames = useMemo(() => (members ?? [])
    .filter((member) => member.role === LeagueRole.COMMISSIONER)
    .map((member) => member.user.name), [members]);

  // The API lists active members only.
  const activeMemberCount = members ? members.length : null;

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }

  const isInactive = league.status !== LeagueStatus.ACTIVE;
  // An inactive league is read-only, so its Edit never opens, even from an old link.
  const isEditingGeneral = !isInactive && searchParams.get(LEAGUE_SETTINGS_EDIT_PARAM) === 'general';
  const closeGeneralEdit = () => {
    // Opened by the Edit link: step back over the entry it pushed. Opened by an old link or a
    // reload: there is nothing behind it to return to, so drop the query in place.
    if (isLeagueSettingsEditOpenedInApp(location.state)) {
      void navigate(-1);
      return;
    }
    setSearchParams((params) => {
      params.delete(LEAGUE_SETTINGS_EDIT_PARAM);
      return params;
    }, { replace: true });
  };

  return (
    <div className="space-y-8" data-testid="league-settings-page">
      <PageHeader
        meta={(
          <>
            <span>{displayString('page.leagues.settingsPlanName', { plan: enumLabel('LeaguePlan', league.planEntitlements.plan) })}</span>
            {activeMemberCount === null ? null : (
              <span>{displayString('page.leagues.settingsMemberCount', { count: activeMemberCount })}</span>
            )}
            <span>{displayString('page.leagues.settingsCreated', { date: formatDateDisplay(league.createdAt, displayPreferences, displayString('page.leagues.settingsUnknownDate')) })}</span>
          </>
        )}
        testId="league-settings-header"
        title={displayString('page.leagues.settingsLeagueSettings')}
      />
      {/* The setup guide is a commissioner's own onboarding, as on League Home (#2705). */}
      {viewer.seesSetupGuide ? <LeagueSettingsSetupStep leagueId={league.id} /> : null}
      {isInactive ? (
        <Notice data-testid="league-inactive-banner" title={displayString('page.leagues.settingsThisLeagueIs')} tone="warning">
          {displayString('page.leagues.settingsMembersCanStill')}
        </Notice>
      ) : null}

      <SectionCard
        trailing={(
          <LinkButton
            data-testid="league-settings-edit"
            isDisabled={isInactive}
            size="sm"
            state={LEAGUE_SETTINGS_EDIT_OPENED_IN_APP_STATE}
            to={buildLeagueAdminEditPath(league.leagueCode)}
            variant="secondary"
          >
            {displayString('page.leagues.settingsEdit')}
          </LinkButton>
        )}
        help={displayString('page.leagues.settingsWhatMembersSee')}
        testId="league-settings-general"
        title={displayString('page.leagues.settingsGeneral')}
      >
        <SectionRows>
          <SectionRow
            layout="setting"
            name="Name and icon"
            testId="league-settings-name"
            value={(
              <span className="flex items-center gap-3">
                <IconAvatar size="sm">
                  <LeagueIcon iconKey={league.iconKey} size="md" />
                </IconAvatar>
                <span className="font-semibold">{league.name}</span>
              </span>
            )}
          />
          <SectionRow
            layout="setting"
            name="Description"
            testId="league-settings-description"
            value={league.description?.trim() || <span className="text-muted-foreground">{displayString('page.leagues.settingsNoDescription')}</span>}
          />
          <SectionRow
            layout="setting"
            name="League web address"
            testId="league-settings-web-address"
            value={<WebAddressBox isLive testId="league-settings-address" url={buildLeagueWebAddress(league.leagueCode)} />}
          />
          <SectionRow
            layout="setting"
            aside={(
              <LinkButton size="sm" to={buildLeagueAdminTeamsPath(league.leagueCode)} variant="ghost">
                {displayString('page.leagues.settingsChange')}
              </LinkButton>
            )}
            name="Commissioners"
            testId="league-settings-commissioners"
            value={!members
              ? <Text variant="meta">{loadingText()}</Text>
              : commissionerNames.join(', ')}
          />
        </SectionRows>
      </SectionCard>

      {/* The one way to everything about championships and cups, on every plan (#4123). */}
      <SectionCard testId="league-settings-championships" title={displayString('page.leagues.settingsChampionships')}>
        <SectionRows>
          <SectionRow
            aside={(
              <LinkButton
                data-testid="league-settings-championships-edit"
                isDisabled={isInactive}
                size="sm"
                to={buildLeagueAdminChampionshipsEditPath(league.leagueCode)}
                variant="secondary"
              >
                {displayString('page.leagues.settingsEdit')}
              </LinkButton>
            )}
            facts={displayString('page.leagues.settingsChampionshipsRow')}
            layout="action"
            name={displayString('page.championships.championshipSettingsTitle')}
            testId="league-settings-championships-row"
          />
        </SectionRows>
      </SectionCard>

      <SectionCard
        trailing={(
          <LinkButton
            data-testid="league-settings-event-emails-edit"
            isDisabled={isInactive}
            size="sm"
            to={buildLeagueAdminEventEmailsEditPath(league.leagueCode)}
            variant="secondary"
          >
            {displayString('page.leagues.settingsEdit')}
          </LinkButton>
        )}
        help={describeFavoriteSportsSection(league)}
        testId="league-settings-event-emails"
        title={displayString('page.leagues.favoriteSportsTitle')}
      >
        <SectionRows>
          <SectionRow
            layout="setting"
            name={displayString('page.leagues.favoriteSportsFavorites')}
            testId="league-settings-event-emails-sport-leagues"
            value={favoritesQuery.data
              ? describeFavoriteSportLeagues(favoritesQuery.data.favoriteSportLeagueIds)
              : <span className="text-muted-foreground">{favoritesQuery.isError ? displayString('page.leagues.settingsUnavailable') : loadingText()}</span>}
          />
          <SectionRow
            layout="setting"
            name="Delivery"
            testId="league-settings-event-emails-delivery"
            value={hasWeeklyDigest(league)
              ? EVENT_EMAIL_DELIVERY_COPY[league.eventEmailDelivery].label
              : <PlanNote features={[PlanFeature.EMAIL_EVENT_COMING_UP]} leagueCode={league.leagueCode} testId="league-settings-event-emails-delivery-plan" />}
          />
        </SectionRows>
      </SectionCard>

      {hasEventEmails(league) ? null : (
        <LockedSection plansTo={buildLeagueAdminPlanPath(league.leagueCode)} testId="league-settings-event-email-plans" title={displayString('page.leagues.editEventEventEmails')}>
          <IncludedWithPlan features={EVENT_EMAIL_FEATURES} />
        </LockedSection>
      )}

      <SectionCard
        trailing={(
          <LinkButton
            data-testid="league-settings-plan-edit"
            isDisabled={isInactive}
            size="sm"
            to={buildLeagueAdminPlanPath(league.leagueCode)}
            variant="secondary"
          >
            {displayString('page.leagues.settingsChange')}
          </LinkButton>
        )}
        help={displayString('page.leagues.settingsWhatTheLeague')}
        testId="league-settings-plan"
        title={displayString('page.leagues.settingsPlan')}
      >
        <SectionStack>
          <SectionRows>
            <SectionRow
              layout="setting"
              name="Plan"
              testId="league-settings-plan-name"
              value={<span className="font-semibold">{enumLabel('LeaguePlan', league.planEntitlements.plan)}</span>}
            />
            <SectionRow
              layout="setting"
              name="Preview period ends"
              testId="league-settings-plan-renews"
              value={league.giftEndsAt ? formatDateDisplay(league.giftEndsAt, displayPreferences) : displayString('page.leagues.settingsNoPreview')}
            />
            {Object.values(PlanCap).map((cap) => (
              <SectionRow
                layout="setting"
                key={cap}
                name={enumLabel('PlanCap', cap)}
                testId={`league-settings-plan-cap-${cap}`}
                value={formatPlanLimit(league.planEntitlements.caps[cap], displayPreferences.locale)}
              />
            ))}
          </SectionRows>
          {isRootAdmin ? <SectionBody><ExtendLeagueGift league={league} /></SectionBody> : null}
        </SectionStack>
      </SectionCard>

      <LeaguePaymentsSection leagueCode={league.leagueCode} leagueId={league.id} />

      <LeagueDangerZone league={league} />

      <EditLeagueDialog league={league} onClose={closeGeneralEdit} open={isEditingGeneral} />
    </div>
  );
}

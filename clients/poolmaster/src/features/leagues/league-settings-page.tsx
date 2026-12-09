import { useMemo } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { LeagueRole, LeagueMembershipStatus, PlanCap, PlanFeature } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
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
import { useChampionshipCalendarQuery, useLeagueProfileNames } from '@/features/championships/use-championship-query';
import { LeaguePaymentsSection } from '@/features/billing/payment-history-sections';
import { hasPlanFeature, lowestPlanIncluding } from '@/features/plans/plan-features';
import { useLeaguePlansQuery } from '@/features/plans/use-league-plans-query';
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
import { LeagueFeatureSwitchesSection } from './league-feature-switches-section';
import { LeagueSettingsSetupStep } from './league-settings-setup-step';
import { useLeagueFavoriteSportLeaguesQuery } from './use-league-favorite-sport-leagues-query';
import { useLeagueMembersQuery } from './use-league-members-query';
import { EditLeagueDialog } from './edit-league-dialog';

/**
 * League settings, the first page of Commissioner tools: the league's properties with one Edit
 * for all of them, the championship settings with their own Edit, the league's favorite sports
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
  // The points and championship profiles the league is on, named from the profiles the API lists (#2035).
  const currentYear = useChampionshipCalendarQuery(leagueId).data?.currentYear ?? null;
  const profileNames = useLeagueProfileNames(league !== undefined && hasPlanFeature(league, PlanFeature.CUP_SETTINGS) ? league : null, currentYear);
  // Only a locked section names a plan, so the plan list is read only when one shows.
  const hasLockedSection = league !== undefined && (!hasPlanFeature(league, PlanFeature.CUP_SETTINGS) || !hasEventEmails(league));
  const plansQuery = useLeaguePlansQuery({ enabled: hasLockedSection });
  const { isRootAdmin } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  // A commissioner is a membership role, and the membership carries the member (#1202).
  const commissionerNames = useMemo(() => {
    const names = (members ?? [])
      .filter((member) => member.status === LeagueMembershipStatus.ACTIVE && member.role === LeagueRole.COMMISSIONER)
      .map((member) => member.user.name);
    return [...new Set(names)].sort((left, right) => left.localeCompare(right));
  }, [members]);

  // A locked section names the lowest plan that unlocks it, holding a loading line until the
  // plans arrive so it never changes its mind. If they can't be read, or no plan has it, it says
  // only that this plan leaves it out.
  const includedWith = (features: readonly PlanFeature[]) => {
    if (plansQuery.isPending) {
      return loadingText();
    }
    const plan = plansQuery.data ? lowestPlanIncluding(plansQuery.data.plans, features) : null;
    return plan ? displayString('page.leagues.settingsIncludedWith', { plan: enumLabel('LeaguePlan', plan) }) : displayString('page.leagues.settingsNotIncluded');
  };

  const activeMemberCount = members
    ? members.filter((member) => member.status === LeagueMembershipStatus.ACTIVE).length
    : null;

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }

  const isInactive = !league.isActive;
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
      {/* The setup guide follows the viewer's own membership edge, as on League Home (#2705). */}
      {viewer.membership?.role === LeagueRole.COMMISSIONER ? <LeagueSettingsSetupStep leagueId={league.id} /> : null}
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

      {hasPlanFeature(league, PlanFeature.CUP_SETTINGS) ? (
        <SectionCard
          trailing={(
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
          help={displayString('page.leagues.settingsWhatEachFinishing')}
          testId="league-settings-championships"
          title={displayString('page.leagues.settingsChampionships')}
        >
          <SectionRows>
            <SectionRow
              layout="setting"
              name="Championship name"
              testId="league-settings-cup-name"
              value={<span className="font-semibold">{league.cupName}</span>}
            />
            <SectionRow
              layout="setting"
              name="Points"
              testId="league-settings-points-table"
              value={profileNames.points ?? <Text variant="meta">{loadingText()}</Text>}
            />
            <SectionRow
              layout="setting"
              name="Contests counted"
              testId="league-settings-contests-counted"
              value={profileNames.championship ?? <Text variant="meta">{loadingText()}</Text>}
            />
            {hasPlanFeature(league, PlanFeature.RECORD_BOOK) ? (
              <SectionRow
                layout="setting"
                name="Hall of Lame"
                testId="league-settings-hall-of-lame"
                value={league.hallOfLameVisible ? displayString('page.leagues.settingsShown') : displayString('page.leagues.settingsHidden')}
              />
            ) : null}
          </SectionRows>
        </SectionCard>
      ) : (
        <LockedSection plansTo={buildLeagueAdminPlanPath(league.leagueCode)} testId="league-settings-championships" title={displayString('page.leagues.settingsChampionships')}>
          {includedWith([PlanFeature.CUP_SETTINGS])}
        </LockedSection>
      )}

      <LeagueFeatureSwitchesSection league={league} />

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
          {hasWeeklyDigest(league) ? (
            <SectionRow
              layout="setting"
              name="Delivery"
              testId="league-settings-event-emails-delivery"
              value={EVENT_EMAIL_DELIVERY_COPY[league.eventEmailDelivery].label}
            />
          ) : null}
        </SectionRows>
      </SectionCard>

      {hasEventEmails(league) ? null : (
        <LockedSection plansTo={buildLeagueAdminPlanPath(league.leagueCode)} testId="league-settings-event-email-plans" title={displayString('page.leagues.editEventEventEmails')}>
          {includedWith(EVENT_EMAIL_FEATURES)}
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

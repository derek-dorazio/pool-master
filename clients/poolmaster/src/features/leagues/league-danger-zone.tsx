import { LeagueStatus } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { activateLeagueMutation, deleteLeagueMutation, inactivateLeagueMutation, type LeagueDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { useAuth } from '@/features/auth/auth-context';
import { CUSTOMER_LEAGUES_PATH } from '@/features/root-admin/manage-navigation';
import {
  Button,
  DeleteButton,
  refusalOf,
  SectionCard,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { leagueReads } from './league-cache';
import { leagueSettingsQueryOptions, leagueSettingsReads } from './use-league-settings-query';
import { leagueListAfterLeagueGone, leagueListReads } from './use-leagues-query';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';

const inactivateLeagueWrite = apiWrite(inactivateLeagueMutation, {
  // Customers › Leagues shows each league's status.
  invalidates: (answer) => [...leagueReads(answer.league), ...leagueSettingsReads(answer.league.id), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.leagues.dangerZoneInactivated', { name: answer.league.name }), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.dangerZoneInactivateFailed') },
  // It stops the league for every member, so it asks first.
  asks: {
    title: () => displayString('page.leagues.dangerZoneInactivateLeague'),
    sentence: () => displayString('page.leagues.dangerZoneInactivatingTheLeague'),
    confirmLabel: displayString('page.leagues.dangerZoneInactivate'),
    tone: 'danger',
  },
  log: { feature: 'league-danger-zone', action: 'league.inactivate' },
});

const activateLeagueWrite = apiWrite(activateLeagueMutation, {
  invalidates: (answer) => [...leagueReads(answer.league), ...leagueSettingsReads(answer.league.id), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.leagues.dangerZoneActivated', { name: answer.league.name }), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.dangerZoneActivateFailed') },
  log: { feature: 'league-danger-zone', action: 'league.activate' },
});

const deleteLeagueWrite = apiWrite(deleteLeagueMutation, {
  // The league's own context is left alone: the page still shows it, and there is nothing to read.
  invalidates: () => [...leagueListReads(), ...customerLeagueReads()],
  saved: (_answer, _request, shown: { leagueName: string }) => ({ title: displayString('page.leagues.dangerZoneDeleted', { name: shown.leagueName }), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.dangerZoneDeleteFailed') },
  // It takes the league and all its history, so it asks for the end of the league's web address typed back.
  asks: {
    title: () => displayString('page.leagues.dangerZoneDeleteLeague'),
    sentence: () => displayString('page.leagues.dangerZoneTypeTheEnd'),
    typed: {
      label: (request) => displayString('page.leagues.dangerZoneTypeCode', { code: request.body.leagueCode }),
      expects: (request) => request.body.leagueCode,
    },
    confirmLabel: displayString('page.leagues.dangerZoneDeleteLeague'),
    tone: 'danger',
  },
  log: { feature: 'league-danger-zone', action: 'league.delete' },
});

/**
 * The league's lifecycle: inactivate (or activate again) and delete. Delete is held with the
 * settings read's `deleteRefusal`, and asks for the end of the league's web address (its code) typed back.
 */
export function LeagueDangerZone({ league }: { league: LeagueDto }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isInactive = league.status !== LeagueStatus.ACTIVE;

  const afterDelete = async () => {
    // The welcome page lands a member on a league their list offers, so the list must no longer hold this one.
    if (!auth.isRootAdmin) await leagueListAfterLeagueGone(queryClient);
    void navigate(auth.isRootAdmin ? CUSTOMER_LEAGUES_PATH : '/welcome');
  };

  return (
    <SectionCard
      help={displayString('page.leagues.dangerZoneActionsThatStop')}
      reads={leagueSettingsQueryOptions(league.id)}
      testId="league-danger-zone"
      tone="danger"
    >
      {({ deleteRefusal }) => (
        <SectionRows>
          {isInactive ? (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  action={{ write: activateLeagueWrite, request: { path: { id: league.id } } }}
                  data-testid="league-activate"
                  size="sm"
                >
                  {displayString('page.leagues.dangerZoneActivateLeague')}
                </Button>
              )}
              facts={displayString('page.leagues.dangerZoneInactiveFacts')}
              name="Activate league"
            />
          ) : (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  action={{ write: inactivateLeagueWrite, request: { path: { id: league.id } } }}
                  data-testid="league-inactivate"
                  size="sm"
                  variant="danger"
                >
                  {displayString('page.leagues.dangerZoneInactivateLeague')}
                </Button>
              )}
              facts={displayString('page.leagues.dangerZoneInactivateFacts')}
              name="Inactivate league"
            />
          )}
          <SectionRow
            layout="action"
            aside={(
              <DeleteButton
                action={{
                  write: deleteLeagueWrite,
                  request: { path: { id: league.id }, body: { leagueCode: league.leagueCode } },
                  shown: { leagueName: league.name },
                  then: () => void afterDelete(),
                }}
                data-testid="league-delete"
                label={displayString('page.leagues.dangerZoneDeleteLeague')}
                size="sm"
                refusal={refusalOf('LeagueDeleteRefusal', deleteRefusal)}
              />
            )}
            facts={displayString('page.leagues.dangerZoneDeleteFacts')}
            name="Delete league"
          />
        </SectionRows>
      )}
    </SectionCard>
  );
}

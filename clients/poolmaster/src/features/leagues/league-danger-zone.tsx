import { formText } from '@/features/shared/ui/form-text';
import { LeagueStatus } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { activateLeagueMutation, deleteLeagueMutation, inactivateLeagueMutation, type LeagueDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { useAuth } from '@/features/auth/auth-context';
import { CUSTOMER_LEAGUES_PATH } from '@/features/root-admin/manage-navigation';
import {
  Button,
  ConfirmDialog,
  FormField,
  Input,
  Notice,
  SectionCard,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { leagueReads } from './league-cache';
import { leagueListAfterLeagueGone, leagueListReads } from './use-leagues-query';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';

const inactivateLeagueWrite = apiWrite(inactivateLeagueMutation, {
  // Customers › Leagues shows each league's status.
  invalidates: (answer) => [...leagueReads(answer.league), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.leagues.dangerZoneInactivated', { name: answer.league.name }), tone: 'success' }),
  log: { feature: 'league-danger-zone', action: 'league.inactivate' },
});

const activateLeagueWrite = apiWrite(activateLeagueMutation, {
  invalidates: (answer) => [...leagueReads(answer.league), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.leagues.dangerZoneActivated', { name: answer.league.name }), tone: 'success' }),
  log: { feature: 'league-danger-zone', action: 'league.activate' },
});

const deleteLeagueWrite = apiWrite(deleteLeagueMutation, {
  // The league's own context is left alone: the page still shows it, and there is nothing to read.
  invalidates: () => [...leagueListReads(), ...customerLeagueReads()],
  saved: (_answer, _request, shown: { leagueName: string }) => ({ title: displayString('page.leagues.dangerZoneDeleted', { name: shown.leagueName }), tone: 'success' }),
  log: { feature: 'league-danger-zone', action: 'league.delete' },
});

type ActiveDialog = 'delete' | 'inactivate' | null;

/**
 * The league's lifecycle: inactivate (or activate again) and delete. Delete is open only to an
 * inactive league and asks for the end of its web address (the league code) typed back.
 */
export function LeagueDangerZone({ league }: { league: LeagueDto }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeDialog, setActiveDialog] = useState<ActiveDialog>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const isInactive = league.status !== LeagueStatus.ACTIVE;

  const inactivate = useWrite(inactivateLeagueWrite);
  const activate = useWrite(activateLeagueWrite);
  const remove = useWrite(deleteLeagueWrite);

  const inactivateNow = async () => {
    const outcome = await inactivate.run({ path: { id: league.id } });
    if (outcome.saved) setActiveDialog(null);
  };

  const deleteNow = async () => {
    const outcome = await remove.run({ path: { id: league.id }, body: { leagueCode: league.leagueCode } }, { leagueName: league.name });
    if (!outcome.saved) return;
    // The welcome page lands a member on a league their list offers, so the list must no longer hold this one.
    if (!auth.isRootAdmin) await leagueListAfterLeagueGone(queryClient);
    setActiveDialog(null);
    void navigate(auth.isRootAdmin ? CUSTOMER_LEAGUES_PATH : '/welcome');
  };

  const isDeleteConfirmed = formText().parse(deleteConfirmation).toUpperCase() === league.leagueCode;

  function closeDeleteDialog() {
    if (remove.isPending) {
      return;
    }
    setActiveDialog(null);
    setDeleteConfirmation('');
    remove.reset();
  }

  return (
    <>
      <SectionCard
        help={displayString('page.leagues.dangerZoneActionsThatStop')}
        testId="league-danger-zone"
        tone="danger"
      >
        <SectionRows>
          {isInactive ? (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  data-testid="league-activate"
                  isLoading={activate.isPending}
                  onClick={() => void activate.run({ path: { id: league.id } })}
                  size="sm"
                >
                  {activate.isPending ? displayString('page.leagues.dangerZoneActivating') : displayString('page.leagues.dangerZoneActivateLeague')}
                </Button>
              )}
              facts={(
                <>
                  {displayString('page.leagues.dangerZoneInactiveFacts')}
                  {activate.error !== null ? (
                    <Notice className="mt-2" tone="danger">
                      {extractErrorMessage(activate.error, { fallback: displayString('page.leagues.dangerZoneActivateFailed') })}
                    </Notice>
                  ) : null}
                </>
              )}
              name="Activate league"
            />
          ) : (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  data-testid="league-inactivate-open"
                  onClick={() => {
                    inactivate.reset();
                    setActiveDialog('inactivate');
                  }}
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
              <Button
                data-testid="league-delete-open"
                disabled={!isInactive}
                onClick={() => setActiveDialog('delete')}
                size="sm"
                variant="danger"
              >
                {displayString('page.leagues.dangerZoneDeleteLeague')}
              </Button>
            )}
            facts={isInactive
              ? displayString('page.leagues.dangerZoneDeleteFacts')
              : displayString('page.leagues.dangerZoneDeleteFactsInactivateFirst')}
            name="Delete league"
          />
        </SectionRows>
      </SectionCard>

      <ConfirmDialog
        confirmLabel={displayString('page.leagues.dangerZoneInactivate')}
        confirmTestId="league-inactivate"
        description={displayString('page.leagues.dangerZoneInactivatingTheLeague')}
        error={inactivate.error !== null ? extractErrorMessage(inactivate.error, { fallback: displayString('page.leagues.dangerZoneInactivateFailed') }) : null}
        isPending={inactivate.isPending}
        onCancel={() => setActiveDialog(null)}
        onConfirm={() => void inactivateNow()}
        // Opened by its row's button, so the one change the dialog reports is a close (Escape),
        // which ConfirmDialog refuses while the write is still running.
        onOpenChange={() => setActiveDialog(null)}
        open={activeDialog === 'inactivate'}
        pendingLabel={displayString('page.leagues.dangerZoneInactivating')}
        testId="league-inactivate-modal"
        title={displayString('page.leagues.dangerZoneInactivateLeague')}
        tone="danger"
      />

      <ConfirmDialog
        confirmLabel={displayString('page.leagues.dangerZoneDeleteLeague')}
        confirmTestId="league-delete-submit"
        description={displayString('page.leagues.dangerZoneTypeTheEnd')}
        error={remove.error !== null ? extractErrorMessage(remove.error, { fallback: displayString('page.leagues.dangerZoneDeleteFailed') }) : null}
        isConfirmDisabled={!isDeleteConfirmed}
        isPending={remove.isPending}
        onCancel={closeDeleteDialog}
        onConfirm={() => void deleteNow()}
        // Opened by its row's button, so the one change the dialog reports is a close (Escape).
        onOpenChange={closeDeleteDialog}
        open={activeDialog === 'delete'}
        pendingLabel={displayString('page.leagues.dangerZoneDeleting')}
        testId="league-delete-modal"
        title={displayString('page.leagues.dangerZoneDeleteLeague')}
        tone="danger"
      >
        <FormField id="league-delete-confirmation" label={displayString('page.leagues.dangerZoneTypeCode', { code: league.leagueCode })}>
          <Input
            className="font-mono uppercase"
            data-testid="league-delete-confirmation"
            disabled={remove.isPending}
            id="league-delete-confirmation"
            onChange={(event) => setDeleteConfirmation(event.target.value)}
            placeholder={league.leagueCode}
            type="text"
            value={deleteConfirmation}
          />
        </FormField>
      </ConfirmDialog>
    </>
  );
}

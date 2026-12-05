import { displayString } from '@poolmaster/shared/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { activateLeague, deleteLeague, inactivateLeague, type LeagueDto } from '@/lib/api';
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
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { type LeagueListCache, removeLeague, syncLeagueCaches } from './league-cache';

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
  const isInactive = !league.isActive;

  const inactivateMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await inactivateLeague({ path: { id: league.id } });
      if (!response.data?.league) {
        throwApiError(response.error, 'League inactivation response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
      setActiveDialog(null);
    },
    invalidates: [],
  });

  const activateMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await activateLeague({ path: { id: league.id } });
      if (!response.data?.league) {
        throwApiError(response.error, 'League activation response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
    },
    invalidates: [],
  });

  const deleteMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await deleteLeague({
        path: { id: league.id },
        body: { leagueCode: league.leagueCode },
      });
      if (!response.data?.success) {
        throwApiError(response.error, 'League delete response is missing data.');
      }
      return response.data;
    },
    onSuccess: () => {
      setActiveDialog(null);
      queryClient.setQueryData<LeagueListCache>(QueryKeys.leagues.list, (current) =>
        removeLeague(current, league.id),
      );
      void navigate(auth.isRootAdmin ? CUSTOMER_LEAGUES_PATH : '/welcome');
    },
    invalidates: [QueryKeys.rootAdmin.manageLeagues],
  });

  const isDeleteConfirmed = deleteConfirmation.trim().toUpperCase() === league.leagueCode;

  function closeDeleteDialog() {
    if (deleteMutation.isPending) {
      return;
    }
    setActiveDialog(null);
    setDeleteConfirmation('');
    deleteMutation.reset();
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
                  isLoading={activateMutation.isPending}
                  onClick={() => activateMutation.mutate()}
                  size="sm"
                >
                  {activateMutation.isPending ? displayString('page.leagues.dangerZoneActivating') : displayString('page.leagues.dangerZoneActivateLeague')}
                </Button>
              )}
              facts={(
                <>
                  {displayString('page.leagues.dangerZoneInactiveFacts')}
                  {activateMutation.isError ? (
                    <Notice className="mt-2" tone="danger">
                      {extractErrorMessage(activateMutation.error, { fallback: displayString('page.leagues.dangerZoneActivateFailed') })}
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
                    inactivateMutation.reset();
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
        isPending={inactivateMutation.isPending}
        onCancel={() => setActiveDialog(null)}
        onConfirm={() => inactivateMutation.mutate()}
        // Opened by its row's button, so the one change the dialog reports is a close (Escape),
        // which ConfirmDialog refuses while the write is still running.
        onOpenChange={() => setActiveDialog(null)}
        open={activeDialog === 'inactivate'}
        pendingLabel={displayString('page.leagues.dangerZoneInactivating')}
        testId="league-inactivate-modal"
        title={displayString('page.leagues.dangerZoneInactivateLeague')}
        tone="danger"
      >
        {inactivateMutation.isError ? (
          <Notice tone="danger">
            {extractErrorMessage(inactivateMutation.error, { fallback: displayString('page.leagues.dangerZoneInactivateFailed') })}
          </Notice>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        confirmLabel={displayString('page.leagues.dangerZoneDeleteLeague')}
        confirmTestId="league-delete-submit"
        description={displayString('page.leagues.dangerZoneTypeTheEnd')}
        isConfirmDisabled={!isDeleteConfirmed}
        isPending={deleteMutation.isPending}
        onCancel={closeDeleteDialog}
        onConfirm={() => deleteMutation.mutate()}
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
            disabled={deleteMutation.isPending}
            id="league-delete-confirmation"
            onChange={(event) => setDeleteConfirmation(event.target.value)}
            placeholder={league.leagueCode}
            type="text"
            value={deleteConfirmation}
          />
        </FormField>

        {deleteMutation.isError ? (
          <Notice className="mt-4" tone="danger">
            {extractErrorMessage(deleteMutation.error, { fallback: displayString('page.leagues.dangerZoneDeleteFailed') })}
          </Notice>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

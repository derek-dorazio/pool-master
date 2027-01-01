import { SquadChangeRefusal, SquadStatus } from '@poolmaster/contract';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Toaster } from '@/features/shared/ui';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import type { SquadDto } from '@/lib/api';
import { MyTeamLifecycleDialogs } from './my-team-lifecycle';
import type { ActiveTeamDialog } from './my-team-shared';
import { useMyTeamLifecycle } from './use-my-team-lifecycle';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';

const inactivateLeagueSquadMock = vi.fn();
const deleteLeagueSquadMock = vi.fn();

bindApiMocks({
  inactivateLeagueSquad: inactivateLeagueSquadMock,
  deleteLeagueSquad: deleteLeagueSquadMock,
});

function buildTeam(overrides: Partial<SquadDto> = {}): SquadDto {
  return {
    id: 'team-1',
    leagueId: 'league-1',
    name: 'Birdie Hunters',
    iconKey: 'CAPTAIN_SMILE_FIELD',
    status: SquadStatus.ACTIVE,
    changeRefusal: overrides.status === SquadStatus.INACTIVE ? SquadChangeRefusal.SQUAD_INACTIVE : null,
    hasCommissioner: false,
    memberCount: 1,
    members: [],
    createdAt: '2026-04-16T00:00:00.000Z',
    updatedAt: '2026-04-16T00:00:00.000Z',
    ...overrides,
  };
}

interface HarnessProps {
  team: SquadDto;
}

/** The lifecycle dialogs, opened by stand-ins for the page's own buttons. */
function LifecycleHarness({ team }: HarnessProps) {
  const [activeDialog, setActiveDialog] = useState<ActiveTeamDialog>(null);
  const lifecycle = useMyTeamLifecycle({
    afterDeletePath: '/league/BIGDAWGS',
    leagueId: 'league-1',
    setActiveDialog,
    resetOwnerForms: () => undefined,
  });

  return (
    <>
      <button data-testid="open-inactivate" onClick={() => setActiveDialog('inactivate')} type="button">Inactivate</button>
      <button data-testid="open-delete" onClick={() => setActiveDialog('delete')} type="button">Delete</button>
      <MyTeamLifecycleDialogs
        activeDialog={activeDialog}
        lifecycle={lifecycle}
        selectedTeam={team}
        setActiveDialog={setActiveDialog}
      />
    </>
  );
}

function renderLifecycle(props: HarnessProps) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/league/BIGDAWGS/team']}>
        <Routes>
          <Route element={<LifecycleHarness {...props} />} path="/league/:leagueCode/team" />
          <Route element={<div data-testid="league-route-destination" />} path="/league/:leagueCode" />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { invalidateSpy };
}

function invalidatedKeys(spy: ReturnType<typeof renderLifecycle>['invalidateSpy']) {
  return spy.mock.calls.map(([filters]) => (filters as { queryKey?: unknown } | undefined)?.queryKey);
}

describe('Team lifecycle dialogs', () => {
  beforeEach(() => {
    inactivateLeagueSquadMock.mockReset();
    deleteLeagueSquadMock.mockReset();
  });

  it('inactivates the team, closes the dialog, says what happened and refreshes the league\'s roster and context', async () => {
    inactivateLeagueSquadMock.mockResolvedValue({ data: { squad: buildTeam({ status: SquadStatus.INACTIVE }) } });
    const { invalidateSpy } = renderLifecycle({ team: buildTeam() });

    fireEvent.click(screen.getByTestId('open-inactivate'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-inactivate'));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Birdie Hunters is now inactive');
    await waitFor(() => expect(screen.queryByTestId('my-team-inactivate-dialog')).not.toBeInTheDocument());
    expect(inactivateLeagueSquadMock).toHaveBeenCalledWith({ path: { id: 'league-1', squadId: 'team-1' } });
    expect(invalidatedKeys(invalidateSpy)).toEqual(
      expect.arrayContaining([
        ...leagueContextReadsOfEveryLeague(),
        ...leagueListReads(),
        ...leagueMemberReads('league-1'),
        ...teamReads('league-1'),
        ...teamOwnerInvitationReads('league-1'),
      ]),
    );
  });

  it('shows the server\'s refusal to inactivate, keeps the dialog open, and clears the refusal on cancel', async () => {
    inactivateLeagueSquadMock.mockResolvedValue({
      error: {
        error: {
          code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED',
          kind: 'CONFLICT', message: 'Appoint another active commissioner before removing or demoting the last commissioner.',
        },
      },
    });
    renderLifecycle({ team: buildTeam() });

    fireEvent.click(screen.getByTestId('open-inactivate'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-inactivate'));

    expect(await within(screen.getByTestId('my-team-inactivate-dialog')).findByRole('alert'))
      .toHaveTextContent('Make someone else a commissioner first: a league always needs at least one.');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('my-team-inactivate-dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('open-inactivate'));
    expect(within(await screen.findByTestId('my-team-inactivate-dialog')).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('deletes an inactive team, returns to the league page and confirms it with a toast naming the team', async () => {
    deleteLeagueSquadMock.mockResolvedValue({ data: { success: true } });
    renderLifecycle({ team: buildTeam({ status: SquadStatus.INACTIVE }) });

    fireEvent.click(screen.getByTestId('open-delete'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-delete'));

    expect(await screen.findByTestId('league-route-destination')).toBeInTheDocument();
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Birdie Hunters deleted');
    expect(deleteLeagueSquadMock).toHaveBeenCalledWith({ path: { id: 'league-1', squadId: 'team-1' } });
  });

  it('shows the server\'s refusal to delete and stays on the team page with the dialog open', async () => {
    deleteLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_DELETE_REQUIRES_INACTIVE', kind: 'CONFLICT', message: 'Team must already be inactive before it can be permanently deleted.' } },
    });
    renderLifecycle({ team: buildTeam({ status: SquadStatus.INACTIVE }) });

    fireEvent.click(screen.getByTestId('open-delete'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-delete'));

    expect(await within(screen.getByTestId('my-team-delete-dialog')).findByRole('alert'))
      .toHaveTextContent('This team must be inactive before it can be deleted.');
    expect(screen.queryByTestId('league-route-destination')).not.toBeInTheDocument();
  });

  it('closes the delete dialog on Escape and forgets an earlier refusal', async () => {
    deleteLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_DELETE_REQUIRES_INACTIVE', kind: 'CONFLICT', message: 'Team must already be inactive before it can be permanently deleted.' } },
    });
    renderLifecycle({ team: buildTeam({ status: SquadStatus.INACTIVE }) });

    fireEvent.click(screen.getByTestId('open-delete'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-delete'));
    await screen.findByText('This team must be inactive before it can be deleted.');

    fireEvent.keyDown(screen.getByTestId('my-team-delete-dialog'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('my-team-delete-dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('open-delete'));
    expect(within(await screen.findByTestId('my-team-delete-dialog')).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('closes the inactivate dialog on Escape without inactivating', async () => {
    renderLifecycle({ team: buildTeam() });

    fireEvent.click(screen.getByTestId('open-inactivate'));
    fireEvent.keyDown(await screen.findByTestId('my-team-inactivate-dialog'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('my-team-inactivate-dialog')).not.toBeInTheDocument());
    expect(inactivateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it.each([
    ['inactivate', 'my-team-inactivate-dialog', 'my-team-confirm-inactivate', 'Inactivating...'],
    ['delete', 'my-team-delete-dialog', 'my-team-confirm-delete', 'Deleting...'],
  ] as const)('keeps the %s dialog open on Escape while its write is still running', async (dialog, dialogTestId, confirmTestId, pendingLabel) => {
    inactivateLeagueSquadMock.mockReturnValue(new Promise(() => undefined));
    deleteLeagueSquadMock.mockReturnValue(new Promise(() => undefined));
    renderLifecycle({ team: buildTeam({ status: dialog === 'inactivate' ? SquadStatus.ACTIVE : SquadStatus.INACTIVE }) });

    fireEvent.click(screen.getByTestId(`open-${dialog}`));
    fireEvent.click(await screen.findByTestId(confirmTestId));
    await screen.findByText(pendingLabel);
    fireEvent.keyDown(screen.getByTestId(dialogTestId), { key: 'Escape' });

    expect(screen.getByTestId(dialogTestId)).toBeInTheDocument();
  });
});

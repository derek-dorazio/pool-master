import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { JoinLeagueModal } from './join-league-modal';

function InvitePage() {
  const { inviteCode } = useParams();
  return <p data-testid="invite-page">{inviteCode}</p>;
}

function renderModal(onClose = vi.fn(), isOpen = true) {
  render(
    <MemoryRouter initialEntries={['/league/LEAGUE1']}>
      <Routes>
        <Route element={<JoinLeagueModal isOpen={isOpen} onClose={onClose} />} path="/league/:leagueCode" />
        <Route element={<InvitePage />} path="/invite/:inviteCode" />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose, user: userEvent.setup() };
}

describe('JoinLeagueModal, joining another league by code', () => {
  it('opens the invite page for the code a member already in a league types, as Welcome does', async () => {
    const { user } = renderModal();

    expect(screen.getByRole('dialog', { name: 'Join another league' })).toHaveAccessibleDescription('Type the invite code for the league you are joining. You stay in your other leagues.');
    expect(screen.getByTestId('join-league-email-hint')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Invite code' }), ' abc123 ');
    await user.click(screen.getByTestId('join-league-submit'));

    expect(await screen.findByTestId('invite-page')).toHaveTextContent('abc123');
  });

  it('opens the invite page when Enter is pressed in the code', async () => {
    const { user } = renderModal();

    await user.type(screen.getByRole('textbox', { name: 'Invite code' }), 'abc123{Enter}');

    expect(await screen.findByTestId('invite-page')).toHaveTextContent('abc123');
  });

  it('offers Join only once a code is typed, and Cancel closes it', async () => {
    const { onClose, user } = renderModal();

    expect(screen.getByTestId('join-league-submit')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes once on Escape, and shows nothing while closed', async () => {
    const { onClose, user } = renderModal();

    await user.type(screen.getByRole('textbox', { name: 'Invite code' }), 'abc123');
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders no dialog while it is closed', () => {
    renderModal(vi.fn(), false);

    expect(screen.queryByTestId('join-league-modal')).not.toBeInTheDocument();
  });
});

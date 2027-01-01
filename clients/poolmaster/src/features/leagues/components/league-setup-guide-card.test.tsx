import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeagueSetupGuideDto } from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueSetupGuideCard } from './index';

const getLeagueSetupGuideMock = vi.fn();
const dismissLeagueSetupGuideMock = vi.fn();
bindApiMocks({ getLeagueSetupGuide: getLeagueSetupGuideMock, dismissLeagueSetupGuide: dismissLeagueSetupGuideMock });

const GUIDE: LeagueSetupGuideDto = {
  isShown: true,
  steps: [
    { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'JOIN_LINK_READY' },
    { step: 'CREATE_CONTEST', isDone: false, doneBy: null },
  ],
};

function renderCard(guide: LeagueSetupGuideDto = GUIDE) {
  getLeagueSetupGuideMock.mockResolvedValue({ data: { guide } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><LeagueSetupGuideCard leagueCode="BIGDAWGS" leagueId="league-1" /><Toaster /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LeagueSetupGuideCard', () => {
  beforeEach(() => {
    getLeagueSetupGuideMock.mockReset();
    dismissLeagueSetupGuideMock.mockReset();
  });

  it('draws the steps the API answers in its order: what made a done one done, and the way to an open one', async () => {
    renderCard();

    const guide = within(await screen.findByTestId('league-setup-guide'));
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Join link ready');
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS-done')).toHaveTextContent('Done');
    expect(guide.getByTestId('league-setup-step-CREATE_CONTEST-go')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new');
    expect(guide.queryByTestId('league-setup-step-CHOOSE_FAVORITES')).not.toBeInTheDocument();
  });

  it('names what made each step done as the API says: members joined, favorites chosen, championships chosen, confirmed settings and a contest set up', async () => {
    renderCard({ isShown: true, steps: [
      { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'MEMBERS_JOINED' },
      { step: 'CHOOSE_FAVORITES', isDone: true, doneBy: 'FAVORITES_CHOSEN' },
      { step: 'CHOOSE_CHAMPIONSHIPS', isDone: true, doneBy: 'CHAMPIONSHIPS_CHOSEN' },
      { step: 'REVIEW_SETTINGS', isDone: true, doneBy: 'SETTINGS_CONFIRMED' },
      { step: 'CREATE_CONTEST', isDone: true, doneBy: 'CONTEST_SET_UP' },
    ] });

    const guide = within(await screen.findByTestId('league-setup-guide'));
    expect(guide.getByTestId('league-setup-step-INVITE_MEMBERS')).toHaveTextContent('Members joined');
    expect(guide.getByTestId('league-setup-step-CHOOSE_FAVORITES')).toHaveTextContent('Favorites chosen');
    expect(guide.getByTestId('league-setup-step-CHOOSE_CHAMPIONSHIPS')).toHaveTextContent('Championship and cups chosen');
    expect(guide.getByTestId('league-setup-step-REVIEW_SETTINGS')).toHaveTextContent('Settings confirmed');
    expect(guide.getByTestId('league-setup-step-CREATE_CONTEST')).toHaveTextContent('Contest set up');
  });

  it('draws nothing once the API says the guide is over', async () => {
    renderCard({ ...GUIDE, isShown: false });

    await vi.waitFor(() => expect(getLeagueSetupGuideMock).toHaveBeenCalled());
    expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument();
  });

  it('asks before it hides the guide, and sends nothing until the answer', async () => {
    dismissLeagueSetupGuideMock.mockResolvedValue({ data: { guide: { ...GUIDE, isShown: false } } });
    renderCard();

    fireEvent.click(await screen.findByTestId('league-setup-guide-hide'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(dismissLeagueSetupGuideMock).not.toHaveBeenCalled();

    getLeagueSetupGuideMock.mockResolvedValue({ data: { guide: { ...GUIDE, isShown: false } } });
    fireEvent.click(screen.getByTestId('league-setup-guide-hide-confirm'));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Setup guide hidden');
    expect(dismissLeagueSetupGuideMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    await vi.waitFor(() => expect(screen.queryByTestId('league-setup-guide')).not.toBeInTheDocument());
  });

  it('keeps the question open with the reason when hiding is refused', async () => {
    dismissLeagueSetupGuideMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Could not hide' } }, status: 500 });
    renderCard();

    fireEvent.click(await screen.findByTestId('league-setup-guide-hide'));
    fireEvent.click(screen.getByTestId('league-setup-guide-hide-confirm'));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('league-setup-guide-hide-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('league-setup-guide')).toBeInTheDocument();
  });
});

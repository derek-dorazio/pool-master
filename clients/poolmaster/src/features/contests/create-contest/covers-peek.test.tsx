import { sportVocabulary } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { CoversPeek } from './covers-peek';

const listParticipantsMock = vi.fn();
bindApiMocks({ listContestOfferingParticipants: listParticipantsMock });

const TEAMS = Array.from({ length: 32 }, (_, index) => ({ participantId: `team-${String(index)}`, name: `Team ${String(index + 1)}` }));
const TEST_ID = 'contest-covers-count-slot-1';

beforeEach(() => {
  listParticipantsMock.mockReset();
  listParticipantsMock.mockResolvedValue({ data: { participants: TEAMS } });
});

function drawCount(participantCount: number | null) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CoversPeek
          leagueId="league-1"
          offering={{ label: 'Weeks 1–2', participantCount, seasonSlotIds: ['slot-1', 'slot-2'], sportEventId: 'event-1', startingSlotId: 'slot-1' }}
          participant={sportVocabulary('FOOTBALL').participant}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CoversPeek', () => {
  it('shows how many teams a contest covers, not their names, and reads no names until it is opened', () => {
    drawCount(32);

    expect(screen.getByRole('button', { name: '32 teams in Weeks 1–2' })).toHaveTextContent(/^32 teams$/);
    expect(screen.queryByText(/Team 1/)).not.toBeInTheDocument();
    expect(listParticipantsMock).not.toHaveBeenCalled();
  });

  it('opens every name on a tap, asked of the offering\'s event and slots once however often it is opened', async () => {
    drawCount(32);

    fireEvent.click(screen.getByTestId(TEST_ID));

    const card = await screen.findByTestId(`${TEST_ID}-card`);
    expect(card).toHaveTextContent('32 teams in Weeks 1–2');
    expect(card).toHaveTextContent(TEAMS.map((team) => team.name).join(', '));
    expect(listParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { seasonSlotIds: ['slot-1', 'slot-2'], sportEventId: 'event-1' } }));

    fireEvent.click(screen.getByTestId(TEST_ID));
    expect(screen.queryByTestId(`${TEST_ID}-card`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(TEST_ID));
    await screen.findByTestId(`${TEST_ID}-card`);
    expect(listParticipantsMock).toHaveBeenCalledTimes(1);
  });

  it('starts the read as a mouse reaches the count, before the peek opens', async () => {
    drawCount(32);

    fireEvent.pointerEnter(screen.getByTestId(TEST_ID), { pointerType: 'mouse' });

    await waitFor(() => expect(listParticipantsMock).toHaveBeenCalledTimes(1));
  });

  it('says the names could not be loaded when the read fails, keeping the count', async () => {
    listParticipantsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'boom' } } });
    drawCount(32);

    fireEvent.click(screen.getByTestId(TEST_ID));

    expect(await screen.findByText("We couldn't load the names.")).toBeInTheDocument();
    expect(screen.getByTestId(TEST_ID)).toHaveTextContent('32 teams');
  });

  it('uses the word for one when it covers one', () => {
    drawCount(1);
    expect(screen.getByTestId(TEST_ID)).toHaveTextContent(/^1 team$/);
  });

  it('shows nothing until the API can count them', () => {
    drawCount(null);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

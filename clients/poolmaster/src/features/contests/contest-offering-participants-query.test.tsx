import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CountPeek } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { offeringParticipantsQueryOptions } from './contest-offering-participants-query';

const listParticipantsMock = vi.fn();
bindApiMocks({ listContestOfferingParticipants: listParticipantsMock });

const TEAMS = Array.from({ length: 32 }, (_, index) => ({ participantId: `team-${String(index)}`, name: `Team ${String(index + 1)}` }));

beforeEach(() => {
  listParticipantsMock.mockReset();
  listParticipantsMock.mockResolvedValue({ data: { participants: TEAMS } });
});

describe('who a contest of an offering covers', () => {
  it("opens every name behind the count, asked of the offering's event and slots once however often it is opened", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CountPeek
          count="32 teams"
          nameOf={(covered) => covered.name}
          names={offeringParticipantsQueryOptions('league-1', { seasonSlotIds: ['slot-1', 'slot-2'], sportEventId: 'event-1' })}
          testId="covers"
          title="32 teams in Weeks 1–2"
        />
      </QueryClientProvider>,
    );
    expect(listParticipantsMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('covers'));
    expect(await screen.findByText(TEAMS.map((team) => team.name).join(', '))).toBeInTheDocument();
    expect(listParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { seasonSlotIds: ['slot-1', 'slot-2'], sportEventId: 'event-1' } }));

    fireEvent.click(screen.getByTestId('covers'));
    expect(screen.queryByTestId('covers-card')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('covers'));
    expect(await screen.findByText(/Team 32$/)).toBeInTheDocument();
    expect(listParticipantsMock).toHaveBeenCalledTimes(1);
  });
});

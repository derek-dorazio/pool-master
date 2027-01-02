import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { findingFixture } from './finding-test-fixtures';
import { FindingsTestPage } from './findings-test-context';
import { participantFixture } from './sport-test-fixtures';

// /manage/findings/:findingId/map-participant: maps an unmapped participant finding's feed id to a
// participant of its league, which resolves it.

const mocks = vi.hoisted(() => ({
  listFindings: vi.fn(),
  countProviderSyncFindings: vi.fn(),
  getProviderSyncFinding: vi.fn(),
  mapProviderSyncFindingParticipant: vi.fn(),
  listSportLeagueParticipants: vi.fn(),
}));

bindApiMocks(mocks);

const MAP_PATH = '/manage/findings/finding-1/map-participant';

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.listFindings.mockResolvedValue({ data: { rows: [] } });
  mocks.countProviderSyncFindings.mockResolvedValue({ data: { needsAction: 2, sportLeagues: [], withoutSportLeague: 0 } });
  mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: findingFixture() } });
  mocks.listSportLeagueParticipants.mockResolvedValue({
    data: {
      participants: [
        participantFixture({ id: 'participant-1', name: 'Ludvig Åberg', nationality: 'SWE', sportLeagueId: 'pga' }),
        participantFixture({ id: 'participant-2', name: 'Tom Kim', sportLeagueId: 'pga' }),
      ],
    },
  });
});

describe('RootAdminMapFindingParticipantPage', () => {
  it('maps the feed\'s id to the chosen participant of the finding\'s league, then returns to Findings', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED', actions: ['REOPEN'] }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByTestId('root-admin-map-finding-participant-page')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-map-finding-participant-save')).toBeDisabled();
    // The name box starts from the feed's spelling and narrows the league's roster.
    expect(screen.getByTestId('root-admin-map-finding-participant-search')).toHaveValue('Ludvig Aberg');
    fireEvent.change(screen.getByTestId('root-admin-map-finding-participant-search'), { target: { value: 'Ludvig' } });
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toBeEnabled());
    expect(mocks.listSportLeagueParticipants).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'pga' } }));
    expect(picker).toHaveTextContent('Ludvig Åberg (SWE)');
    expect(picker).not.toHaveTextContent('Tom Kim');
    fireEvent.change(picker, { target: { value: 'participant-1' } });
    fireEvent.click(screen.getByTestId('root-admin-map-finding-participant-save'));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { participantId: 'participant-1' },
    })));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/findings$/));
  });

  it('keeps the page open with the server\'s reason when the mapping is refused', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE', kind: 'VALIDATION', message: 'Tom Kim is not in PGA TOUR.' } },
      response: { status: 422 },
    });
    render(<FindingsTestPage entry={MAP_PATH} />);

    fireEvent.change(await screen.findByTestId('root-admin-map-finding-participant-search'), { target: { value: '' } });
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, { target: { value: 'participant-2' } });
    fireEvent.click(screen.getByTestId('root-admin-map-finding-participant-save'));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalled());
    expect(screen.getByTestId('root-admin-map-finding-participant-page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(MAP_PATH);
  });

  it('starts with an empty name box and names the league when the feed sent no name and the finding names no Provider', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: findingFixture({ providerValueName: null, provider: null }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByTestId('root-admin-map-finding-participant-search')).toHaveValue('');
    const picker = screen.getByTestId('root-admin-map-finding-participant-participant');
    await waitFor(() => expect(picker).toHaveTextContent('Tom Kim'));
    expect(picker).toHaveTextContent('Ludvig Åberg (SWE)');
  });

  it('says no participant matches a name the roster does not have, and keeps Map participant off', async () => {
    render(<FindingsTestPage entry={MAP_PATH} />);

    fireEvent.change(await screen.findByTestId('root-admin-map-finding-participant-search'), { target: { value: 'Nobody Here' } });

    await waitFor(() => expect(screen.getByTestId('root-admin-map-finding-participant-participant')).toHaveTextContent('No matching participants'));
    expect(screen.getByTestId('root-admin-map-finding-participant-participant')).toBeDisabled();
    expect(screen.getByTestId('root-admin-map-finding-participant-save')).toBeDisabled();
  });

  it('says it could not load the participants, and offers a retry, when the roster read fails', async () => {
    mocks.listSportLeagueParticipants.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down for a moment.' } },
      response: { status: 500 },
    });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByTestId('root-admin-map-finding-participant-error')).toBeInTheDocument();
  });

  it('says there is nothing to map when the finding no longer offers Map participant', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: findingFixture({ status: 'WAIVED', needsAction: false, actions: ['REOPEN'] }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByText('Nothing to map: this finding is no longer open.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-map-finding-participant-save')).not.toBeInTheDocument();
  });
});

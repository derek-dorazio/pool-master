import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
const ROSTER = 'root-admin-map-finding-participant-roster';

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

/** Opens a participant's "⋯" and chooses Map to this participant, which asks first. */
async function askToMap(participantId: string) {
  await userEvent.click(await screen.findByTestId(`${ROSTER}-actions-${participantId}`));
  await userEvent.click(await screen.findByTestId(`root-admin-map-finding-participant-map-${participantId}`));
  return screen.findByRole('dialog');
}

describe('RootAdminMapFindingParticipantPage', () => {
  it('lists the finding\'s own league\'s participants under what the feed sent, with the search box empty', async () => {
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByText('Ludvig Åberg')).toBeInTheDocument();
    expect(screen.getByText('Tom Kim')).toBeInTheDocument();
    expect(mocks.listSportLeagueParticipants).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'pga' } }));
    const header = screen.getByTestId('root-admin-map-finding-participant-page-header');
    expect(header).toHaveTextContent('BALLDONTLIE sent Ludvig Aberg (golfer-77)');
    expect(header).toHaveTextContent('PGA TOUR');
    expect(header).toHaveTextContent('Find the participant, then choose');
    expect(screen.getByRole('link', { name: 'Findings' })).toHaveAttribute('href', '/manage/findings');
    expect(within(screen.getByTestId(`${ROSTER}-row-participant-1`)).getByText('SWE')).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('asks with both names, maps the feed\'s id to the chosen participant, says so and returns to Findings', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED', actions: ['REOPEN'] }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    const question = await askToMap('participant-1');
    expect(question).toHaveTextContent('Map Ludvig Aberg (golfer-77) to Ludvig Åberg?');
    expect(mocks.mapProviderSyncFindingParticipant).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'Map participant' }));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalledWith(expect.objectContaining({
      path: { findingId: 'finding-1' }, body: { participantId: 'participant-1' },
    })));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/findings$/));
    expect(await screen.findByText(/^Map participant: .*Ludvig Aberg \(golfer-77\)/)).toBeInTheDocument();
  });

  it('makes the findings and the participants it read stale once a participant is mapped', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({ data: { finding: findingFixture({ status: 'RESOLVED', actions: ['REOPEN'] }) } });
    const madeStale = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    render(<FindingsTestPage entry={MAP_PATH} />);
    const question = await askToMap('participant-1');
    fireEvent.click(within(question).getByRole('button', { name: 'Map participant' }));

    await waitFor(() => expect(mocks.mapProviderSyncFindingParticipant).toHaveBeenCalled());
    const namesRead = (name: string) => madeStale.mock.calls.some(([filters]) => JSON.stringify(filters?.queryKey).includes(name));
    await waitFor(() => expect(namesRead('countProviderSyncFindings')).toBe(true));
    expect(namesRead('listSportLeagueParticipants')).toBe(true);
    madeStale.mockRestore();
  });

  it('keeps the question open with the server\'s reason when the mapping is refused', async () => {
    mocks.mapProviderSyncFindingParticipant.mockResolvedValue({
      error: { error: { code: 'SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE', kind: 'VALIDATION', message: 'Tom Kim is not in PGA TOUR.' } },
      response: { status: 422 },
    });
    render(<FindingsTestPage entry={MAP_PATH} />);

    const question = await askToMap('participant-2');
    fireEvent.click(within(question).getByRole('button', { name: 'Map participant' }));

    expect(await within(question).findByRole('alert')).not.toBeEmptyDOMElement();
    expect(screen.getByTestId('location')).toHaveTextContent(MAP_PATH);
  });

  it('shows only the participants whose name matches the search, and says so when none does', async () => {
    render(<FindingsTestPage entry={MAP_PATH} />);
    await screen.findByText('Tom Kim');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ludvig' } });
    await waitFor(() => expect(screen.queryByText('Tom Kim')).not.toBeInTheDocument());
    expect(screen.getByText('Ludvig Åberg')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Nobody Here' } });
    expect(await screen.findByText('No participants match.')).toBeInTheDocument();
  });

  it('names the finding by its league alone when it names no Provider', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: findingFixture({ providerValueName: null, provider: null }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    await screen.findByText('Tom Kim');
    const header = screen.getByTestId('root-admin-map-finding-participant-page-header');
    expect(header).toHaveTextContent('golfer-77');
    expect(header).not.toHaveTextContent('sent');
  });

  it('says it could not load the participants, and offers a retry, when the roster read fails', async () => {
    mocks.listSportLeagueParticipants.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down for a moment.' } },
      response: { status: 500 },
    });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByText(/We could not load the participants right now/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('says there is nothing to map, and lists no one, when the finding no longer offers Map participant', async () => {
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: findingFixture({ status: 'WAIVED', needsAction: false, actions: ['REOPEN'] }) } });
    render(<FindingsTestPage entry={MAP_PATH} />);

    expect(await screen.findByText('Nothing to map: this finding is no longer open.')).toBeInTheDocument();
    expect(screen.queryByText(/Find the participant, then choose/)).not.toBeInTheDocument();
    expect(mocks.listSportLeagueParticipants).not.toHaveBeenCalled();
  });
});

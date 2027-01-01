import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PerpetualTrophyDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { CupRaceChart, PerpetualTrophies, SquadPerpetualPlates } from './index';

const listPerpetualTrophiesMock = vi.fn();
bindApiMocks({ listPerpetualTrophies: listPerpetualTrophiesMock });

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
}

describe('CupRaceChart', () => {
  it('draws a line for every squad it is given, in the order given, and says each one\'s total', () => {
    render(<CupRaceChart focusSquadId="b" series={[{ squadId: 'a', squadName: 'Aces', points: [0, 100] }, { squadId: 'b', squadName: 'Birdies', points: [0, 255] }]} />);

    expect(screen.getAllByTestId(/^cup-race-line-/).map((line) => line.dataset['testid'])).toEqual(['cup-race-line-a', 'cup-race-line-b']);
    expect(screen.getByRole('img')).toHaveAccessibleName(expect.stringContaining('Aces 10, Birdies 25.5'));
  });

  it('draws the focus squad\'s line heavier than the rest', () => {
    render(<CupRaceChart focusSquadId="b" series={[{ squadId: 'a', squadName: 'Aces', points: [0, 10] }, { squadId: 'b', squadName: 'Birdies', points: [0, 5] }]} />);

    const width = (squadId: string) => Number(screen.getByTestId(`cup-race-line-${squadId}`).getAttribute('stroke-width'));
    expect(width('b')).toBeGreaterThan(width('a'));
  });

  it('draws no chart before a contest has counted', () => {
    render(<CupRaceChart focusSquadId={null} series={[{ squadId: 'a', squadName: 'Aces', points: [0] }]} />);

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

const trophy: PerpetualTrophyDto = {
  templateId: 'template-1',
  slotDefinitionIds: [],
  name: 'US Open Bracket',
  sportLeagueName: 'ATP',
  contestType: 'BRACKET',
  plates: [{ seasonId: 'season-2026', seasonName: '2026', year: 2026, winners: [{ squadId: 'a', squadName: 'Aces', squadIconKey: 'CAPTAIN_SMILE_FIELD' }] }],
};

describe('PerpetualTrophies', () => {
  beforeEach(() => {
    listPerpetualTrophiesMock.mockReset();
  });

  it('reads the league\'s trophies and names each plate\'s winners', async () => {
    listPerpetualTrophiesMock.mockResolvedValue({ data: { trophies: [trophy] } });
    inApp(<PerpetualTrophies leagueId="league-1" />);

    expect(await screen.findByTestId('perpetual-plate-season-2026')).toHaveTextContent('2026Aces');
  });

  it('offers Try again when the read fails', async () => {
    listPerpetualTrophiesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    inApp(<PerpetualTrophies leagueId="league-1" />);

    expect(within(await screen.findByTestId('perpetual-trophies-error')).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('draws nothing for a league with no trophy', async () => {
    listPerpetualTrophiesMock.mockResolvedValue({ data: { trophies: [] } });
    const { container } = inApp(<PerpetualTrophies leagueId="league-1" />);

    await vi.waitFor(() => expect(listPerpetualTrophiesMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});

describe('SquadPerpetualPlates', () => {
  it('names the Season, the trophy and its sports league on each plate the squad won', () => {
    inApp(<SquadPerpetualPlates plates={[{ trophy, plate: trophy.plates[0] }]} />);

    expect(screen.getByTestId('team-history-plate-template-1-season-2026')).toHaveTextContent('2026 US Open Bracket (ATP)');
  });
});

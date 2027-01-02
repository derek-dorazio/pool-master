import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sport } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { rosterPicks, standingPick, type RosterPicks } from '../test/entry-standing-fixtures';
import { compositeLineup, golfLineup, knockoutLineup, raceLineup } from '../test/leaderboard-fixtures';
import { eventRoundsResponse, TOURNAMENT_ROUND_SLOTS } from '../test/round-slots';
import { LineupTable } from './index';

const { listEventRoundsMock } = vi.hoisted(() => ({ listEventRoundsMock: vi.fn() }));
bindApiMocks({ listEventRounds: listEventRoundsMock });

beforeEach(() => {
  listEventRoundsMock.mockReset().mockResolvedValue(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));
});

function showLineup(lineup: RosterPicks, sport: Sport = 'GOLF', participant = 'golfer') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LineupTable entryId="entry-1" eventId="event-1" lineup={lineup} participant={participant} sport={sport} />
    </QueryClientProvider>,
  );
}

const row = (pickId = 'pick-1') => screen.getByTestId(`contest-leaderboard-pick-entry-1-${pickId}`);

describe('LineupTable', () => {
  it.each<[string, RosterPicks, Sport, string, string, string]>([
    ['golf\'s rounds', golfLineup(), 'GOLF', 'golfer', 'PosGolferTotThrR1R2', 'T2Scottie SchefflerTier 1-7968-3'],
    ['a race\'s finish', raceLineup(), 'HORSE_RACING', 'horse', 'PosHorseTotFinish', '1Mystik DanTier 1101'],
    ['a team\'s wins, upset bonus and standing', knockoutLineup(), 'BASKETBALL', 'team', 'PosTeamTotWinsUpsetStatus', '—DukeTier 1 · Round of 32: beat TEX72+5In'],
    ['a player\'s games, with the stats that scored', compositeLineup(), 'FOOTBALL', 'player', 'PosPlayerTotGames', '—Josh Allen$9,000 · 2 passing touchdowns (12) · 290 passing yards (11.6)23.61'],
    ['nothing more before anything is scored', rosterPicks({ picks: [standingPick({ golf: null, totalText: null, eventDisplayPosition: null })] }), 'GOLF', 'golfer', 'PosGolferTot', '—Scottie SchefflerTier 1—'],
  ])('heads the place, participant and total, then %s', async (_, lineup, sport, participant, heads, pick) => {
    showLineup(lineup, sport, participant);

    expect(await screen.findByTestId('contest-leaderboard-column-headers')).toHaveTextContent(heads);
    expect(row()).toHaveTextContent(pick);
  });

  it('marks a pick outside the count, and explains it and what its unplayed round counts as under the picks', () => {
    showLineup(golfLineup());

    expect(within(row('pick-2')).getByTestId(/-name$/)).toHaveAttribute('data-dropped', 'true');
    expect(within(row('pick-1')).getByTestId(/-name$/)).not.toHaveAttribute('data-dropped');
    expect(screen.getByLabelText('Round 2 not played, counts as +8 against par')).toHaveAttribute('data-unplayed', 'true');
    expect(screen.getByTestId('contest-leaderboard-dropped-note')).toBeInTheDocument();
    expect(screen.getByText(/count as \+8 against par/)).toBeInTheDocument();
  });

  it('shows a dash for each figure of a pick with nothing posted, never a zero', () => {
    showLineup(rosterPicks({ picks: [standingPick({ eventDisplayPosition: null, totalText: null, tierNumber: null, golf: { unplayedRoundNumbers: [], currentRoundNumber: 1, rounds: [] } })] }));

    expect(row()).toHaveTextContent(/^—Scottie Scheffler————$/);
  });

  it('keeps the heads and rows back until the rounds its teams\' games are told by have loaded', async () => {
    let answer: (value: unknown) => void = () => undefined;
    listEventRoundsMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    showLineup(knockoutLineup(), 'BASKETBALL', 'team');

    expect(screen.queryByTestId('contest-leaderboard-column-headers')).not.toBeInTheDocument();
    answer(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));

    expect(await screen.findByTestId('contest-leaderboard-column-headers')).toBeInTheDocument();
    // Its gold names read on the navy row only while it says it is one.
    expect(screen.getByTestId('contest-leaderboard-column-headers')).toHaveAttribute('data-surface', 'inverse');
  });

  it('names the round a team went out in beside its standing, and opens its wins to the games they were won in', async () => {
    showLineup(knockoutLineup(), 'BASKETBALL', 'team');

    const out = await screen.findByTestId('contest-leaderboard-pick-entry-1-pick-2');
    expect(out).toHaveTextContent(/Out · Round of 32$/);
    fireEvent.click(within(row()).getByRole('button'));

    expect(await screen.findByText('beat UVM')).toBeInTheDocument();
  });
});

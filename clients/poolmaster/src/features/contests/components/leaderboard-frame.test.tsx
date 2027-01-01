import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ContestFormat, ContestStatus } from '@poolmaster/contract';
import { describe, expect, it, vi } from 'vitest';
import type { ContestEntryStandingSummaryDto } from '@/lib/api';
import { buildContest } from '../test/contest-admin-fixtures';
import { finalBoard, rosterRowFixture } from '../test/leaderboard-fixtures';
import { LeaderboardFrame, type FinalStandings } from './leaderboard-frame';

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

const contest = buildContest({ id: 'contest-1', myEntryIds: [], name: 'Masters Pool', sportEvents: [], coveredSlots: [], currentSlotId: null, status: ContestStatus.ACTIVE });

function renderFrame(props: Partial<Parameters<typeof LeaderboardFrame>[0]> = {}) {
  // The frame reads the contest's league to check the URL names it (#1412); this contest names none.
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LeaderboardFrame contest={contest} leagueCode="BIGDAWGS" notes={<p>Your best: T1</p>} {...props}>
          <p>The board</p>
        </LeaderboardFrame>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** One entry on a final board: its place, its total, and whether it is the viewer's. */
function standing(name: string, position: number | null, totalText: string | null, isMine = false): ContestEntryStandingSummaryDto {
  return { ...rosterRowFixture(position ?? 0, name), id: name, squad: { id: isMine ? 'mine' : 'theirs', name: 'A team' }, position, totalText };
}

const standingsOf = (entries: ContestEntryStandingSummaryDto[]): FinalStandings => ({
  entries: finalBoard({ entries }).entries,
  isMine: (entry) => entry.squad.id === 'mine',
  scoreOf: (totalText) => `${totalText} pts`,
});

describe('LeaderboardFrame', () => {
  it('frames the board under the contest\'s name, with no tabs, and its notes under the title', () => {
    renderFrame();

    expect(screen.getByTestId('contest-leaderboard-header-name')).toHaveTextContent('Masters Pool');
    expect(screen.queryByTestId('contest-menu-leaderboard')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard')).toHaveTextContent('Your best: T1');
    expect(screen.getByTestId('contest-leaderboard')).toHaveTextContent('The board');
  });

  const scheduled = { ...contest, endsAt: null, sportEvents: [], startsAt: '2026-11-20T01:15:00.000Z' };

  it('says when the first game starts while a live prediction contest has nothing scored', () => {
    renderFrame({ contest: { ...scheduled, contestFormat: ContestFormat.PREDICTION }, isUnscored: true });

    expect(screen.getByTestId('contest-leaderboard-first-start')).toHaveTextContent(/^First game /);
  });

  it('says when scoring starts on any other live contest with nothing scored', () => {
    renderFrame({ contest: { ...scheduled, contestFormat: ContestFormat.ROSTER }, isUnscored: true });

    expect(screen.getByTestId('contest-leaderboard-first-start')).toHaveTextContent(/^Scoring starts /);
  });

  it('drops the first-start chip once anything is scored', () => {
    renderFrame({ contest: scheduled });

    expect(screen.queryByTestId('contest-leaderboard-first-start')).not.toBeInTheDocument();
  });

  it('never shows the first-start chip on a final contest', () => {
    renderFrame({ contest: { ...scheduled, status: ContestStatus.COMPLETED }, isUnscored: true });

    expect(screen.queryByTestId('contest-leaderboard-first-start')).not.toBeInTheDocument();
  });

  it('says nothing about settlement while the contest is live', () => {
    renderFrame();

    expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();
  });

  it('says the standings are frozen once the contest is final, in an (i) beside the Final chip rather than under the title', async () => {
    renderFrame({ contest: { ...contest, status: ContestStatus.COMPLETED } });

    const header = within(screen.getByTestId('contest-leaderboard-header'));
    expect(header.getByText('Final')).toBeInTheDocument();
    expect(screen.queryByText('Final result: these standings are frozen at settlement.')).not.toBeInTheDocument();
    fireEvent.click(header.getByTestId('contest-leaderboard-settled-note'));
    expect(await screen.findByTestId('contest-leaderboard-settled-note-card')).toHaveTextContent('Final result: these standings are frozen at settlement.');
  });

  it('says it in the board\'s own words', async () => {
    renderFrame({ contest: { ...contest, status: ContestStatus.COMPLETED }, settledNote: 'The winners are frozen.' });

    fireEvent.click(screen.getByTestId('contest-leaderboard-settled-note'));
    expect(await screen.findByTestId('contest-leaderboard-settled-note-card')).toHaveTextContent('The winners are frozen.');
  });

  it('opens a final board on its winners banner, with the viewer\'s finish', () => {
    renderFrame({
      contest: { ...contest, status: ContestStatus.COMPLETED },
      standings: standingsOf([
        standing('Big Hitters', 1, '11'),
        standing('Lakers 2', 2, '10'),
        standing('Sharks 1', 3, '9', true),
      ]),
    });

    expect(screen.getByTestId('contest-winners-winner-names')).toHaveTextContent('Big Hitters');
    expect(screen.getByTestId('contest-winners-silver')).toHaveTextContent('Lakers 210 pts');
    expect(screen.getByTestId('contest-winners-bronze')).toHaveTextContent('Sharks 19 pts');
    expect(screen.getByTestId('contest-winners-yours')).toHaveTextContent('You finished 3rd of 3');
  });

  it('shows the entry in 3rd beside a tie for 1st, and every finish of the viewer\'s own entries', () => {
    renderFrame({
      contest: { ...contest, status: ContestStatus.COMPLETED },
      standings: standingsOf([
        standing('Big Hitters', 1, '11'),
        standing('Lakers 2', 1, '11', true),
        standing('Sharks 1', 3, '9'),
        standing('Bears Den', 4, '8', true),
        standing('Never Submitted', null, null, true),
      ]),
    });

    expect(screen.getByTestId('contest-winners-winner')).toHaveTextContent('Tied for 1stBig HittersLakers 211 pts');
    expect(screen.queryByTestId('contest-winners-silver')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-winners-bronze')).toHaveTextContent('3rdSharks 19 pts');
    expect(screen.getByTestId('contest-winners')).not.toHaveTextContent('Bears Den');
    expect(screen.getByTestId('contest-winners-yours')).toHaveTextContent('You finished 1st and 4th of 5');
  });

  it('shows no winners banner while the contest is live, or for a board that names no standings', () => {
    renderFrame({ standings: standingsOf([standing('Big Hitters', 1, '11')]) });
    expect(screen.queryByTestId('contest-winners')).not.toBeInTheDocument();
  });

  it('names no winner the API gives no podium place, whatever place the entry holds', () => {
    const { entries } = standingsOf([standing('Big Hitters', 1, '11')]);
    renderFrame({
      contest: { ...contest, status: ContestStatus.COMPLETED },
      standings: { ...standingsOf([]), entries: entries.map((entry) => ({ ...entry, podiumPlace: null })) },
    });

    expect(screen.queryByText('Big Hitters')).not.toBeInTheDocument();
  });

  it('leaves the settled note out when the board says null', () => {
    renderFrame({ contest: { ...contest, status: ContestStatus.COMPLETED }, settledNote: null });

    expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();
  });
});

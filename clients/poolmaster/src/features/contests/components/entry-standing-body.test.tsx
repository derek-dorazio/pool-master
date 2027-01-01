import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ContestEntryStandingDetailDto } from '@/lib/api';
import { EntryStandingBody } from './entry-standing-body';
import { rosterPicks, pickEmPicks, standingPick, standingWith, survivorPicks } from '../test/entry-standing-fixtures';

const CONTEST = { coveredSlots: [], picksPlayers: false, sport: 'GOLF' as const };

function openWith(picks: ContestEntryStandingDetailDto['picks'], { isMine = false } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EntryStandingBody contest={CONTEST} entry={standingWith(picks)} isMine={isMine} />
    </QueryClientProvider>,
  );
}

describe('EntryStandingBody: what an opened entry shows when it has little to show', () => {
  it('says a lineup has no pick in the event shown, with no column heads over nothing', () => {
    openWith(rosterPicks({ picks: [] }));

    expect(screen.getByTestId('entry-standing-no-picks')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-column-headers')).not.toBeInTheDocument();
  });

  it('shows what a budget lineup cost against its cap', () => {
    openWith(rosterPicks({ lineupValue: 'PRICE', spend: { spent: 42000, salaryCap: 50000 } }));
    expect(screen.getByTestId('entry-standing-spend')).toHaveTextContent('$42,000 of $50,000');
  });

  it('shows a budget lineup\'s cost alone where the event has no cap', () => {
    openWith(rosterPicks({ lineupValue: 'PRICE', spend: { spent: 42000, salaryCap: null } }));

    expect(screen.getByTestId('entry-standing-spend')).toHaveTextContent('$42,000');
    expect(screen.getByTestId('entry-standing-spend')).not.toHaveTextContent(' of ');
  });

  it('explains a struck-through pick only when a pick is outside the count', () => {
    openWith(rosterPicks({ picks: [standingPick(), standingPick({ pickId: 'pick-2', isDropped: true })] }));

    expect(screen.getByTestId('contest-leaderboard-dropped-note')).toBeInTheDocument();
  });

  it('lists a Season team not in the shown event after the picks with no score, and the standing the API sends for it', () => {
    const inEvent = standingPick({
      golf: null, participantName: 'France', tierNumber: null, totalText: '3',
      knockout: { wins: 1, upsetBonusPoints: 0, standing: 'IN', outInRoundNumber: null, games: [], nextGame: null },
    });
    openWith(rosterPicks({
      picks: [inEvent],
      picksOutsideField: [
        { pickId: 'pick-8', participantId: 'participant-8', participantName: 'Morocco', standing: 'IN' },
        { pickId: 'pick-9', participantId: 'participant-9', participantName: 'Qatar', standing: 'OUT' },
      ],
    }));

    const [picked, stillIn, out] = ['pick-1', 'pick-8', 'pick-9'].map((pickId) => screen.getByTestId(`contest-leaderboard-pick-entry-2-${pickId}`));
    expect(picked).toHaveTextContent('France');
    expect(stillIn).toHaveTextContent('Morocco');
    expect(within(stillIn).getByText('In')).toBeInTheDocument();
    expect(out).toHaveTextContent('Qatar');
    expect(within(out).getByText('Out')).toBeInTheDocument();
    expect(out).not.toHaveTextContent('3');
  });

  it('says none of a pick\'em entry\'s picks can be shown yet, rather than an empty table', () => {
    openWith(pickEmPicks({ picks: [] }));

    expect(screen.getByTestId('entry-standing-no-picks')).toBeInTheDocument();
    expect(screen.queryByTestId('entry-standing-pick-em')).not.toBeInTheDocument();
  });

  it('marks a pick\'em pick whose spread game landed on the line as a push, neither right nor missed', () => {
    const [pick] = pickEmPicks().picks;
    openWith(pickEmPicks({ picks: [{ ...pick, outcome: 'PUSH', points: 0 }] }));

    const shown = screen.getByTestId('entry-standing-game-week2-game-1-pick-entry-2');
    expect(shown).toHaveTextContent(/push$/);
    expect(within(shown).queryByLabelText('Right')).not.toBeInTheDocument();
    expect(within(shown).queryByLabelText('Missed')).not.toBeInTheDocument();
  });

  it('says a survivor entry has no pick in a week that has not gone against it', () => {
    openWith(survivorPicks({ outcome: null, pick: null }), { isMine: true });

    expect(screen.getByTestId('entry-standing-no-picks')).toBeInTheDocument();
  });
});

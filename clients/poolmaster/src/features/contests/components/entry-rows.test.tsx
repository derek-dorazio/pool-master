import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ContestEntryStandingDetailDto } from '@/lib/api';
import { ContestPageScene } from '../test/contest-page-scene';
import { knockoutLineup, golfLineup, rosterContestFixture, rosterLeaderboardFixture } from '../test/leaderboard-fixtures';
import { EntryRows } from './index';

const contest = rosterContestFixture();
const { entries } = rosterLeaderboardFixture();

/** The rows on a contest page whose every read is answered, so a read of anything else would fail to draw. */
function Rows({ picks, onSearch = () => undefined, ...props }: Partial<Parameters<typeof EntryRows>[0]> & { picks?: ContestEntryStandingDetailDto['picks'] }) {
  const [search, setSearch] = useState('');
  return (
    <ContestPageScene contest={contest} entries={entries} picks={picks}>
      <EntryRows
        contest={contest}
        emptyMessage="Nobody entered."
        entries={entries}
        isMine={(entry) => entry.id === 'entry-1'}
        leagueCode="BIGDAWGS"
        onSearch={(text) => { setSearch(text); onSearch(text); }}
        search={search}
        shownEntries={entries}
        slot={contest.coveredSlots[0]}
        {...props}
      />
    </ContestPageScene>
  );
}

const show = (props: Parameters<typeof Rows>[0] = {}) => render(<MemoryRouter><Rows {...props} /></MemoryRouter>);

describe('EntryRows', () => {
  it('opens an entry on the picks it made in the slot shown, leaving the others closed', () => {
    show({ picks: golfLineup() });

    fireEvent.click(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2'));

    expect(screen.getByTestId('contest-leaderboard-pick-entry-2-pick-1')).toHaveTextContent('Scottie Scheffler');
    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-1')).toHaveAttribute('aria-expanded', 'false');
  });

  it('tells a lineup of teams by the rounds its games were played in', () => {
    show({ picks: knockoutLineup() });

    fireEvent.click(screen.getByTestId('contest-leaderboard-entry-toggle-entry-1'));

    expect(screen.getByTestId('contest-leaderboard-pick-entry-1-pick-2')).toHaveTextContent('Round of 32: lost to Iowa');
  });

  it('names the team behind an entry and its owners in the (i) after its name', async () => {
    show();

    fireEvent.click(screen.getByRole('button', { name: 'About Chalk Talk' }));

    expect(await screen.findByTestId('contest-leaderboard-entry-peek-entry-2-card')).toHaveTextContent('Team 2');
  });

  it('says a board\'s own note under each name and what its totals count, where it gives them', () => {
    show({ note: (entry) => `${entry.name} is level`, totalCaption: 'Weeks' });

    expect(screen.getByTestId('contest-leaderboard-note-entry-2')).toHaveTextContent('Chalk Talk is level');
    expect(screen.getByTestId('contest-leaderboard-entry-entry-2')).toHaveTextContent('-8Weeks');
  });

  it('hands on what is typed in its search, and narrows nothing itself', () => {
    const onSearch = vi.fn();
    show({ onSearch });

    fireEvent.change(screen.getByTestId('contest-leaderboard-search'), { target: { value: 'chalk' } });

    expect(onSearch).toHaveBeenCalledExactlyOnceWith('chalk');
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();
  });

  it('tells an empty board, in its own words, from a search that kept no row', () => {
    const { unmount } = show({ entries: [], shownEntries: [] });
    expect(screen.getByTestId('contest-leaderboard-entries')).toHaveTextContent('Nobody entered.');
    unmount();

    show({ shownEntries: [] });
    expect(screen.getByTestId('contest-leaderboard-no-match')).toBeInTheDocument();
  });
});

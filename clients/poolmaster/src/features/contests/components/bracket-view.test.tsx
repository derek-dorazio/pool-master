import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setDeviceWidth } from '@/test/device-color-scheme';
import { TEAMS, beforeStart, byeBracketGames, emptyBracketGames, filledBracketGames, type BracketFacts } from '../test/bracket-fixtures';
import { seatBracketGames } from '../test/bracket-seat-fixture';
import { midTournamentBracket, tournamentBracket } from '../test/bracket-tournament-fixture';
import { BracketView, type BracketMode } from './bracket-view';

function renderView(facts: BracketFacts = midTournamentBracket(), mode?: BracketMode) {
  render(<BracketView {...facts} isOwnEntry mode={mode} tiebreaker={{ value: 148, format: 'SINGLE_GAME', sport: 'BASKETBALL' }} />);
}

/** A pick mode whose presses are a setup preview's trials, which save nothing. */
const trialMode = (choose: (holderId: string) => void, isHeld = false): BracketMode => ({
  kind: 'pick',
  pressOf: (_game, team) => ({ trial: { choose: () => choose(team.holderId), isHeld } }),
});

/** A bracket of more than four parts is chosen from the region picker. */
const regionPicker = () => screen.getByRole('combobox', { name: 'Region' });

function openPart(name: string) {
  const option = within(regionPicker()).getByRole<HTMLOptionElement>('option', { name });
  fireEvent.change(regionPicker(), { target: { value: option.value } });
}

const shownRounds = () => screen.getAllByTestId('bracket-round-nav-shown').map((label) => label.textContent);

describe('BracketView on a phone', () => {
  it('shows one region at a time, picked from a list of the regions in bracket order then the Final Four when there are more than four parts', () => {
    renderView();

    expect(screen.getByTestId('bracket-board')).toHaveAttribute('data-layout', 'phone');
    expect(within(regionPicker()).getAllByRole('option').map((option) => option.textContent)).toEqual(['South', 'East', 'West', 'Midwest', 'Final Four']);
    expect(regionPicker()).toHaveDisplayValue('South');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-game-4-1')).toBeInTheDocument();
    expect(screen.queryByTestId('bracket-game-4-2')).not.toBeInTheDocument();
  });

  it('opens a region at the round being played, two rounds and the region\'s winner, with the round before as a link back', () => {
    renderView();

    expect(shownRounds()).toEqual(['Sweet 16', 'Elite Eight']);
    expect(screen.getByTestId('bracket-round-nav-back')).toHaveTextContent('Round of 32');
    expect(screen.queryByTestId('bracket-round-nav-next')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-region-winner')).toHaveTextContent('Auburn');
    expect(screen.queryByTestId('bracket-champion')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bracket-view-tiebreaker')).not.toBeInTheDocument();
  });

  it('moves a round at a time with the round links, dropping the winner until the last round is back on screen', () => {
    renderView();

    fireEvent.click(screen.getByTestId('bracket-round-nav-back'));
    expect(shownRounds()).toEqual(['Round of 32', 'Sweet 16']);
    expect(screen.getByTestId('bracket-round-nav-back')).toHaveTextContent('First Round');
    expect(screen.getByTestId('bracket-round-nav-next')).toHaveTextContent('Elite Eight');
    expect(screen.queryByTestId('bracket-region-winner')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('bracket-round-nav-back'));
    expect(shownRounds()).toEqual(['First Round', 'Round of 32']);
    expect(screen.queryByTestId('bracket-round-nav-back')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('bracket-round-nav-next'));
    fireEvent.click(screen.getByTestId('bracket-round-nav-next'));
    expect(shownRounds()).toEqual(['Sweet 16', 'Elite Eight']);
    expect(screen.getByTestId('bracket-region-winner')).toBeInTheDocument();
  });

  it('moves rounds with a swipe, as the links do, and ignores a touch that barely moves', () => {
    renderView();
    const rounds = screen.getByTestId('bracket-region-rounds');
    const swipe = (from: number, to: number) => {
      fireEvent.touchStart(rounds, { touches: [{ clientX: from }] });
      fireEvent.touchEnd(rounds, { changedTouches: [{ clientX: to }] });
    };

    swipe(100, 300);
    expect(shownRounds()).toEqual(['Round of 32', 'Sweet 16']);
    swipe(100, 120);
    expect(shownRounds()).toEqual(['Round of 32', 'Sweet 16']);
    swipe(300, 100);
    expect(shownRounds()).toEqual(['Sweet 16', 'Elite Eight']);
  });

  it('switches between up to four parts with the section switch, not a picker', () => {
    renderView({ games: filledBracketGames(), currentRoundNumber: 1, champion: null });

    const parts = within(screen.getByRole('radiogroup', { name: 'Region' }));
    expect(parts.getAllByRole('radio').map((part) => part.textContent)).toEqual(['East', 'West', 'National Championship']);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.click(parts.getByRole('radio', { name: 'National Championship' }));
    expect(screen.getByTestId('bracket-middle')).toBeInTheDocument();
    expect(screen.queryByTestId('bracket-round-nav')).not.toBeInTheDocument();
  });

  it('opens before the tournament at the first round', () => {
    renderView(tournamentBracket({ playedRounds: 0 }));

    expect(shownRounds()).toEqual(['First Round', 'Round of 32']);
    expect(screen.getByTestId('bracket-round-nav-next')).toHaveTextContent('Sweet 16');
  });

  it('lays the Final Four part out like the desktop middle, with no round row: semifinals either side, the final with the champion, then the tiebreaker', () => {
    renderView();
    openPart('Final Four');

    const middle = screen.getByTestId('bracket-middle');
    expect(screen.queryByTestId('bracket-round-nav')).not.toBeInTheDocument();
    expect(within(middle).getByTestId('bracket-game-5-1')).toHaveTextContent('Auburn');
    expect(within(middle).getByTestId('bracket-game-5-2')).toHaveTextContent('Kentucky');
    expect(within(middle).getByTestId('bracket-game-6-1')).toBeInTheDocument();
    expect(within(middle).getByTestId('bracket-champion')).toHaveTextContent('Your champion');
    expect(within(middle).getByTestId('bracket-champion-name')).toHaveTextContent('Auburn');
    expect(within(middle).getByTestId('bracket-view-tiebreaker')).toHaveTextContent('Tiebreaker: 148 total points in the final.');
    const [semifinalOne, final, semifinalTwo] = ['bracket-game-5-1', 'bracket-game-6-1', 'bracket-game-5-2'].map((id) => screen.getByTestId(id));
    expect(semifinalOne.compareDocumentPosition(final) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(final.compareDocumentPosition(semifinalTwo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('greys the champion card and strikes the name once the champion is out', () => {
    renderView(tournamentBracket({ playedRounds: 5, realUpsets: [[5, 'Duke']] }));
    openPart('Final Four');

    expect(screen.getByTestId('bracket-champion')).toHaveAttribute('data-out', 'true');
    expect(screen.getByLabelText('Out')).toBeInTheDocument();
  });

  it('makes each line the entry can still pick a choice of its game, and tells the page which team was pressed', () => {
    const choose = vi.fn();
    renderView(beforeStart(emptyBracketGames()), trialMode(choose));

    const vermont = screen.getByTestId(`bracket-game-1-1-team-${TEAMS.vermont.sportEventParticipantId}`);
    // A game is one answer between its two lines.
    expect(vermont).toHaveAttribute('role', 'radio');
    expect(vermont).not.toBeChecked();
    expect(screen.getByRole('radiogroup', { name: 'Duke vs Vermont' })).toContainElement(vermont);
    fireEvent.click(vermont);
    expect(choose).toHaveBeenCalledWith(TEAMS.vermont.sportEventParticipantId);
    // A later line waits for the picks before it and is no choice.
    expect(screen.getByTestId('bracket-game-2-1-open-home')).toHaveTextContent('Elite Eight winner');
    expect(screen.getByTestId('bracket-game-2-1-open-home')).not.toHaveAttribute('role');
  });

  it('makes no choice of a game the API says takes no pick, beside one that still does', () => {
    const games = emptyBracketGames().map((game) => (game.roundNumber === 1 && game.matchNumber === 1 ? { ...game, canPick: false } : game));
    renderView(beforeStart(games), trialMode(vi.fn()));

    expect(within(screen.getByTestId('bracket-game-1-1')).queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-game-1-1')).toHaveTextContent('Duke');
    expect(within(screen.getByTestId('bracket-game-1-2')).getAllByRole('radio')).toHaveLength(2);
  });

  it('says on the line why the API refuses a team, and takes no press on it', () => {
    const games = emptyBracketGames().map((game) => ({
      ...game,
      sides: game.sides.map((side) => (side.predictedTeam?.sportEventParticipantId === TEAMS.vermont.sportEventParticipantId
        ? { ...side, pickRefusal: 'TEAM_WITHDRAWN' as const }
        : side)),
    }));
    const choose = vi.fn();
    renderView(beforeStart(games), trialMode(choose));

    const vermont = screen.getByTestId(`bracket-game-1-1-team-${TEAMS.vermont.sportEventParticipantId}`);
    // The line itself draws the reason, marked unread since the choice around it speaks it.
    expect(within(vermont).getByText('Withdrawn', { selector: '[aria-hidden="true"]' })).toBeInTheDocument();
    expect(vermont).toHaveAccessibleDescription('Withdrawn');
    fireEvent.click(vermont);
    expect(choose).not.toHaveBeenCalled();
  });

  it('holds every pick while the page says a press cannot be taken', () => {
    const choose = vi.fn();
    renderView(beforeStart(emptyBracketGames()), trialMode(choose, true));

    const duke = screen.getByTestId(`bracket-game-1-1-team-${TEAMS.duke.sportEventParticipantId}`);
    expect(duke).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(duke);
    expect(choose).not.toHaveBeenCalled();
  });

  it('draws a bye as a decided team beside a line still waiting, and offers the team with the bye as a pick', () => {
    renderView(beforeStart(byeBracketGames()), trialMode(vi.fn()));

    const game = screen.getByTestId('bracket-game-2-1');
    expect(within(game).getByRole('radio', { name: /Duke/ })).toBeInTheDocument();
    expect(screen.getByTestId('bracket-game-2-1-open-away')).toHaveTextContent('Elite Eight winner');
  });

  it('makes nothing a button when it is only viewed, even where a game could still be picked', () => {
    renderView(beforeStart(emptyBracketGames()));

    expect(within(screen.getByTestId('bracket-game-1-1')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('bracket-game-1-1')).queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByTestId(`bracket-game-1-1-team-${TEAMS.duke.sportEventParticipantId}`)).toHaveTextContent('Duke');
  });

  it('makes only the seats the API offers buttons when seats are set, and opens the chooser for the seat pressed', () => {
    const onChooseSeat = vi.fn();
    render(<BracketView {...beforeStart([])} games={seatBracketGames()} isOwnEntry={false} mode={{ kind: 'seat', onChooseSeat }} />);

    fireEvent.click(screen.getByTestId(`bracket-game-1-1-team-${TEAMS.duke.sportEventParticipantId}`));
    expect(onChooseSeat).toHaveBeenCalledWith('seat-0-0');
    // A seat nobody holds says so, and opens its chooser too.
    const empty = screen.getByRole('button', { name: 'Empty seat' });
    fireEvent.click(empty);
    expect(onChooseSeat).toHaveBeenLastCalledWith('seat-0-1');
    // A line the API offers no seat for is plain, whatever round it is in.
    expect(screen.getByTestId('bracket-game-2-1-open-home')).toHaveTextContent('Elite Eight winner');
    expect(within(screen.getByTestId('bracket-game-2-1')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('draws a bracket with no regions as its middle alone, with nothing to pick a part by', () => {
    renderView(beforeStart(emptyBracketGames().map((game) => ({ ...game, seedGroupId: null, seedGroupName: null }))));

    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-middle')).toBeInTheDocument();
  });
});

describe('what a bracket is told of itself', () => {
  it('opens a region at the round it is told the bracket is on, whatever its games\' statuses are', () => {
    renderView({ ...midTournamentBracket(), currentRoundNumber: 2 });

    expect(shownRounds()).toEqual(['Round of 32', 'Sweet 16']);
  });

  it('opens a region switched to at its own round, not at the one the last region was moved to', () => {
    renderView();
    fireEvent.click(screen.getByTestId('bracket-round-nav-back'));
    expect(shownRounds()).toEqual(['Round of 32', 'Sweet 16']);

    openPart('East');

    expect(shownRounds()).toEqual(['Sweet 16', 'Elite Eight']);
  });

  it('opens a region at its last rounds once the bracket has moved past it, or is over', () => {
    for (const currentRoundNumber of [5, null]) {
      const { unmount } = render(<BracketView {...midTournamentBracket()} currentRoundNumber={currentRoundNumber} isOwnEntry />);
      expect(shownRounds()).toEqual(['Sweet 16', 'Elite Eight']);
      unmount();
    }
  });

  it('draws no champion where it is given none, even with the final picked', () => {
    renderView({ ...midTournamentBracket(), champion: null });
    openPart('Final Four');

    expect(screen.queryByTestId('bracket-champion')).not.toBeInTheDocument();
  });

  it('names a champion picked as a play-in\'s seat by the teams that may come through it, as its line does', () => {
    const fedSeat = { seasonSeatId: 'seat-16', seedNumber: 16, candidates: [TEAMS.vermont, TEAMS.akron] };
    renderView({ ...midTournamentBracket(), champion: { team: null, fedSeat, isOut: false } });
    openPart('Final Four');

    expect(screen.getByTestId('bracket-champion-name')).toHaveTextContent('Vermont / Akron');
  });

  it.each([
    ['BEST_OF', 'Tiebreaker: 212 total points in the last game of the final.'],
    ['AGGREGATE', 'Tiebreaker: 212 total points over every leg of the final.'],
  ] as const)('says what a guess counts of a final won as %s: "%s"', (format, guess) => {
    render(<BracketView {...midTournamentBracket()} isOwnEntry tiebreaker={{ value: 212, format, sport: 'BASKETBALL' }} />);
    openPart('Final Four');

    expect(screen.getByTestId('bracket-view-tiebreaker')).toHaveTextContent(guess);
  });

  it('says no tiebreaker was saved where the entry gave none', () => {
    render(<BracketView {...midTournamentBracket()} isOwnEntry tiebreaker={{ value: null, format: 'SINGLE_GAME', sport: 'BASKETBALL' }} />);
    openPart('Final Four');

    expect(screen.getByTestId('bracket-view-tiebreaker')).toHaveTextContent('No tiebreaker was saved.');
  });
});

describe('BracketView on a desktop', () => {
  it('draws every region and the middle at once, with no part switch or round row', () => {
    setDeviceWidth(1280);
    renderView();

    expect(screen.getByTestId('bracket-board')).toHaveAttribute('data-layout', 'desktop');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bracket-round-nav')).not.toBeInTheDocument();
    for (const region of ['South', 'East', 'West', 'Midwest']) {
      expect(screen.getByRole('region', { name: region })).toBeInTheDocument();
    }
    expect(screen.getByTestId('bracket-champion-name')).toHaveTextContent('Auburn');
    expect(screen.getByTestId('bracket-view-tiebreaker')).toBeInTheDocument();
  });

  it('switches to one region at a time when the window narrows to a phone', () => {
    setDeviceWidth(1280);
    renderView();
    expect(screen.getByTestId('bracket-board')).toHaveAttribute('data-layout', 'desktop');

    act(() => setDeviceWidth(390));
    expect(screen.getByTestId('bracket-board')).toHaveAttribute('data-layout', 'phone');
  });
});

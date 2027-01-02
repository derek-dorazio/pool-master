import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NFL_TEAMS, pickEmWeekFixture, week1Games } from '../test/pick-em-fixtures';
import type { PickEmWeek } from '../pick-em-week';
import { PickEmGames } from './index';

function drawWeek(week: PickEmWeek, { isOneSet = false }: { isOneSet?: boolean } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PickEmGames gamePicks={week} isOneSet={isOneSet} pressOf={() => ({ trial: { choose: () => undefined, isHeld: false } })} />
    </QueryClientProvider>,
  );
}

describe('PickEmGames', () => {
  it('lists the games in the order the answer sends them, and each game\'s sides in the order the answer sends them', () => {
    drawWeek(pickEmWeekFixture());

    const cards = within(screen.getByTestId('pick-em-games')).getAllByRole('listitem');
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual(['pick-em-game-1-1', 'pick-em-game-1-2', 'pick-em-game-1-3']);
    const sides = within(screen.getByTestId('pick-em-game-1-2')).getAllByRole('radio');
    expect(sides.map((side) => side.textContent)).toEqual([NFL_TEAMS.bills.name, NFL_TEAMS.chiefs.name]);
  });

  it('draws a game\'s sides in the order sent even when that is home first and side 2 first, never sorted again here', () => {
    const sent = week1Games();
    const turned = sent.map((game) => (game.matchNumber === 2 ? { ...game, sides: [...game.sides].reverse() } : game));
    drawWeek(pickEmWeekFixture({ games: turned }));

    const sides = within(screen.getByTestId('pick-em-game-1-2')).getAllByRole('radio');
    expect(sides.map((side) => side.textContent)).toEqual([NFL_TEAMS.chiefs.name, NFL_TEAMS.bills.name]);
  });

  it('makes each game its own choice, named by its teams, where the week takes a pick on every game', () => {
    drawWeek(pickEmWeekFixture());

    expect(screen.getAllByRole('radiogroup')).toHaveLength(3);
    expect(screen.getByRole('radiogroup', { name: 'Bills at Chiefs' })).toBeInTheDocument();
  });

  it('makes the whole week one choice where it takes one team among all its games', () => {
    drawWeek(pickEmWeekFixture(), { isOneSet: true });

    expect(screen.getAllByRole('radiogroup')).toHaveLength(1);
    expect(within(screen.getByRole('radiogroup')).getAllByRole('radio')).toHaveLength(6);
  });

  it('says a ranked week waits for its poll while its slate is not set', () => {
    drawWeek(pickEmWeekFixture({ slate: { rankedTopN: 25, setAt: null }, games: week1Games({ 1: { inSlate: false }, 2: { inSlate: false }, 3: { inSlate: false } }) }));

    expect(screen.getByTestId('pick-em-slate-waiting')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('says a week has no games where the answer lists none', () => {
    drawWeek(pickEmWeekFixture({ games: [] }));

    expect(screen.getByTestId('pick-em-no-games')).toBeInTheDocument();
  });
});

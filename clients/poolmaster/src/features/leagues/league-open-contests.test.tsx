import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LeagueOpenContests } from './league-open-contests';

describe('LeagueOpenContests', () => {
  it('says how many contests are open and when the first closes, as the API answers them', () => {
    render(<LeagueOpenContests open={{ leagueId: 'league-1', openCount: 2, closesAt: '2099-05-01T17:00:00.000Z' }} />);

    expect(screen.getByTestId('league-open-contests')).toHaveTextContent(/^2 open · closes .*2099/);
  });

  it('says only how many are open while none of them has a lock yet', () => {
    render(<LeagueOpenContests open={{ leagueId: 'league-1', openCount: 1, closesAt: null }} />);

    expect(screen.getByTestId('league-open-contests')).toHaveTextContent(/^1 open$/);
  });

  it('shows nothing for a league with nothing open', () => {
    const { container } = render(<LeagueOpenContests open={undefined} />);

    expect(container).toBeEmptyDOMElement();
  });
});

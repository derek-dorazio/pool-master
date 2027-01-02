import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ContestEventGroup, ContestType } from '@poolmaster/contract';
import { ContestEventTile } from './index';

const EVENT = {
  sportEventId: 'event-1',
  name: 'Masters Tournament',
  weekName: null,
  startDate: '2026-04-09T12:00:00.000Z',
  contestTypes: [
    { contestType: ContestType.TIERED, runningContestIds: [] },
    { contestType: ContestType.BUDGET_PICK, runningContestIds: ['contest-1'] },
    { contestType: ContestType.RANDOM_DRAW, runningContestIds: ['contest-2', 'contest-3'] },
  ],
};
const ID = 'create-contest-event-event-1';

function renderTile({ group = ContestEventGroup.READY, templateId }: { group?: ContestEventGroup; templateId?: string } = {}) {
  render(
    <MemoryRouter>
      <ContestEventTile asOf={{ answeredAt: '2026-04-01T12:00:00.000Z', receivedAt: Date.now() }} event={EVENT} group={group} leagueCode="BIGDAWGS" templateId={templateId} />
    </MemoryRouter>,
  );
}

describe('ContestEventTile', () => {
  it('names the event, when it starts and in how long, and opens its Set up with no format chosen', () => {
    renderTile();

    expect(screen.getByTestId(ID)).toHaveTextContent(/Masters Tournament.*4\/9\/2026 · In 8 days/);
    expect(screen.getByTestId(`${ID}-set-up`)).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new/event-1');
  });

  it('opens Set up on a contest type not yet running, carrying the link\'s template', () => {
    renderTile({ templateId: 't1' });

    const tiered = screen.getByTestId(`${ID}-TIERED`);
    expect(tiered).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new/event-1?format=TIERED&template=t1');
    expect(tiered).toHaveAccessibleName('Set up a Tiered contest on Masters Tournament');
    expect(screen.queryByTestId(`${ID}-TIERED-running`)).not.toBeInTheDocument();
  });

  it('checks a contest type the league already runs, and opens that contest, or the Contests list when it runs several', () => {
    renderTile();

    expect(screen.getByTestId(`${ID}-BUDGET_PICK`)).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
    expect(screen.getByTestId(`${ID}-BUDGET_PICK-running`)).toBeInTheDocument();
    expect(screen.getByTestId(`${ID}-RANDOM_DRAW`)).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests');
    expect(screen.getByTestId(`${ID}-RANDOM_DRAW-running`)).toBeInTheDocument();
  });

  it('puts an event coming soon on a different tile from one that is ready', () => {
    renderTile();
    renderTile({ group: ContestEventGroup.COMING_SOON });

    const [ready, comingSoon] = screen.getAllByTestId(ID);
    expect(ready).toHaveClass('bg-card');
    expect(comingSoon).toHaveClass('bg-background');
  });
});

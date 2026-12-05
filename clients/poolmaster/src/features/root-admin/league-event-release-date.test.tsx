import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SportLeagueEventOverviewDto } from '@/lib/api';
import { LeagueEventReleaseDate } from './league-event-release-date';

// The League page's Release date cell (#1889, #2049): the date the API decided, read as data.

function event(overrides: Partial<SportLeagueEventOverviewDto>): SportLeagueEventOverviewDto {
  return {
    id: 'evt-1',
    name: 'Wild Card',
    weekName: null,
    sportLeagueSeasonId: 's2027',
    startDate: '2027-01-10T18:00:00.000Z',
    endDate: null,
    status: 'DRAFT',
    releaseMode: 'AUTO',
    releaseAt: '2027-01-03T18:00:00.000Z',
    releaseAtKind: 'PLANNED',
    lastReleaseCheck: null,
    fieldSize: null,
    issues: [],
    lastSyncedAt: null,
    ...overrides,
  };
}

describe('LeagueEventReleaseDate', () => {
  it('shows nothing for an event with no release date, such as a draft with no slot left to start', () => {
    const { container } = render(<LeagueEventReleaseDate event={event({ releaseAt: null, releaseAtKind: null })} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows a released event\'s date plainly, with no check to open', () => {
    render(<LeagueEventReleaseDate event={event({ status: 'SCHEDULED', releaseAtKind: 'ACTUAL' })} />);

    expect(screen.getByText(/2027/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a planned date not yet tried with nothing to open', () => {
    render(<LeagueEventReleaseDate event={event({})} />);

    expect(screen.getByText(/2027/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens a held draft\'s latest check, naming each check that failed by its display string', async () => {
    render(<LeagueEventReleaseDate event={event({
      lastReleaseCheck: { checkedAt: '2027-01-04T18:00:00.000Z', outcome: 'HELD', failedChecks: ['SEEDS_PRESENT', 'CONTEST_SETUPS_ON'] },
    })} />);

    await userEvent.click(screen.getByRole('button', { name: 'Wild Card: latest release check' }));

    expect(await screen.findByText('Every participant seeded, Contest template on failed')).toBeInTheDocument();
  });

  it('says every check passed when the latest try found nothing holding it', async () => {
    render(<LeagueEventReleaseDate event={event({
      lastReleaseCheck: { checkedAt: '2027-01-04T18:00:00.000Z', outcome: 'RELEASED', failedChecks: [] },
    })} />);

    await userEvent.click(screen.getByRole('button', { name: 'Wild Card: latest release check' }));

    expect(await screen.findByText('Every check passed')).toBeInTheDocument();
  });
});

import { queryOptions, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContestDetailDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { ContestEntryFrame, ContestPageFrame } from './contest-header';
import { refusedByTheApi } from '@/test/refused-by-the-api';

const { getLeagueMock } = vi.hoisted(() => ({ getLeagueMock: vi.fn() }));

bindApiMocks({ getLeague: getLeagueMock });

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

const contest = {
  championshipYear: 2025,
  endsAt: '2026-02-09T03:00:00.000Z',
  id: 'contest-1',
  leagueId: 'league-1',
  myEntryIds: ['entry-1'],
  name: 'Masters Pool',
  sportEvents: [] as ContestDetailDto['sportEvents'],
  status: ContestStatus.ACTIVE,
} as ContestDetailDto;

function leagueRead(leagueCode: string) {
  return { data: { league: { id: 'league-1', leagueCode, name: 'Big Dawgs' }, membership: null, squadMembership: null } };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

/** Draws `page` at `url` under `/league/:leagueCode/contests/:contestId/*`, with where the URL ends up. */
function renderAt(page: ReactNode, url = '/league/BIGDAWGS/contests/contest-1') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route element={<>{page}<LocationProbe /></>} path="/league/:leagueCode/contests/:contestId/*" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getLeagueMock.mockResolvedValue(leagueRead('BIGDAWGS'));
});

afterEach(() => {
  vi.clearAllMocks();
});

function renderFrame({
  contestOverrides = {},
  title,
  url,
}: {
  contestOverrides?: Partial<ContestDetailDto>;
  title?: string;
  url?: string;
} = {}) {
  renderAt(
    <ContestPageFrame
      contest={{ ...contest, ...contestOverrides }}
      header={title === undefined ? undefined : { title }}
      testId="frame"
    >
      <p>Page body</p>
    </ContestPageFrame>,
    url,
  );
}

describe('ContestPageFrame', () => {
  it('heads the page with the contest name in the plain page header, with no card around it, and the body underneath', () => {
    renderFrame();

    expect(screen.getByRole('heading', { level: 1, name: 'Masters Pool' })).toHaveAttribute('data-testid', 'frame-header-name');
    expect(screen.getByTestId('frame-header').tagName).toBe('HEADER');
    expect(screen.getByTestId('frame-header-title-row')).not.toHaveClass('bg-card', 'rounded-lg');
    expect(screen.getByTestId('frame')).toHaveTextContent('Page body');
  });

  it('shows the contest\'s status badge in the header\'s status slot, on the title\'s line', () => {
    renderFrame();

    const status = screen.getByTestId('frame-header-status-slot');
    expect(status).toHaveTextContent('Live');
    expect(screen.getByTestId('frame-header-title-row')).toContainElement(status);
  });

  it('heads the page with its own title when it is about one entry', () => {
    renderFrame({ title: 'Casey Crushers 1' });

    expect(screen.getByTestId('frame-header-name')).toHaveTextContent('Casey Crushers 1');
  });

  it('carries no Leaderboard / Entries / My entry tabs: the contest has one page whose view follows its stage', () => {
    renderFrame();

    expect(screen.queryByRole('navigation', { name: 'Contest pages' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-menu-entries')).not.toBeInTheDocument();
  });
});

describe('The way back from a contest page', () => {
  it('draws no trail or back link of its own, the way back being the navigation\'s second row', () => {
    renderFrame({ title: 'Birdie Hunters 2', url: '/league/BIGDAWGS/contests/contest-1/entries/entry-9' });

    expect(screen.queryByRole('navigation', { name: 'Contest breadcrumbs' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Masters Pool' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to league' })).not.toBeInTheDocument();
  });

  it('says nothing in the header about the championship the contest counts toward, which only Set up names', () => {
    renderFrame();
    expect(screen.getByTestId('frame-header')).not.toHaveTextContent(/championship/i);
  });
});

describe('A contest page under the wrong league', () => {
  it('replaces the URL with the same page under the contest\'s own league, keeping its search', async () => {
    getLeagueMock.mockResolvedValue(leagueRead('OFFICE24'));

    renderFrame({ url: '/league/BIGDAWGS/contests/contest-1/leaderboard?mine=1' });

    await vi.waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/league/OFFICE24/contests/contest-1/leaderboard?mine=1'));
  });

  it('stays on the page when the URL names the contest\'s own league', async () => {
    renderFrame();

    await vi.waitFor(() => expect(getLeagueMock).toHaveBeenCalled());
    expect(screen.getByTestId('frame-header-name')).toHaveTextContent('Masters Pool');
    expect(screen.getByTestId('location')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1');
  });
});

describe('ContestEntryFrame', () => {
  const entry = { createdAt: '2026-10-20T15:00:00.000Z', updatedAt: '2026-10-29T15:00:00.000Z' };

  /** The frame over a read of the picks, which `answer` answers. */
  function drawEntryFrame(answer: () => Promise<{ status: ContestEntryStatus }>) {
    renderAt(
      <ContestEntryFrame
        contest={contest}
        entry={entry}
        failed="We couldn't load these picks."
        header={(picks) => ({
          phaseLabel: 'Open until the first game',
          rules: ['Confidence'],
          status: picks.status,
          statusLine: 'Not submitted · submit by Thu 8:15 PM',
          title: 'Birdie Hunters 2',
        })}
        loading="Loading the picks..."
        reads={queryOptions({ queryKey: ['picks'], queryFn: answer })}
        testId="picks"
      >
        {(picks) => <p>The picks are {picks.status}</p>}
      </ContestEntryFrame>,
      '/league/BIGDAWGS/contests/contest-1/entries/entry-1',
    );
  }

  const picksOf = (status: ContestEntryStatus) => () => Promise.resolve({ status });

  it('heads an entry page with the entry\'s name, its status icon instead of badges, and where the entry stands in one line under the name', async () => {
    drawEntryFrame(picksOf(ContestEntryStatus.DRAFT));

    expect(await screen.findByTestId('picks-header-name')).toHaveTextContent('Birdie Hunters 2');
    expect(screen.getByTestId('contest-entry-status')).toHaveAccessibleName('Entry status: Not submitted');
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
    expect(screen.queryByTestId('picks-header-status-slot')).not.toBeInTheDocument();
    expect(screen.getByTestId('picks-header-meta')).toHaveTextContent(/^Not submitted · submit by Thu 8:15 PM$/);
    expect(screen.getByText('The picks are DRAFT')).toBeInTheDocument();
  });

  it('leads the status peek with the status and the contest\'s phase, not the entry\'s name again, then the contest\'s rules and the entry\'s dates', async () => {
    drawEntryFrame(picksOf(ContestEntryStatus.SUBMITTED));

    fireEvent.click(await screen.findByTestId('contest-entry-status'));

    expect(screen.getByTestId('contest-entry-status-callout')).not.toHaveTextContent('Birdie Hunters 2');

    expect(screen.getByTestId('contest-entry-status-card-title')).toHaveTextContent('Submitted');
    expect(screen.getByTestId('contest-entry-status-card-subtitle')).toHaveTextContent('Open until the first game');
    expect(screen.getByTestId('contest-entry-status-rules')).toHaveTextContent('Confidence');
    expect(screen.getByTestId('contest-entry-status-created')).toHaveTextContent('2026');
    expect(screen.getByTestId('contest-entry-status-last-updated')).toHaveTextContent('2026');
  });

  it('holds the header\'s place over the page\'s own loading line until the picks are there', async () => {
    drawEntryFrame(() => new Promise(() => undefined));

    expect(await screen.findByTestId('picks-loading')).toHaveTextContent('Loading the picks...');
    expect(screen.getByTestId('picks-header')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });

  it('holds the header\'s place over one failed line when the picks do not load, and draws the page once Try again reads them', async () => {
    const answer = vi.fn().mockRejectedValueOnce(new Error('unreachable')).mockResolvedValue({ status: ContestEntryStatus.DRAFT });
    drawEntryFrame(answer);

    const failed = await screen.findByTestId('picks-error');
    expect(failed).toHaveTextContent("We couldn't load these picks.");
    expect(screen.getByTestId('picks-header')).toBeInTheDocument();

    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('picks-header-name')).toHaveTextContent('Birdie Hunters 2');
  });

  it.each([
    ['are not there', 'NOT_FOUND', 'PREDICTION_ENTRY_NOT_FOUND', 'picks-not-found'],
    ['are not this viewer\'s to see', 'NO_ACCESS', 'FORBIDDEN', 'picks-no-access'],
  ] as const)('leads back to the contest, with no Try again, when the picks %s', async (_, kind, code, testId) => {
    drawEntryFrame(() => Promise.reject(refusedByTheApi(kind, code)));

    const end = await screen.findByTestId(testId);
    expect(within(end).getByRole('link', { name: 'Back to Masters Pool' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(within(end).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

describe('ContestPageFrame schedule notice', () => {
  it('says under the header, in one line, that a cancelled event scores nothing', async () => {
    renderFrame({ contestOverrides: {
      sportEvents: [
        { tierSetSeasonSlotId: null, endDate: null, name: 'BUF @ KC', weekName: null, participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', sportEventId: 'e1', startDate: '2026-11-25T01:15:00.000Z', status: 'SCHEDULED' },
        { tierSetSeasonSlotId: null, endDate: null, name: 'SEA @ SF', weekName: null, participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', sportEventId: 'e2', startDate: '2026-11-25T21:00:00.000Z', status: 'CANCELLED' },
      ],
    } });

    expect(await screen.findByTestId('contest-schedule-notice')).toHaveTextContent(/^SEA @ SF cancelled: no points\.$/);
  });

  it('shows no notice while every event is on schedule', async () => {
    renderFrame();

    await screen.findByTestId('frame-header-name');
    expect(screen.queryByTestId('contest-schedule-notice')).not.toBeInTheDocument();
  });
});


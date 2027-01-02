import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { zPlatformTierProfileWriteRequest } from '@poolmaster/contract/sdk/schemas';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformTierProfileDto } from '@/lib/api';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminNewTierProfilePage } from './new-tier-profile-page';
import { RootAdminProfilesPage } from './root-admin-profiles-page';
import { sportLeagueFixture } from './sport-test-fixtures';

// /manage/sports/profiles (#1849): the tier profile grid, each row's read-only view
// dialog with the sport leagues naming it, Create, and Delete the server refuses while one is used.

const mocks = vi.hoisted(() => ({
  listPlatformTierProfiles: vi.fn(),
  createPlatformTierProfile: vi.fn(),
  deletePlatformTierProfile: vi.fn(),
  listPlatformScoringProfiles: vi.fn(),
  listPlatformRatingProfiles: vi.fn(),
  listPlatformPointsProfiles: vi.fn(),
  listPlatformChampionshipProfiles: vi.fn(),
  listSportLeagues: vi.fn(),
}));

bindApiMocks(mocks);

const STAMPS = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const GOLF_ID = '00000000-0000-4000-8000-0000000000a1';
const CAPPED_ID = '00000000-0000-4000-8000-0000000000a2';
const RANGES_ID = '00000000-0000-4000-8000-0000000000a3';
const REDZONE_ID = '00000000-0000-4000-8000-0000000000c1';
const STANDARD_RATING_ID = '00000000-0000-4000-8000-0000000000d1';
const STANDARD_RATING = { id: STANDARD_RATING_ID, code: 'STANDARD', description: 'The latest four games, the lowest dropped.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100, sportLeagueCount: 1 };

const STANDARD_POINTS_ID = '00000000-0000-4000-8000-0000000000e1';
const FIELD_BEATEN_ID = '00000000-0000-4000-8000-0000000000e2';
const CUP_CONTESTS_ID = '00000000-0000-4000-8000-0000000000f1';
const STANDARD_POINTS = { id: STANDARD_POINTS_ID, code: 'STANDARD', kind: 'TABLE' as const, pointsAfterTable: 5, places: [{ place: 1, points: 100 }, { place: 2, points: 80 }, { place: 3, points: 65 }] };
const FIELD_BEATEN = { id: FIELD_BEATEN_ID, code: 'FIELD_BEATEN', kind: 'FIELD_BEATEN' as const, pointsAfterTable: 0, places: [] };

type EqualGroupsProfile = Extract<PlatformTierProfileDto, { type: 'EQUAL_GROUPS' }>;

function platformTierProfile(overrides: Partial<EqualGroupsProfile> = {}): EqualGroupsProfile {
  return { id: GOLF_ID, type: 'EQUAL_GROUPS', code: 'TIERS_6_OF_10', name: '6 tiers of 10', description: 'Six equal tiers of ten, for a golf field.', sources: ['ODDS', 'SEED', 'RANKING'], tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING', lastTierMax: null, sportLeagueCount: 2, ...STAMPS, ...overrides };
}

/** The NFL's seed profile: tier 1 seeds 1 and 2, tier 2 seeds 3 and 4, tier 3 the rest. */
function seedRangesProfile(): PlatformTierProfileDto {
  return {
    id: RANGES_ID,
    type: 'RANGES',
    code: 'SEEDS_2_4_REST',
    name: 'Playoff seeds 1-2, 3-4, rest',
    description: 'Three tiers by playoff seed.',
    sources: ['SEED', 'ODDS', 'RANKING'],
    ranges: [{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }],
    sportLeagueCount: 0,
    ...STAMPS,
  };
}

function seed(platformTierProfiles: PlatformTierProfileDto[] = [platformTierProfile(), platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 })]) {
  mocks.listPlatformTierProfiles.mockResolvedValue({ data: { platformTierProfiles } });
  mocks.listPlatformScoringProfiles.mockResolvedValue({
    data: {
      platformScoringProfiles: [{
        id: REDZONE_ID,
        code: 'REDZONE',
        description: 'Touchdowns, receptions and yards.',
        weights: [{ stat: 'PASSING_TOUCHDOWNS', points: 6, perUnits: 1 }, { stat: 'RECEPTIONS', points: 1, perUnits: 1 }, { stat: 'PASSING_YARDS', points: 1, perUnits: 10 }],
        sportLeagueCount: 1,
      }],
    },
  });
  mocks.listPlatformRatingProfiles.mockResolvedValue({ data: { platformRatingProfiles: [STANDARD_RATING] } });
  mocks.listPlatformPointsProfiles.mockResolvedValue({ data: { platformPointsProfiles: [FIELD_BEATEN, STANDARD_POINTS] } });
  mocks.listPlatformChampionshipProfiles.mockResolvedValue({ data: { platformChampionshipProfiles: [{ id: CUP_CONTESTS_ID, code: 'CUP_CONTESTS', counting: 'CUP_CONTESTS' }] } });
  mocks.listSportLeagues.mockResolvedValue({
    data: {
      sportLeagues: [
        sportLeagueFixture({ id: 'pga', name: 'PGA Tour', platformTierProfileId: GOLF_ID }),
        sportLeagueFixture({ id: 'lpga', name: 'LPGA Tour', platformTierProfileId: GOLF_ID }),
        sportLeagueFixture({ id: 'atp', name: 'ATP', sport: 'TENNIS', platformTierProfileId: CAPPED_ID }),
        sportLeagueFixture({ id: 'nfl', name: 'NFL', sport: 'FOOTBALL', platformScoringProfileId: REDZONE_ID, platformRatingProfileId: STANDARD_RATING_ID }),
      ],
    },
  });
}

function renderPage(address = '/manage/sports/profiles') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DataMemoryRouter initialEntries={[address]}>
        <Routes>
          <Route element={<RootAdminProfilesPage />} path="/manage/sports/profiles" />
          <Route element={<RootAdminNewTierProfilePage />} path="/manage/sports/profiles/new-tier-profile" />
        </Routes>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RootAdminProfilesPage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('is titled Profiles with its (?)', async () => {
    seed();
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Profiles' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About profiles' })).toBeInTheDocument();
  });

  it('lists every tier profile with its sources, layout and use, a capped last tier with its cap, and a ranges profile with its ranges', async () => {
    seed([platformTierProfile(), platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 }), seedRangesProfile()]);
    renderPage();

    const capped = await screen.findByTestId(`root-admin-tier-profiles-row-${CAPPED_ID}`);
    expect(within(capped).getByText('4 × 8, last tier capped at 12')).toBeInTheDocument();
    const golf = screen.getByTestId(`root-admin-tier-profiles-row-${GOLF_ID}`);
    expect(within(golf).getByText('6 × 10, last tier all remaining')).toBeInTheDocument();
    expect(within(golf).getByText('Odds, Seed, Rank')).toBeInTheDocument();
    const ranges = screen.getByTestId(`root-admin-tier-profiles-row-${RANGES_ID}`);
    expect(within(ranges).getByText('Ranges: 1–2 · 3–4 · 5+')).toBeInTheDocument();
    expect(within(ranges).getByText('Seed, Odds, Rank')).toBeInTheDocument();
  });

  it('shows a seeded tier profile by the name and line its code has, and one added on screen by its own name, with its line not written yet', async () => {
    seed([platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 }), seedRangesProfile()]);
    renderPage();

    const seeded = await screen.findByTestId(`root-admin-tier-profiles-row-${RANGES_ID}`);
    expect(within(seeded).getByText('Playoff seeds 1-2, 3-4, rest')).toBeInTheDocument();
    expect(within(seeded).getByText('Playoff seeds: 1-2, 3-4, 5+')).toBeInTheDocument();
    const added = screen.getByTestId(`root-admin-tier-profiles-row-${CAPPED_ID}`);
    expect(within(added).getAllByText('4 tiers of 8, capped')).toHaveLength(2);

    await userEvent.click(seeded);
    expect(await screen.findByText('Tier 1 is the top two seeds, tier 2 the 3 and 4 seeds, and tier 3 every other playoff team.')).toBeInTheDocument();
    expect(screen.getByText('Three tiers by playoff seed.')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-tier-profile-dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByTestId(`root-admin-tier-profiles-row-${CAPPED_ID}`));
    expect(await screen.findByText(/^Not written yet/)).toBeInTheDocument();
  });

  it('lists each scoring profile by its seeded name with what each stat earns in box score order and its use, and opens it to read only, with the sport leagues naming it, and Escape closes it', async () => {
    seed();
    renderPage();

    const redzone = await screen.findByTestId(`root-admin-scoring-profiles-row-${REDZONE_ID}`);
    expect(within(redzone).getByText('Redzone')).toBeInTheDocument();
    expect(within(redzone).getByText('6 per Passing touchdowns · 1 per Receptions · 1 per 10 Passing yards')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-scoring-profiles')).queryByRole('button', { name: /^New|^Create/ })).not.toBeInTheDocument();

    await userEvent.click(redzone);
    const dialog = await screen.findByTestId('root-admin-scoring-profile-dialog');
    expect(within(dialog).getByText('Touchdowns, receptions and yards.')).toBeInTheDocument();
    expect(await within(dialog).findByTestId('root-admin-scoring-profile-dialog-leagues-nfl')).toHaveTextContent('NFL');
    expect(within(dialog).queryByTestId('root-admin-scoring-profile-dialog-leagues-pga')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('shows a scoring profile with no seeded words by its code with its line not written yet, and Escape closes its view', async () => {
    seed();
    mocks.listPlatformScoringProfiles.mockResolvedValue({
      data: { platformScoringProfiles: [{ id: REDZONE_ID, code: 'UNNAMED_COMPOSITE', description: 'A composite with no words yet.', weights: [{ stat: 'RECEPTIONS', points: 1, perUnits: 1 }], sportLeagueCount: 0 }] },
    });
    renderPage();

    const row = await screen.findByTestId(`root-admin-scoring-profiles-row-${REDZONE_ID}`);
    expect(within(row).getAllByText('UNNAMED_COMPOSITE')).toHaveLength(2);

    await userEvent.click(row);
    const dialog = await screen.findByTestId('root-admin-scoring-profile-dialog');
    expect(within(dialog).getByText('Not written yet.')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-scoring-profile-dialog')).not.toBeInTheDocument());
  });

  it('lists each rating profile by its seeded name with its window, fill and use, and opens it to read only, with the sport leagues naming it, and Escape closes it', async () => {
    seed();
    renderPage();

    const standard = await screen.findByTestId(`root-admin-rating-profiles-row-${STANDARD_RATING_ID}`);
    expect(within(standard).getByText('Standard')).toBeInTheDocument();
    expect(within(standard).getByText('Last 4 games, lowest 1 dropped')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-rating-profiles')).queryByRole('button', { name: /^New|^Create/ })).not.toBeInTheDocument();

    await userEvent.click(standard);
    const dialog = await screen.findByTestId('root-admin-rating-profile-dialog');
    expect(within(dialog).getByText('100% of the position baseline')).toBeInTheDocument();
    expect(await within(dialog).findByTestId('root-admin-rating-profile-dialog-leagues-nfl')).toHaveTextContent('NFL');
    expect(within(dialog).queryByTestId('root-admin-rating-profile-dialog-leagues-pga')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-rating-profile-dialog')).not.toBeInTheDocument());
  });

  it('lists each points profile by its seeded name with its kind and places, and opens a table profile to read only, each place with its points, with no Edit, and Escape closes it', async () => {
    seed();
    renderPage();

    const standard = await screen.findByTestId(`root-admin-points-profiles-row-${STANDARD_POINTS_ID}`);
    expect(within(standard).getByText('Points by place')).toBeInTheDocument();
    expect(within(standard).getByText('100 for 1st, 80 for 2nd, 65 for 3rd, down to 7 for 20th, then 5 for every place after.')).toBeInTheDocument();
    const fieldBeaten = screen.getByTestId(`root-admin-points-profiles-row-${FIELD_BEATEN_ID}`);
    expect(within(fieldBeaten).getAllByText('Field beaten')).toHaveLength(2);
    expect(within(screen.getByTestId('root-admin-points-profiles')).queryByRole('button', { name: /^New|^Create/ })).not.toBeInTheDocument();

    await userEvent.click(standard);
    const dialog = await screen.findByTestId('root-admin-points-profile-dialog');
    expect(within(dialog).getByText('100 for 1st, 80 for 2nd, 65 for 3rd, down to 7 for 20th, then 5 for every place after.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-points-profile-dialog-place-2nd')).toHaveTextContent('80');
    expect(within(dialog).getByText('Every place after')).toBeInTheDocument();
    expect(within(dialog).getByText('5')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-points-profile-dialog')).not.toBeInTheDocument());
  });

  it('opens a field beaten points profile with no place list and no points after a table, since its points come from the field', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-points-profiles-row-${FIELD_BEATEN_ID}`));
    const dialog = await screen.findByTestId('root-admin-points-profile-dialog');

    expect(within(dialog).getByText('One point for every entry finished behind, plus one for finishing. Bigger fields are worth more.')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-points-profile-dialog-places')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Every place after')).not.toBeInTheDocument();
  });

  it('lists each championship profile by its seeded name with what it counts, and opens it to read only with no Edit', async () => {
    seed();
    renderPage();

    const cupContests = await screen.findByTestId(`root-admin-championship-profiles-row-${CUP_CONTESTS_ID}`);
    expect(within(cupContests).getAllByText('Cup contests')).toHaveLength(2);
    expect(within(screen.getByTestId('root-admin-championship-profiles')).queryByRole('button', { name: /^New|^Create/ })).not.toBeInTheDocument();

    await userEvent.click(cupContests);
    const dialog = await screen.findByTestId('root-admin-championship-profile-dialog');
    expect(within(dialog).getByText('Only contests that count in a sports league cup count toward the championship.')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Cup contests')).not.toHaveLength(0);
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('says so when the points profiles cannot be read, and still shows the championship profiles', async () => {
    seed();
    mocks.listPlatformPointsProfiles.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Database unavailable.' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-points-profiles-error')).toHaveAttribute('role', 'alert');
    expect(await screen.findByTestId(`root-admin-championship-profiles-row-${CUP_CONTESTS_ID}`)).toBeInTheDocument();
  });

  it('shows a points profile with no seeded words by its code with its line not written yet, in the grid and its view', async () => {
    seed();
    mocks.listPlatformPointsProfiles.mockResolvedValue({ data: { platformPointsProfiles: [{ ...STANDARD_POINTS, code: 'UNNAMED_TABLE' }] } });
    renderPage();

    const row = await screen.findByTestId(`root-admin-points-profiles-row-${STANDARD_POINTS_ID}`);
    expect(within(row).getAllByText('UNNAMED_TABLE')).toHaveLength(2);
    expect(within(row).getByText('Not written yet.')).toBeInTheDocument();

    await userEvent.click(row);
    expect(within(await screen.findByTestId('root-admin-points-profile-dialog')).getByText('Not written yet.')).toBeInTheDocument();
  });

  it('shows a championship profile with no seeded words by its code with its line not written yet', async () => {
    seed();
    mocks.listPlatformChampionshipProfiles.mockResolvedValue({ data: { platformChampionshipProfiles: [{ id: CUP_CONTESTS_ID, code: 'UNNAMED_COUNTING', counting: 'ALL_FINISHES' }] } });
    renderPage();

    const row = await screen.findByTestId(`root-admin-championship-profiles-row-${CUP_CONTESTS_ID}`);
    expect(within(row).getAllByText('UNNAMED_COUNTING')).toHaveLength(2);

    await userEvent.click(row);
    const dialog = await screen.findByTestId('root-admin-championship-profile-dialog');
    expect(within(dialog).getByText('Not written yet.')).toBeInTheDocument();
    expect(within(dialog).getByText('All contests')).toBeInTheDocument();
  });

  it('says so when the championship profiles cannot be read, and still shows the points profiles', async () => {
    seed();
    mocks.listPlatformChampionshipProfiles.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Database unavailable.' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-championship-profiles-error')).toHaveAttribute('role', 'alert');
    expect(await screen.findByTestId(`root-admin-points-profiles-row-${STANDARD_POINTS_ID}`)).toBeInTheDocument();
  });

  it('opens a tier profile in view with the sport leagues naming it and its description, and offers no Edit, since a profile is never changed once made', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-tier-profiles-row-${GOLF_ID}`));
    const leagues = await screen.findByTestId('root-admin-tier-profile-dialog-leagues');
    expect(within(leagues).getByText('LPGA Tour')).toBeInTheDocument();
    expect(within(leagues).getByText('PGA Tour')).toBeInTheDocument();
    expect(within(leagues).queryByText('ATP')).not.toBeInTheDocument();

    expect(screen.getByText('Six equal tiers of ten, for a golf field.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-profile-dialog-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-profile-editor-code')).not.toBeInTheDocument();
  });

  async function fillNewTierProfile() {
    await userEvent.click(await screen.findByTestId('root-admin-tier-profiles-create'));
    await userEvent.type(await screen.findByTestId('root-admin-tier-profile-code'), 'TIERS_5_OF_5_CAPPED');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-name'), '5 of 5, capped');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-description'), 'Five tiers of five, the last capped.');
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-orderBy'), 'SEED');
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-thenBySecond'), 'ODDS');
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-thenByThird'), 'RANKING');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-tierCount'), '5');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-tierSize'), '5');
  }

  it('opens a new tier profile blank, with no way to make a seed-line one', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-profiles-create'));

    expect(await screen.findByTestId('root-admin-tier-profile-tierCount')).toHaveValue('');
    expect(screen.getByTestId('root-admin-tier-profile-tierSize')).toHaveValue('');
    expect(screen.getByTestId('root-admin-tier-profile-orderBy')).toHaveDisplayValue([]);
    expect(screen.queryByText('Tiers by')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-profile-lastTierMax')).not.toBeInTheDocument();
  });

  it('creates a tier profile with its sources in the order chosen and no cap when the last tier takes everyone left', async () => {
    seed();
    mocks.createPlatformTierProfile.mockResolvedValue({ data: { platformTierProfile: platformTierProfile() } });
    renderPage();

    await fillNewTierProfile();
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-thenByFourth'), 'RATING');
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-lastTier'), 'ALL_REMAINING');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-save'));

    await waitFor(() => expect(mocks.createPlatformTierProfile).toHaveBeenCalledWith(expect.objectContaining({
      body: { type: 'EQUAL_GROUPS', code: 'TIERS_5_OF_5_CAPPED', name: '5 of 5, capped', description: 'Five tiers of five, the last capped.', sources: ['SEED', 'ODDS', 'RANKING', 'RATING'], tierCount: 5, tierSize: 5, lastTier: 'ALL_REMAINING', lastTierMax: null },
    })));
    expect(await screen.findByTestId('root-admin-tier-profiles')).toBeInTheDocument();
    await waitFor(() => expect(mocks.listPlatformTierProfiles).toHaveBeenCalledTimes(2));
  });

  it('asks for the most in the last tier once Capped is chosen, keeps the form on the server\'s refusal of a cap left blank, and creates it with that cap', async () => {
    seed();
    mocks.createPlatformTierProfile
      .mockResolvedValueOnce({
        error: { error: { code: 'PLATFORM_TIER_PROFILE_INVALID', kind: 'VALIDATION', message: 'A capped last tier needs the most it takes.' } },
        response: { status: 422 },
      })
      .mockResolvedValue({ data: { platformTierProfile: platformTierProfile() } });
    renderPage();

    await fillNewTierProfile();
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-lastTier'), 'CAPPED');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-save'));
    expect(await screen.findByText('List each source once. A capped last tier needs the most it takes, and one that takes everyone left has no cap.')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('root-admin-tier-profile-lastTierMax'), '9');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-save'));

    const body = { type: 'EQUAL_GROUPS', code: 'TIERS_5_OF_5_CAPPED', name: '5 of 5, capped', description: 'Five tiers of five, the last capped.', sources: ['SEED', 'ODDS', 'RANKING'], tierCount: 5, tierSize: 5, lastTier: 'CAPPED', lastTierMax: 9 };
    await waitFor(() => expect(mocks.createPlatformTierProfile).toHaveBeenLastCalledWith(expect.objectContaining({
      body,
    })));
    expect(zPlatformTierProfileWriteRequest.options[0].strict().parse(body)).toEqual(body);
  });

  it('shows an equal groups profile\'s order sources, tier count, size and last tier in its view', async () => {
    seed();
    renderPage(`/manage/sports/profiles?platformTierProfiles-row=${CAPPED_ID}`);

    const view = await screen.findByTestId('root-admin-tier-profile-dialog');
    expect(within(view).getByText('Odds, Seed, Rank')).toBeInTheDocument();
    expect(within(view).getByText('4')).toBeInTheDocument();
    expect(within(view).getByText('8')).toBeInTheDocument();
    expect(within(view).getByText('Capped at 12')).toBeInTheDocument();
  });

  it('shows a ranges profile\'s order sources and ranges in its view', async () => {
    seed([seedRangesProfile()]);
    renderPage(`/manage/sports/profiles?platformTierProfiles-row=${RANGES_ID}`);

    const view = await screen.findByTestId('root-admin-tier-profile-dialog');
    expect(within(view).getByText('Seed, Odds, Rank')).toBeInTheDocument();
    expect(within(view).getByText('1–2 · 3–4 · 5+')).toBeInTheDocument();
  });

  it('opens a profile named in the link', async () => {
    seed();
    renderPage(`/manage/sports/profiles?platformTierProfiles-row=${GOLF_ID}`);

    expect(await screen.findByText('Six equal tiers of ten, for a golf field.')).toBeInTheDocument();
  });

  it('asks before deleting a tier profile, and shows the server\'s refusal of one a sport league names in the question', async () => {
    seed();
    mocks.deletePlatformTierProfile.mockResolvedValue({
      error: { error: { code: 'PLATFORM_TIER_PROFILE_IN_USE', kind: 'CONFLICT', message: 'Tier profile is named by 2 sport leagues, so it cannot be deleted.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-tier-profiles-actions-${GOLF_ID}`));
    await userEvent.click(await screen.findByTestId(`root-admin-tier-profiles-delete-${GOLF_ID}`));
    expect(mocks.deletePlatformTierProfile).not.toHaveBeenCalled();
    const question = await screen.findByRole('dialog', { name: 'Delete 6 tiers of 10?' });
    await userEvent.click(within(question).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('This tier profile is in use, so it cannot be deleted.')).toBeInTheDocument();
    expect(mocks.listPlatformTierProfiles).toHaveBeenCalledTimes(1);
    expect(mocks.deletePlatformTierProfile).toHaveBeenCalledWith(expect.objectContaining({ path: { profileId: GOLF_ID } }));
    expect(screen.getByRole('dialog', { name: 'Delete 6 tiers of 10?' })).toBeInTheDocument();
  });

  it('reads the tier profiles again once one is deleted', async () => {
    seed();
    mocks.deletePlatformTierProfile.mockResolvedValue({ data: undefined, response: { status: 204 } });
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-tier-profiles-actions-${CAPPED_ID}`));
    await userEvent.click(await screen.findByTestId(`root-admin-tier-profiles-delete-${CAPPED_ID}`));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Delete 4 tiers of 8, capped?' })).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocks.listPlatformTierProfiles).toHaveBeenCalledTimes(2));
  });
});

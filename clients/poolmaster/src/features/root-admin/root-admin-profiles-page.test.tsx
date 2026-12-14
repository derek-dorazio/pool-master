import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformTierProfileDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminProfilesPage } from './root-admin-profiles-page';
import { platformPricingProfilesFixture, sportLeagueFixture, STANDARD_PLATFORM_PRICING_PROFILE_ID } from './sport-test-fixtures';

// /manage/sports/profiles (#1849): the tier and pricing profile grids, each row's read-only view
// dialog with the sport leagues naming it, New, and Delete the server refuses while one is used.

const mocks = vi.hoisted(() => ({
  listPlatformTierProfiles: vi.fn(),
  createPlatformTierProfile: vi.fn(),
  deletePlatformTierProfile: vi.fn(),
  listPlatformPricingProfiles: vi.fn(),
  createPlatformPricingProfile: vi.fn(),
  deletePlatformPricingProfile: vi.fn(),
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

/** The NFL's seed profile: tier 1 the 1 seeds, tier 2 seeds 2 to 4, tier 3 the rest. */
function seedRangesProfile(): PlatformTierProfileDto {
  return {
    id: RANGES_ID,
    type: 'RANGES',
    code: 'PLAYOFF_SEEDS_1_4_REST',
    name: 'Playoff seeds 1, 2-4, rest',
    description: 'Three tiers by playoff seed.',
    sources: ['SEED', 'ODDS', 'RANKING'],
    ranges: [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }],
    sportLeagueCount: 0,
    ...STAMPS,
  };
}

function seed(platformTierProfiles: PlatformTierProfileDto[] = [platformTierProfile(), platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 })]) {
  mocks.listPlatformTierProfiles.mockResolvedValue({ data: { platformTierProfiles } });
  mocks.listPlatformPricingProfiles.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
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
        sportLeagueFixture({ id: 'atp', name: 'ATP', sport: 'TENNIS', platformTierProfileId: CAPPED_ID, platformPricingProfileId: '00000000-0000-4000-8000-0000000000b1' }),
        sportLeagueFixture({ id: 'nfl', name: 'NFL', sport: 'FOOTBALL', platformScoringProfileId: REDZONE_ID, platformRatingProfileId: STANDARD_RATING_ID }),
      ],
    },
  });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports/profiles']}>
        <RootAdminProfilesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RootAdminProfilesPage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('sits under the Sports page\'s tabs as its Profiles tab, marked, beside Sport leagues, titled Profiles with its (?)', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-sports-tab-profiles')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 1, name: 'Profiles' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About profiles' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-tab-leagues')).toHaveAttribute('href', '/manage/sports');
  });

  it('lists every tier profile with its sources, layout and use, a capped last tier with its cap, a ranges profile with its ranges, and every pricing profile in dollars', async () => {
    seed([platformTierProfile(), platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 }), seedRangesProfile()]);
    renderPage();

    const capped = await screen.findByTestId(`root-admin-tier-profile-${CAPPED_ID}`);
    expect(within(capped).getByText('4 × 8, last tier capped at 12')).toBeInTheDocument();
    const golf = screen.getByTestId(`root-admin-tier-profile-${GOLF_ID}`);
    expect(within(golf).getByText('6 × 10, last tier all remaining')).toBeInTheDocument();
    expect(within(golf).getByText('Odds, Seed, Rank')).toBeInTheDocument();
    const ranges = screen.getByTestId(`root-admin-tier-profile-${RANGES_ID}`);
    expect(within(ranges).getByText('Ranges: 1 · 2–4 · 5+')).toBeInTheDocument();
    expect(within(ranges).getByText('Seed, Odds, Rank')).toBeInTheDocument();
    const standard = await screen.findByTestId(`root-admin-pricing-profile-${STANDARD_PLATFORM_PRICING_PROFILE_ID}`);
    expect(within(standard).getByText('$50,000')).toBeInTheDocument();
    expect(within(standard).getByText('$100')).toBeInTheDocument();
  });

  it('shows a seeded tier profile by the name and line its code has, and one added on screen by its own name, with its line not written yet', async () => {
    seed([platformTierProfile({ id: CAPPED_ID, code: 'TIERS_4_OF_8_CAPPED', name: '4 tiers of 8, capped', tierCount: 4, tierSize: 8, lastTier: 'CAPPED', lastTierMax: 12, sportLeagueCount: 0 }), seedRangesProfile()]);
    renderPage();

    const seeded = await screen.findByTestId(`root-admin-tier-profile-${RANGES_ID}`);
    expect(within(seeded).getByText('Playoff seeds 1, 2-4, rest')).toBeInTheDocument();
    expect(within(seeded).getByText('Playoff seeds: 1, 2-4, 5+')).toBeInTheDocument();
    const added = screen.getByTestId(`root-admin-tier-profile-${CAPPED_ID}`);
    expect(within(added).getAllByText('4 tiers of 8, capped')).toHaveLength(2);

    await userEvent.click(seeded);
    expect(await screen.findByText('Tier 1 is the 1 seeds, tier 2 the 2 to 4 seeds, and tier 3 every other playoff team.')).toBeInTheDocument();
    expect(screen.getByText('Three tiers by playoff seed.')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-tier-profile-dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByTestId(`root-admin-tier-profile-${CAPPED_ID}`));
    expect(await screen.findByText(/^Not written yet/)).toBeInTheDocument();
  });

  it('lists each scoring profile by its seeded name with what each stat earns in box score order and its use, and opens it to read only, with the sport leagues naming it, and Escape closes it', async () => {
    seed();
    renderPage();

    const redzone = await screen.findByTestId(`root-admin-scoring-profile-${REDZONE_ID}`);
    expect(within(redzone).getByText('Redzone')).toBeInTheDocument();
    expect(within(redzone).getByText('6 per Passing touchdowns · 1 per Receptions · 1 per 10 Passing yards')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-scoring-profiles')).queryByRole('button', { name: 'New' })).not.toBeInTheDocument();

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

    const row = await screen.findByTestId(`root-admin-scoring-profile-${REDZONE_ID}`);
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

    const standard = await screen.findByTestId(`root-admin-rating-profile-${STANDARD_RATING_ID}`);
    expect(within(standard).getByText('Standard')).toBeInTheDocument();
    expect(within(standard).getByText('Last 4 games, lowest 1 dropped')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-rating-profiles')).queryByRole('button', { name: 'New' })).not.toBeInTheDocument();

    await userEvent.click(standard);
    const dialog = await screen.findByTestId('root-admin-rating-profile-dialog');
    expect(within(dialog).getByTestId('root-admin-rating-profile-dialog-fill')).toHaveTextContent('100% of the position baseline');
    expect(await within(dialog).findByTestId('root-admin-rating-profile-dialog-leagues-nfl')).toHaveTextContent('NFL');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-rating-profile-dialog')).not.toBeInTheDocument());
  });

  it('lists each points profile by its seeded name with its kind and places, and opens a table profile to read only, each place with its points, with no Edit, and Escape closes it', async () => {
    seed();
    renderPage();

    const standard = await screen.findByTestId(`root-admin-points-profile-${STANDARD_POINTS_ID}`);
    expect(within(standard).getByText('Points by place')).toBeInTheDocument();
    expect(within(standard).getByText('100 for 1st, 80 for 2nd, 65 for 3rd, down to 7 for 20th, then 5 for every place after.')).toBeInTheDocument();
    const fieldBeaten = screen.getByTestId(`root-admin-points-profile-${FIELD_BEATEN_ID}`);
    expect(within(fieldBeaten).getAllByText('Field beaten')).toHaveLength(2);
    expect(within(screen.getByTestId('root-admin-points-profiles')).queryByRole('button', { name: 'New' })).not.toBeInTheDocument();

    await userEvent.click(standard);
    const dialog = await screen.findByTestId('root-admin-points-profile-dialog');
    expect(within(dialog).getByText('100 for 1st, 80 for 2nd, 65 for 3rd, down to 7 for 20th, then 5 for every place after.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-points-profile-dialog-place-2nd')).toHaveTextContent('2nd80');
    expect(within(dialog).getByTestId('root-admin-points-profile-dialog-after')).toHaveTextContent('5');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-points-profile-dialog')).not.toBeInTheDocument());
  });

  it('opens a field beaten points profile with no place list and no points after a table, since its points come from the field', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-points-profile-${FIELD_BEATEN_ID}`));
    const dialog = await screen.findByTestId('root-admin-points-profile-dialog');

    expect(within(dialog).getByText('One point for every entry finished behind, plus one for finishing. Bigger fields are worth more.')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-points-profile-dialog-places')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-points-profile-dialog-after')).not.toBeInTheDocument();
  });

  it('lists each championship profile by its seeded name with what it counts, and opens it to read only with no Edit', async () => {
    seed();
    renderPage();

    const cupContests = await screen.findByTestId(`root-admin-championship-profile-${CUP_CONTESTS_ID}`);
    expect(within(cupContests).getAllByText('Cup contests')).toHaveLength(2);
    expect(within(screen.getByTestId('root-admin-championship-profiles')).queryByRole('button', { name: 'New' })).not.toBeInTheDocument();

    await userEvent.click(cupContests);
    const dialog = await screen.findByTestId('root-admin-championship-profile-dialog');
    expect(within(dialog).getByText('Only contests that count in a sports league cup count toward the championship.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-championship-profile-dialog-counting')).toHaveTextContent('Cup contests');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('says so when the points profiles cannot be read, and still shows the championship profiles', async () => {
    seed();
    mocks.listPlatformPointsProfiles.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Database unavailable.' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-points-profiles-state-error')).toHaveAttribute('role', 'alert');
    expect(await screen.findByTestId(`root-admin-championship-profile-${CUP_CONTESTS_ID}`)).toBeInTheDocument();
  });

  it('shows a points profile with no seeded words by its code with its line not written yet, in the grid and its view', async () => {
    seed();
    mocks.listPlatformPointsProfiles.mockResolvedValue({ data: { platformPointsProfiles: [{ ...STANDARD_POINTS, code: 'UNNAMED_TABLE' }] } });
    renderPage();

    const row = await screen.findByTestId(`root-admin-points-profile-${STANDARD_POINTS_ID}`);
    expect(within(row).getAllByText('UNNAMED_TABLE')).toHaveLength(2);
    expect(within(row).getByText('Not written yet.')).toBeInTheDocument();

    await userEvent.click(row);
    expect(within(await screen.findByTestId('root-admin-points-profile-dialog')).getByText('Not written yet.')).toBeInTheDocument();
  });

  it('shows a championship profile with no seeded words by its code with its line not written yet', async () => {
    seed();
    mocks.listPlatformChampionshipProfiles.mockResolvedValue({ data: { platformChampionshipProfiles: [{ id: CUP_CONTESTS_ID, code: 'UNNAMED_COUNTING', counting: 'ALL_FINISHES' }] } });
    renderPage();

    const row = await screen.findByTestId(`root-admin-championship-profile-${CUP_CONTESTS_ID}`);
    expect(within(row).getAllByText('UNNAMED_COUNTING')).toHaveLength(2);

    await userEvent.click(row);
    const dialog = await screen.findByTestId('root-admin-championship-profile-dialog');
    expect(within(dialog).getByText('Not written yet.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-championship-profile-dialog-counting')).toHaveTextContent('All contests');
  });

  it('says so when the championship profiles cannot be read, and still shows the points profiles', async () => {
    seed();
    mocks.listPlatformChampionshipProfiles.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Database unavailable.' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-championship-profiles-state-error')).toHaveAttribute('role', 'alert');
    expect(await screen.findByTestId(`root-admin-points-profile-${STANDARD_POINTS_ID}`)).toBeInTheDocument();
  });

  it('refuses a new pricing profile with no description before it asks the server', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-pricing-profiles-new'));
    await userEvent.type(await screen.findByTestId('root-admin-pricing-profile-editor-code'), 'BIG');
    await userEvent.type(screen.getByTestId('root-admin-pricing-profile-editor-name'), 'Big');
    await userEvent.click(screen.getByTestId('root-admin-pricing-profile-editor-save'));

    expect(await screen.findByText('Say what the profile is for.')).toBeInTheDocument();
    expect(mocks.createPlatformPricingProfile).not.toHaveBeenCalled();
  });

  it('opens a tier profile in view with the sport leagues naming it and its description, and offers no Edit, since a profile is never changed once made', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-tier-profile-${GOLF_ID}`));
    const leagues = await screen.findByTestId('root-admin-tier-profile-dialog-leagues');
    expect(within(leagues).getByText('LPGA Tour')).toBeInTheDocument();
    expect(within(leagues).getByText('PGA Tour')).toBeInTheDocument();
    expect(within(leagues).queryByText('ATP')).not.toBeInTheDocument();

    expect(screen.getByText('Six equal tiers of ten, for a golf field.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-profile-dialog-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-profile-editor-code')).not.toBeInTheDocument();
  });

  it('asks a new tier profile for the most in its last tier once Capped is chosen, shows the server\'s refusal of a cap left blank under the cap field alone, and creates it with that cap', async () => {
    seed();
    mocks.createPlatformTierProfile
      .mockResolvedValueOnce({
        error: { error: { code: 'PLATFORM_TIER_PROFILE_INVALID', message: 'A capped last tier needs the most it takes.' } },
        response: { status: 422 },
      })
      .mockResolvedValue({ data: { platformTierProfile: platformTierProfile({ id: 'new', code: 'TIERS_5_OF_5_CAPPED', name: '5 of 5, capped', tierCount: 5, tierSize: 5, lastTier: 'CAPPED', lastTierMax: 9, sportLeagueCount: 0 }) } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-profiles-new'));
    await userEvent.type(await screen.findByTestId('root-admin-tier-profile-editor-code'), 'TIERS_5_OF_5_CAPPED');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-name'), '5 of 5, capped');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-description'), 'Five tiers of five, the last capped.');
    for (const [field, value] of [['tier-count', '5'], ['tier-size', '5']] as const) {
      const input = screen.getByTestId(`root-admin-tier-profile-editor-${field}`);
      await userEvent.clear(input);
      await userEvent.type(input, value);
    }
    expect(screen.queryByTestId('root-admin-tier-profile-editor-last-tier-max')).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-editor-last-tier'), 'CAPPED');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-save'));
    expect(await screen.findByText('Enter the most the last tier takes.')).toBeInTheDocument();
    expect(screen.queryByText('A capped last tier needs the most it takes, and one that takes everyone left has no cap.')).not.toBeInTheDocument();
    expect(mocks.createPlatformTierProfile).toHaveBeenCalledTimes(1);

    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-last-tier-max'), '9');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-save'));

    await waitFor(() => expect(mocks.createPlatformTierProfile).toHaveBeenCalledWith(expect.objectContaining({
      body: { type: 'EQUAL_GROUPS', code: 'TIERS_5_OF_5_CAPPED', name: '5 of 5, capped', description: 'Five tiers of five, the last capped.', sources: ['ODDS', 'SEED', 'RANKING', 'RATING'], tierCount: 5, tierSize: 5, lastTier: 'CAPPED', lastTierMax: 9 },
    })));
    expect(await screen.findByTestId('root-admin-tier-profile-dialog-leagues-none')).toBeInTheDocument();
  });

  it('creates a ranges tier profile ordered by seed first, each range numbered by its place, and sends no equal-groups values', async () => {
    seed();
    mocks.createPlatformTierProfile.mockResolvedValue({ data: { platformTierProfile: seedRangesProfile() } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-tier-profiles-new'));
    await userEvent.type(await screen.findByTestId('root-admin-tier-profile-editor-code'), 'PLAYOFF_SEEDS_1_4_REST');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-name'), 'Playoff seeds 1, 2-4, rest');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-description'), 'Three tiers by playoff seed.');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-sources-SEED-up'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-tier-profile-editor-type'), 'RANGES');
    expect(screen.queryByTestId('root-admin-tier-profile-editor-tier-count')).not.toBeInTheDocument();
    const to0 = screen.getByTestId('root-admin-tier-profile-editor-range-to-0');
    await userEvent.type(to0, '1');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-range-add'));
    const from1 = screen.getByTestId('root-admin-tier-profile-editor-range-from-1');
    await userEvent.clear(from1);
    await userEvent.type(from1, '2');
    await userEvent.type(screen.getByTestId('root-admin-tier-profile-editor-range-to-1'), '4');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-range-add'));
    const from2 = screen.getByTestId('root-admin-tier-profile-editor-range-from-2');
    await userEvent.clear(from2);
    await userEvent.type(from2, '5');
    await userEvent.click(screen.getByTestId('root-admin-tier-profile-editor-save'));

    await waitFor(() => expect(mocks.createPlatformTierProfile).toHaveBeenCalledWith(expect.objectContaining({
      body: {
        type: 'RANGES',
        code: 'PLAYOFF_SEEDS_1_4_REST',
        name: 'Playoff seeds 1, 2-4, rest',
        description: 'Three tiers by playoff seed.',
        sources: ['SEED', 'ODDS', 'RANKING', 'RATING'],
        ranges: [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }],
      },
    })));
  });

  it('shows the server\'s refusal to delete a tier profile a sport league names, keeping the dialog open', async () => {
    seed();
    mocks.deletePlatformTierProfile.mockResolvedValue({
      error: { error: { code: 'PLATFORM_TIER_PROFILE_IN_USE', message: 'Tier profile is named by 2 sport leagues, so it cannot be deleted.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-tier-profile-${GOLF_ID}-actions`));
    await userEvent.click(await screen.findByTestId(`root-admin-tier-profile-${GOLF_ID}-delete`));
    await userEvent.click(await screen.findByTestId('root-admin-tier-profile-delete-confirm'));

    expect(await screen.findByText('This tier profile is in use, so it cannot be deleted.')).toBeInTheDocument();
    expect(mocks.deletePlatformTierProfile).toHaveBeenCalledWith(expect.objectContaining({ path: { profileId: GOLF_ID } }));
    expect(screen.getByTestId('root-admin-tier-profile-delete')).toBeInTheDocument();
  });

  it('deletes a pricing profile no sport league names and reads the list again', async () => {
    seed();
    mocks.deletePlatformPricingProfile.mockResolvedValue({ data: undefined, response: { status: 204 } });
    renderPage();
    const small = '00000000-0000-4000-8000-0000000000b1';

    await userEvent.click(await screen.findByTestId(`root-admin-pricing-profile-${small}-actions`));
    await userEvent.click(await screen.findByTestId(`root-admin-pricing-profile-${small}-delete`));
    await userEvent.click(await screen.findByTestId('root-admin-pricing-profile-delete-confirm'));

    await waitFor(() => expect(screen.queryByTestId('root-admin-pricing-profile-delete')).not.toBeInTheDocument());
    expect(mocks.deletePlatformPricingProfile).toHaveBeenCalledWith(expect.objectContaining({ path: { profileId: small } }));
    expect(mocks.listPlatformPricingProfiles).toHaveBeenCalledTimes(2);
  });

  it('shows the server\'s refusal to delete a pricing profile a sport league names, keeping the dialog open', async () => {
    seed();
    mocks.deletePlatformPricingProfile.mockResolvedValue({
      error: { error: { code: 'PLATFORM_PRICING_PROFILE_IN_USE', message: 'Pricing profile is named by 3 sport leagues, so it cannot be deleted.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-pricing-profile-${STANDARD_PLATFORM_PRICING_PROFILE_ID}-actions`));
    await userEvent.click(await screen.findByTestId(`root-admin-pricing-profile-${STANDARD_PLATFORM_PRICING_PROFILE_ID}-delete`));
    await userEvent.click(await screen.findByTestId('root-admin-pricing-profile-delete-confirm'));

    expect(await screen.findByText('This pricing profile is in use, so it cannot be deleted.')).toBeInTheDocument();
    expect(mocks.deletePlatformPricingProfile).toHaveBeenCalledWith(expect.objectContaining({ path: { profileId: STANDARD_PLATFORM_PRICING_PROFILE_ID } }));
    expect(screen.getByTestId('root-admin-pricing-profile-delete')).toBeInTheDocument();
    expect(mocks.listPlatformPricingProfiles).toHaveBeenCalledTimes(1);
  });

  it('creates a pricing profile, showing the server\'s refusal of a floor share above the top share in the form and saving once it is corrected', async () => {
    seed();
    const saved = { ...platformPricingProfilesFixture()[1], id: 'new', code: 'BIG', name: 'Big', salaryCap: 100000, sportLeagueCount: 0 };
    // The server decides whether the values agree with each other; the form only sends them.
    mocks.createPlatformPricingProfile
      .mockResolvedValueOnce({
        error: { error: { code: 'PLATFORM_PRICING_PROFILE_INVALID', message: 'The worst seed\'s share can\'t be above the best seed\'s.' } },
        response: { status: 422 },
      })
      .mockResolvedValue({ data: { platformPricingProfile: saved } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-pricing-profiles-new'));
    await userEvent.type(await screen.findByTestId('root-admin-pricing-profile-editor-code'), 'BIG');
    await userEvent.type(screen.getByTestId('root-admin-pricing-profile-editor-name'), 'Big');
    await userEvent.type(screen.getByTestId('root-admin-pricing-profile-editor-description'), 'Budget prices under a large cap.');
    const cap = screen.getByTestId('root-admin-pricing-profile-editor-salaryCap');
    await userEvent.clear(cap);
    await userEvent.type(cap, '100000');
    const floor = screen.getByTestId('root-admin-pricing-profile-editor-floorSharePercent');
    await userEvent.clear(floor);
    await userEvent.type(floor, '30');
    await userEvent.click(screen.getByTestId('root-admin-pricing-profile-editor-save'));
    expect(await screen.findByText('The floor share can\'t be above the top share, and the rounding unit can\'t be larger than the cheapest price.')).toBeInTheDocument();

    await userEvent.clear(floor);
    await userEvent.type(floor, '12');
    await userEvent.click(screen.getByTestId('root-admin-pricing-profile-editor-save'));

    await waitFor(() => expect(mocks.createPlatformPricingProfile).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { code: 'BIG', name: 'Big', description: 'Budget prices under a large cap.', sources: ['ODDS', 'SEED', 'RANKING', 'RATING'], salaryCap: 100000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 },
    })));
    expect(mocks.createPlatformPricingProfile).toHaveBeenCalledTimes(2);
    expect(await screen.findByTestId('root-admin-pricing-profile-dialog')).toHaveTextContent('Big');
    expect(screen.queryByTestId('root-admin-pricing-profile-editor-name')).not.toBeInTheDocument();
  });

  it('opens a pricing profile in view with no Edit, since a profile is never changed once made', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId(`root-admin-pricing-profile-${STANDARD_PLATFORM_PRICING_PROFILE_ID}`));

    expect(await screen.findByTestId('root-admin-pricing-profile-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-pricing-profile-dialog-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-pricing-profile-editor-name')).not.toBeInTheDocument();
  });
});

/**
 * The platform points and championship profiles (#2035) as the migration seeds them, with the
 * same ids, and in-memory profile repositories a service test reads them from.
 */
import type { ChampionshipProfileRepository, LeagueChampionshipYearRecord, PointsProfileRepository } from '@poolmaster/shared/db';
import {
  ChampionshipCounting,
  isPlatformPointsProfile,
  PointsProfileKind,
  type ChampionshipProfile,
  type PlatformPointsProfile,
  type PointsProfile,
  type PointsProfilePlace,
} from '@poolmaster/shared/domain';
import type { ChampionshipScoring } from '../../packages/core-api/src/modules/championship/service';

/** Places 1st, 2nd, ... earning these points, 1st first. */
export function placesOf(points: readonly number[]): PointsProfilePlace[] {
  return points.map((value, index) => ({ place: index + 1, points: value }));
}

export const STANDARD_PROFILE: PointsProfile = {
  id: 'a0000000-0000-4000-8000-000000000001',
  code: 'STANDARD',
  kind: PointsProfileKind.TABLE,
  pointsAfterTable: 5,
  ownerLeagueId: null,
  places: placesOf([100, 80, 65, 55, 48, 42, 37, 33, 30, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7]),
};

export const TOP_TEN_PROFILE: PointsProfile = {
  id: 'a0000000-0000-4000-8000-000000000002',
  code: 'TOP_TEN',
  kind: PointsProfileKind.TABLE,
  pointsAfterTable: 0,
  ownerLeagueId: null,
  places: placesOf([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]),
};

export const FIELD_BEATEN_PROFILE: PointsProfile = {
  id: 'a0000000-0000-4000-8000-000000000003',
  code: 'FIELD_BEATEN',
  kind: PointsProfileKind.FIELD_BEATEN,
  pointsAfterTable: 0,
  ownerLeagueId: null,
  places: [],
};

export const PLATFORM_POINTS_PROFILES: readonly PointsProfile[] = [FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE];

export const ALL_CONTESTS_PROFILE: ChampionshipProfile = {
  id: 'b0000000-0000-4000-8000-000000000001',
  code: 'ALL_CONTESTS',
  counting: ChampionshipCounting.ALL_FINISHES,
};

export const CUP_CONTESTS_PROFILE: ChampionshipProfile = {
  id: 'b0000000-0000-4000-8000-000000000002',
  code: 'CUP_CONTESTS',
  counting: ChampionshipCounting.CUP_CONTESTS,
};

/** A league's own custom points. */
export function customProfile(id: string, ownerLeagueId: string, points: readonly number[]): PointsProfile {
  return { id, code: null, kind: PointsProfileKind.TABLE, pointsAfterTable: 0, ownerLeagueId, places: placesOf(points) };
}

/**
 * Points profiles in memory: the platform ones, plus any a test adds. `leagueProfileIds` names the
 * profile each league is on, which `findForLeague`, `isPickableByLeague` and `deleteUnlessUsed` read as the leagues table.
 */
export class InMemoryPointsProfiles implements PointsProfileRepository {
  readonly profiles: PointsProfile[] = [...PLATFORM_POINTS_PROFILES];
  readonly leagueProfileIds = new Map<string, string>();

  /** `leaguesTable`, when given, is read as the profile each league names instead of `leagueProfileIds`. */
  constructor(private readonly leaguesTable?: () => Iterable<{ id: string; platformPointsProfileId: string }>) {}

  private named(): ReadonlyMap<string, string> {
    return this.leaguesTable === undefined
      ? this.leagueProfileIds
      : new Map([...this.leaguesTable()].map((league) => [league.id, league.platformPointsProfileId]));
  }
  /** Profile ids a crowned cup or closed year froze. */
  readonly frozenIds = new Set<string>();
  private sequence = 0;

  async findForLeague(leagueId: string): Promise<PointsProfile[]> {
    const current = this.named().get(leagueId);
    return this.profiles.filter((profile) => profile.ownerLeagueId === null || (profile.ownerLeagueId === leagueId && profile.id === current));
  }

  async isPickableByLeague(leagueId: string, platformPointsProfileId: string): Promise<boolean> {
    return (await this.findForLeague(leagueId)).some((profile) => profile.id === platformPointsProfileId);
  }

  async findPlatform(): Promise<PlatformPointsProfile[]> {
    return this.profiles.filter(isPlatformPointsProfile).sort((left, right) => (left.code < right.code ? -1 : 1));
  }

  async findByIds(ids: readonly string[]): Promise<PointsProfile[]> {
    return this.profiles.filter((profile) => ids.includes(profile.id));
  }

  async findOrCreateForLeague(leagueId: string, places: readonly PointsProfilePlace[]): Promise<PointsProfile> {
    const same = this.profiles.find((profile) => profile.ownerLeagueId === leagueId
      && profile.places.length === places.length
      && profile.places.every((row) => places.some((other) => other.place === row.place && other.points === row.points)));
    if (same !== undefined) return same;
    this.sequence += 1;
    const created = customProfile(`custom-${String(this.sequence)}`, leagueId, [...places].sort((left, right) => left.place - right.place).map((row) => row.points));
    this.profiles.push(created);
    return created;
  }

  async deleteUnlessUsed(id: string): Promise<number | null> {
    const profile = this.profiles.find((candidate) => candidate.id === id && candidate.ownerLeagueId !== null);
    if (profile === undefined) return null;
    const users = [...this.named().values()].filter((named) => named === id).length + (this.frozenIds.has(id) ? 1 : 0);
    if (users > 0) return users;
    this.profiles.splice(this.profiles.indexOf(profile), 1);
    return 0;
  }
}

export class InMemoryChampionshipProfiles implements ChampionshipProfileRepository {
  readonly profiles: ChampionshipProfile[] = [ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE];

  async findAll(): Promise<ChampionshipProfile[]> {
    return [...this.profiles];
  }

  async findByIds(ids: readonly string[]): Promise<ChampionshipProfile[]> {
    return this.profiles.filter((profile) => ids.includes(profile.id));
  }
}

/** A league scoring every year on these profiles, none closed, no contest in a cup: a `scoringOf` answer. */
export function scoringOn(points: PointsProfile = STANDARD_PROFILE, championship: ChampionshipProfile = ALL_CONTESTS_PROFILE, cupContestIds: ReadonlySet<string> = new Set()): ChampionshipScoring {
  return { profilesOf: () => ({ points, championship }), closedYearOf: () => null, cupContestIds };
}

/** The profile ids a closed year a test writes froze: the league defaults, Standard and All contests. */
export const CLOSED_ON_DEFAULTS = { platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id } as const;

/** A closed year's row as a test writes it directly: the default profiles and a championship name, which the close copies from the league. */
export const CLOSED_YEAR_ROW = { ...CLOSED_ON_DEFAULTS, cupName: 'Closed Year Cup' } as const;

/** A year's close record with nothing in it, scored on the given profile ids (the league defaults unless told): a close that only closes. */
export function emptyYearRecord(profiles: { platformPointsProfileId: string; platformChampionshipProfileId: string } = CLOSED_ON_DEFAULTS): LeagueChampionshipYearRecord {
  return { ...profiles, standings: [], contests: [] };
}

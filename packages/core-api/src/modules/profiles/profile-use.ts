/**
 * A platform profile with how many sport leagues name it, as the root admin's profile lists show
 * it. The profile is the profiles' owner's and the count the sport catalog's (#3975), so the two
 * are joined here, by profile id, for every kind that is listed.
 */

/** A profile, with how many sport leagues name it. */
export interface ProfileUse<TProfile> {
  profile: TProfile;
  sportLeagueCount: number;
}

/** The profiles in the order given, each with its count of `countNaming`'s one read; a profile no league names has 0. */
export async function withSportLeagueCounts<TProfile extends { id: string }>(
  profiles: readonly TProfile[],
  countNaming: (profileIds: readonly string[]) => Promise<ReadonlyMap<string, number>>,
): Promise<ProfileUse<TProfile>[]> {
  const counts = await countNaming(profiles.map((profile) => profile.id));
  return profiles.map((profile) => ({ profile, sportLeagueCount: counts.get(profile.id) ?? 0 }));
}

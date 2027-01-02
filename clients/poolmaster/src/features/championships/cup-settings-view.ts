import { profileWords, displayString } from '@poolmaster/contract/display-strings';
import { assertNever, PointsSource } from '@poolmaster/contract';
import type { ChampionshipProfileDto, LeaguePointsDto, PointsProfileOptionDto } from '@/lib/api';
import { formatNumberList, formatOrdinal } from '@/features/shared/ui';

/** A platform points profile's name and line, seeded for its code (#2035). */
export function pointsProfileWords(profile: Pick<PointsProfileOptionDto, 'code'>): { name: string; description: string | null } {
  return profileWords('pointsProfile', { code: profile.code, name: profile.code });
}

/** The name of the points a league is on: its platform profile's, or its own points written out. */
export function currentPointsName({ currentPoints, pointsProfiles }: { currentPoints: LeaguePointsDto; pointsProfiles: readonly PointsProfileOptionDto[] }): string | null {
  switch (currentPoints.pointsSource) {
    case PointsSource.CUSTOM:
      return displayString('page.championships.customPoints', { points: formatNumberList(currentPoints.customPoints) });
    case PointsSource.PROFILE: {
      const picked = profileById(pointsProfiles, currentPoints.platformPointsProfileId);
      return picked === null ? null : pointsProfileWords(picked).name;
    }
    default:
      return assertNever(currentPoints);
  }
}

/** A championship profile's name and line, seeded for its code. */
export function championshipProfileWords(profile: ChampionshipProfileDto): { name: string; description: string | null } {
  return profileWords('championshipProfile', { code: profile.code, name: profile.code });
}

/** The profile a league names, from the list the API sent; null while the list loads. */
export function profileById<T extends { id: string }>(profiles: readonly T[] | undefined, id: string): T | null {
  return profiles?.find((profile) => profile.id === id) ?? null;
}

/** A preview's rows with their places written out: a profile's own preview, or the custom points typed. */
export function previewRows<Points>(places: readonly { place: number; points: Points }[]): { place: string; points: Points }[] {
  return places.map((row) => ({ place: formatOrdinal(row.place), points: row.points }));
}

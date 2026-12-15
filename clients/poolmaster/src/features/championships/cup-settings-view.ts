import { profileWords, displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipProfileDto, ChampionshipProfilesResponse, PointsProfileDto } from '@/lib/api';
import { formatNumberList, formatOrdinal } from '@/features/shared/ui';

/**
 * A points profile's words (#2035): a platform profile's name and line are the display strings
 * seeded for its code; the league's own custom points read as their places.
 */
export function pointsProfileWords(profile: PointsProfileDto): { name: string; description: string | null } {
  if (profile.code === null) {
    return { name: displayString('page.championships.customPoints', { points: formatNumberList(profile.places.map((row) => row.points)) }), description: null };
  }
  return profileWords('pointsProfile', { code: profile.code, name: profile.code });
}

/** A championship profile's name and line, seeded for its code. */
export function championshipProfileWords(profile: ChampionshipProfileDto): { name: string; description: string | null } {
  return profileWords('championshipProfile', { code: profile.code, name: profile.code });
}

/** The profile a league names, from the list the API sent; null while the list loads. */
export function profileById<T extends { id: string }>(profiles: readonly T[] | undefined, id: string): T | null {
  return profiles?.find((profile) => profile.id === id) ?? null;
}

/** The custom points bounds the API sends with the profiles. */
export type CustomPointsLimits = Pick<ChampionshipProfilesResponse, 'customPointsMax' | 'customPointsMaxPlaces'>;

/**
 * The custom points typed into the form, 1st place first, separated by commas or spaces. Whole
 * numbers from 0 to the cap, at least one place and no more than the server takes. The server
 * checks the rest (each place no more than the one above) and says why it refuses.
 */
export function parseCustomPoints(text: string, limits: CustomPointsLimits): { points: number[]; error: null } | { points: null; error: string } {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) {
    return { points: null, error: displayString('page.championships.customFirstAtLeast') };
  }
  if (parts.length > limits.customPointsMaxPlaces) {
    return { points: null, error: displayString('page.championships.customMaxPlaces', { n: limits.customPointsMaxPlaces }) };
  }
  // Plain digits only: Number() would also read 1e1 and 0x5.
  const points = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
  if (points.some((value) => !Number.isInteger(value) || value > limits.customPointsMax)) {
    return { points: null, error: displayString('page.championships.customPlaceRange', { max: limits.customPointsMax }) };
  }
  return { points, error: null };
}

/** Places for the points typed, 1st first, as the save sends them. */
export function customPlaces(points: readonly number[]): { place: number; points: number }[] {
  return points.map((value, index) => ({ place: index + 1, points: value }));
}

/** A preview's rows with their places written out: a profile's own preview, or the custom points typed. */
export function previewRows(places: readonly { place: number; points: number }[]): { place: string; points: number }[] {
  return places.map((row) => ({ place: formatOrdinal(row.place), points: row.points }));
}

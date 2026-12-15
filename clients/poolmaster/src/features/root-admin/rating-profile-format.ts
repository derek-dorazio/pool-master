import { profileWords, type ProfileWords } from '@poolmaster/contract/display-strings';
import type { PlatformRatingProfileDto } from '@/lib/api';

/** A rating profile's words on screen: the name and line seeded for its code, or its code while none are. */
export function ratingProfileWords(profile: Pick<PlatformRatingProfileDto, 'code'>): ProfileWords {
  return profileWords('ratingProfile', { code: profile.code, name: profile.code });
}

/** "Last 4 games, lowest 1 dropped": the window a rating averages. */
export function describeRatingWindow(profile: Pick<PlatformRatingProfileDto, 'gamesCounted' | 'lowestDropped'>): string {
  const games = `Last ${String(profile.gamesCounted)} ${profile.gamesCounted === 1 ? 'game' : 'games'}`;
  return profile.lowestDropped === 0 ? games : `${games}, lowest ${String(profile.lowestDropped)} dropped`;
}

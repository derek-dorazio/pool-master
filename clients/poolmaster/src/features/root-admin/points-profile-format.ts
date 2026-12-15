import { profileWords, type ProfileWords } from '@poolmaster/contract/display-strings';
import type { PlatformChampionshipProfileDto, PlatformPointsProfileDto } from '@/lib/api';

/** A points profile's words on screen: the name and line seeded for its code, or its code while none are. */
export function platformPointsProfileWords(profile: Pick<PlatformPointsProfileDto, 'code'>): ProfileWords {
  return profileWords('pointsProfile', { code: profile.code, name: profile.code });
}

/** A championship profile's words on screen: the name and line seeded for its code, or its code while none are. */
export function platformChampionshipProfileWords(profile: Pick<PlatformChampionshipProfileDto, 'code'>): ProfileWords {
  return profileWords('championshipProfile', { code: profile.code, name: profile.code });
}

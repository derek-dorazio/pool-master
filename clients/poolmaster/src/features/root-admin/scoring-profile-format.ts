import { enumLabel, profileWords, type ProfileWords } from '@poolmaster/contract/display-strings';
import type { PlatformScoringProfileDto } from '@/lib/api';

/** A scoring profile's words on screen: the name and line seeded for its code, or its code while none are. */
export function scoringProfileWords(profile: Pick<PlatformScoringProfileDto, 'code'>): ProfileWords {
  return profileWords('scoringProfile', { code: profile.code, name: profile.code });
}

/** "6 per Passing touchdowns · 1 per 10 Passing yards": what each stat earns, in the profile's order. */
export function describeWeights(weights: PlatformScoringProfileDto['weights']): string {
  return weights
    .map(({ stat, points, perUnits }) => `${points} per ${perUnits === 1 ? '' : `${perUnits} `}${enumLabel('SportStat', stat)}`)
    .join(' · ');
}

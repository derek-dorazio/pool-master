import { enumLabel, sportWord } from './display-strings/display-strings';
import { SportEventParticipantStatus, type Sport } from './enums';

/**
 * A participant status as the audience reads it: `ELIMINATED` and `WITHDRAWN` take the sport's
 * own words ("Cut" in golf; "Scratched" for a withdrawn horse), or the generic words for a contest
 * that names no sport; every other status is its display-strings label. The audience's word is
 * applied here, once, for every surface that shows it.
 */
export function formatParticipantStatusLabel(status: SportEventParticipantStatus, sport: Sport | null, locale?: string | null): string {
  if (status === SportEventParticipantStatus.ELIMINATED) return sportWord(sport, 'eliminated', { locale });
  if (status === SportEventParticipantStatus.WITHDRAWN) return sportWord(sport, 'withdrawn', { locale });
  return enumLabel('SportEventParticipantStatus', status, { locale: locale ?? undefined });
}

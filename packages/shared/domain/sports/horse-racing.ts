import { Sport } from '@poolmaster/contract';
import type { SportDefinition } from './sport-definition';

/**
 * Horse racing (#623, the #599 racing plan §2.1): one race per event, a field of 8 to 20
 * horses, scored by finishing place from the contest's points table (Win / Place / Show by
 * default). Nobody is knocked out partway through a race, so there is no word for it; a horse
 * withdrawn before the start is "Scratched".
 */
export const horseRacingSportDefinition: SportDefinition = {
  sport: Sport.HORSE_RACING,
  name: 'Horse racing',
  // A horse race is one race; a meeting run as several numbered races would read "Race 2".
};

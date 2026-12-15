/** Golf's registry entry: its contest types and scoring definition. */

import { Sport } from '@poolmaster/contract';
import type { SportDefinition } from './sport-definition';

export const golfSportDefinition: SportDefinition = {
  sport: Sport.GOLF,
  name: 'Golf',
};

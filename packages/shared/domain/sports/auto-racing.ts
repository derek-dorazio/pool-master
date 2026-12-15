import { Sport } from '@poolmaster/contract';
import type { SportDefinition } from './sport-definition';

/**
 * Auto racing (#624, the #599 racing plan §3): car racing, one race per event, a field of up to
 * 40 cars, scored by finishing place from the contest's points table. Each series (NASCAR Cup
 * Series, IndyCar, and Formula 1 from #625) is a sport league with its own official points presets
 * as contest templates.
 * The result names only the driver, so there is no rider column, and no name for the top places.
 * Nobody is knocked out partway through a race, so there is no word for it either.
 */
export const autoRacingSportDefinition: SportDefinition = {
  sport: Sport.AUTO_RACING,
  name: 'Auto racing',
  // A race weekend run as several numbered races would read "Race 2".
};

/**
 * The payloads of the jobs that moved a Season competition and a Season phase (#2158, 14c, 26.4c).
 * No write queues them any more: an event's writer derives its competitions and phases in its own
 * unit of work (`EventDerivations`, #3111), and an unplayed week's cancel moves its competition with
 * it (`SlotStatusService.cancelUnplayedWeek`). A job queued before that still runs; #3119 drops the
 * job types.
 */

import { z } from 'zod';

/** The one Season competition to refresh. */
export const RefreshSeasonCompetitionStatusJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  seasonCompetitionId: z.string().min(1),
});

export const RefreshSeasonPhaseStatusJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  seasonPhaseId: z.string().min(1),
});

/**
 * The year in review (#872, #2666): YEAR_IN_REVIEW_EMAILS sends one league's year in review, once
 * its championship year closes. Nobody presses a button: the close says so
 * (LEAGUE_CHAMPIONSHIP_YEAR_CLOSED) and this handler queues the job in the close's own write. The
 * dedupe key holds one job waiting per league and year; each email's outbox key is the league, the
 * year and the person, so a job run again sends nobody a second.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { DomainEventType } from '../domain-events/domain-event';

/** A league and the closed year to send. */
export const YearInReviewEmailsJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
  championshipYear: z.number().int(),
});
export type YearInReviewEmailsJobPayload = z.infer<typeof YearInReviewEmailsJobPayloadSchema>;

/** A league's year closed: its year in review goes to every owner of a squad that placed in it. */
export const sendYearInReviewHandler: DomainEventHandler<typeof DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED> = {
  key: 'send-year-in-review',
  queues: [BackgroundJobType.YEAR_IN_REVIEW_EMAILS],
  jobs: ({ leagueId, championshipYear }, { queue }) => [queue.request(BackgroundJobType.YEAR_IN_REVIEW_EMAILS, { leagueId, championshipYear }, {
    dedupeKey: `${BackgroundJobType.YEAR_IN_REVIEW_EMAILS}:${leagueId}:${String(championshipYear)}`,
  })],
};

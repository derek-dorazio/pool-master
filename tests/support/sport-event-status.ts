import type { SportEventRepository } from '@poolmaster/shared/db';
import type { SportEventStatus } from '@poolmaster/shared/domain';

/**
 * Moves a test event to a status through the repository's status path, the one production
 * writes a status through, from whatever status the event holds now.
 */
export async function moveEventStatus(
  events: Pick<SportEventRepository, 'findById' | 'transitionStatus'>,
  sportEventId: string,
  to: SportEventStatus,
): Promise<void> {
  const event = await events.findById(sportEventId);
  if (event === null) throw new Error(`No sport event ${sportEventId}`);
  const moved = await events.transitionStatus(sportEventId, { from: event.status, to });
  if (moved === null) throw new Error(`Sport event ${sportEventId} did not move to ${to}`);
}

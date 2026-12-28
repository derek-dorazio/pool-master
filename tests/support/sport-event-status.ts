import type { SportEventRepository } from '@poolmaster/shared/db';
import { declaredStatusMove, SPORT_EVENT_STATUS_MOVES, SportEventStatus } from '@poolmaster/shared/domain';

/**
 * The declared steps that take an event to each status (#3160): a released event starts
 * SCHEDULED, is under way IN_PROGRESS, and COMPLETED after that; CANCELLED is one step from any
 * status not final. A test walks from where its event stands along these.
 */
const PATH_TO: Record<SportEventStatus, readonly SportEventStatus[]> = {
  [SportEventStatus.DRAFT]: [SportEventStatus.DRAFT],
  [SportEventStatus.SCHEDULED]: [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED],
  [SportEventStatus.IN_PROGRESS]: [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS],
  [SportEventStatus.COMPLETED]: [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED],
  [SportEventStatus.CANCELLED]: [SportEventStatus.CANCELLED],
};

/**
 * Moves a test event to a status through the repository's one status write, the one production
 * writes a status through, from whatever status the event holds now: one declared move of
 * `SPORT_EVENT_STATUS_MOVES` at a time, as the release and the event's slots move a real one.
 * Throws where the table declares no way there. Test data never writes the column itself.
 */
export async function moveEventStatus(
  events: Pick<SportEventRepository, 'findRowById' | 'moveStatus'>,
  sportEventId: string,
  to: SportEventStatus,
): Promise<void> {
  const event = await events.findRowById(sportEventId);
  if (event === null) throw new Error(`No sport event ${sportEventId}`);
  const path = PATH_TO[to];
  const steps = path.includes(event.status) ? path.slice(path.indexOf(event.status) + 1) : [to];
  let from = event.status;
  for (const step of steps) {
    const move = declaredStatusMove(SPORT_EVENT_STATUS_MOVES, from, step);
    if (move === null) throw new Error(`Sport event ${sportEventId} has no declared move from ${from} to ${step}`);
    // A handful of declared steps, each its own guarded write.
    const moved = await events.moveStatus([sportEventId], move);
    if (moved.length === 0) throw new Error(`Sport event ${sportEventId} did not move to ${step}`);
    from = step;
  }
}

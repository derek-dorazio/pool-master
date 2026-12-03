import { ProviderEventIdKind } from '../../packages/shared/domain';
import type { SportEvent } from '../../packages/core-api/src/modules/ingestion/core/provider-interface';

/**
 * The feed's own name for one of our events (a tournament, a Grand Prix weekend): only such an
 * event carries one (#2442). A Season's slate names none, so asking for its name fails the test.
 */
export function ownEventName(event: SportEvent): string {
  if (event.idKind !== ProviderEventIdKind.EVENT) throw new Error(`Provider event ${event.externalId} is a Season's slate, which names none of our events`);
  return event.name;
}

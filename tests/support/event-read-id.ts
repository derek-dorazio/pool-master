/**
 * The event reads a box score sync makes to learn the id its event is read by (`feedEventIdOf`),
 * for a test whose subject is the box scores and not the event: every event asked for is read by
 * its own id at the provider, the id given.
 */
import type { SportEventRepository } from '../../packages/shared/db';
import { ProviderCode } from '../../packages/shared/domain';
import { buildSportEvent } from '../factories';

export function eventsReadBy(eventReadId: string, providerCode: ProviderCode = ProviderCode.BALLDONTLIE): Pick<SportEventRepository, 'findFeedReference' | 'findFeedScope'> {
  return {
    findFeedReference: (id) => Promise.resolve(buildSportEvent({
      id,
      syncProviderCode: providerCode,
      providerMappings: [{ providerCode, providerName: providerCode, externalId: eventReadId }],
    })),
    findFeedScope: () => Promise.resolve(null),
  };
}

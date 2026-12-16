/**
 * Which events a provider syncs (#2338), as Prisma filters. A provider syncs a kind of every event
 * of a league whose sync of that kind reads one of its mappings (#3288), except a test event, whether the provider has
 * an id of its own for the event (golf) or the event is found by its Season slots (every game
 * league). The sync tick, a game's notification and the Providers summary all read events
 * through these, so none of them asks for the event's own provider mapping, which a slate event
 * does not have.
 */
import type { Prisma } from '@prisma/client';
import { ProviderSyncKind, type ProviderCode } from '@poolmaster/shared/domain';
import { syncsKindFrom } from './prisma-sync-provider';

/** An event on no test slot: a test event is made by hand, and no provider syncs it (#2074). */
export const NOT_TEST_EVENT: Prisma.SportEventWhereInput = { slots: { none: { seasonSlot: { isTestData: true } } } };

/** An event of one of these leagues, which the tick already knows are synced: any but a test event. */
export function eventOfSyncedLeagues(sportLeagueIds: readonly string[]): Prisma.SportEventWhereInput {
  return { sportLeagueId: { in: [...sportLeagueIds] }, ...NOT_TEST_EVENT };
}

/** An event the provider syncs `kind` of: its league is active and its sync of the kind reads one of the provider's leagues, and it is no test event. */
export function eventSyncedByProvider(providerCode: ProviderCode, kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  return {
    sportLeague: { isActive: true, ...syncsKindFrom(kind, { providerLeague: { provider: { code: providerCode } } }) },
    ...NOT_TEST_EVENT,
  };
}

/** An event one of the providers syncs: `eventSyncedByProvider` for several at once. */
export function eventSyncedByProviders(providerCodes: readonly ProviderCode[], kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  return {
    sportLeague: { isActive: true, ...syncsKindFrom(kind, { providerLeague: { provider: { code: { in: [...providerCodes] } } } }) },
    ...NOT_TEST_EVENT,
  };
}

/**
 * A league a provider syncs, whichever provider it is and wherever that provider runs (#1997, #3065):
 * active, with a provider for its events sync, which creates its events (#3288;
 * domain-model-concepts §1 *The sync owns events*). The catalog and Upcoming starts read by it; the
 * tick and the findings check go by the providers running on their own task (`syncedLeagueMappings`).
 */
export const SYNCED_LEAGUE: Prisma.SportLeagueWhereInput = { isActive: true, ...syncsKindFrom(ProviderSyncKind.EVENTS) };

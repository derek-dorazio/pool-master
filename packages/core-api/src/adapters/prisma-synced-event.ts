/**
 * Which events a provider syncs (#2338), as Prisma filters. A provider syncs a kind of every event
 * of a league whose sync of that kind reads one of its mappings (#3288), whether the provider has
 * an id of its own for the event (golf) or the event is found by its Season slots (every game
 * league), and a test event only as `syncMayWrite` allows. The sync tick, a game's notification
 * and the Providers summary all read events through these, so none of them asks for the event's
 * own provider mapping, which a slate event does not have.
 *
 * A test event has two rules, each stated once here (#3290; the 12-17 decision on #3260 that test
 * events load through the normal load):
 * - A sync of a kind may write it only when the league's sync of that kind reads a provider that
 *   names our own keys (`Provider.namesOurKeys`), which loads it as documents; a vendor's feed never
 *   writes one (`syncMayWrite`).
 * - It never counts as real: ratings, cups, a championship year, Upcoming starts and the findings
 *   about real play leave it out (`REAL_EVENT`).
 */
import type { Prisma } from '@prisma/client';
import { ProviderSyncKind, type ProviderCode } from '@poolmaster/shared/domain';
import { syncsKindFrom } from './prisma-sync-provider';

/** An event on no test slot: one that counts as real play. A test event never does, whoever loaded it. */
export const REAL_EVENT: Prisma.SportEventWhereInput = { slots: { none: { seasonSlot: { isTestData: true } } } };

/**
 * An event a sync of `kind` may write: one on no test slot, or a test event of a league whose sync
 * of `kind` reads a provider naming our keys. Per kind, as the provider is selected per kind: a
 * test event whose field is loaded as documents takes no scores from a vendor its scores sync reads.
 */
export function syncMayWrite(kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  // One anti-join on the event's slots, as `REAL_EVENT` reads them: no test slot of a league whose
  // sync of `kind` names none of our keys. An OR of the two rules reads every Season slot instead.
  return { slots: { none: { seasonSlot: { isTestData: true }, sportEvent: { sportLeague: { NOT: syncsKindFrom(kind, { providerLeague: { provider: { namesOurKeys: true } } }) } } } } };
}

/**
 * A real event of one of these leagues, which the tick already knows are synced: the tick and its
 * due work pull a feed on a schedule, and a test event is never pulled, whatever its league's
 * providers (it takes only the documents loaded for it, `syncMayWrite`).
 */
export function eventOfSyncedLeagues(sportLeagueIds: readonly string[]): Prisma.SportEventWhereInput {
  return { sportLeagueId: { in: [...sportLeagueIds] }, ...REAL_EVENT };
}

/** An event the provider syncs `kind` of: its league is active and its sync of the kind reads one of the provider's leagues, and that sync may write it. */
export function eventSyncedByProvider(providerCode: ProviderCode, kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  return {
    sportLeague: { isActive: true, ...syncsKindFrom(kind, { providerLeague: { provider: { code: providerCode } } }) },
    ...syncMayWrite(kind),
  };
}

/** An event one of the providers syncs: `eventSyncedByProvider` for several at once. */
export function eventSyncedByProviders(providerCodes: readonly ProviderCode[], kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  return {
    sportLeague: { isActive: true, ...syncsKindFrom(kind, { providerLeague: { provider: { code: { in: [...providerCodes] } } } }) },
    ...syncMayWrite(kind),
  };
}

/**
 * A league a provider syncs, whichever provider it is and wherever that provider runs (#1997, #3065):
 * active, with a provider for its events sync, which creates its events (#3288;
 * domain-model-concepts §1 *The sync owns events*). The catalog and Upcoming starts read by it; the
 * tick and the findings check go by the providers running on their own task (`syncedLeagueMappings`).
 */
export const SYNCED_LEAGUE: Prisma.SportLeagueWhereInput = { isActive: true, ...syncsKindFrom(ProviderSyncKind.EVENTS) };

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
 *   names our own keys (`Provider.namesOurKeys`), which loads it as documents, and that provider
 *   can name it: it or one of its Games holds an id there, which only its load writes. A vendor's
 *   feed never writes one, and nothing writes one made by hand (`syncMayWrite`).
 * - It never counts as real: ratings, cups, a championship year, Upcoming starts and the findings
 *   about real play leave it out (`REAL_EVENT`).
 */
import type { Prisma } from '@prisma/client';
import { ProviderSyncKind, type ProviderCode } from '@poolmaster/shared/domain';
import { NAMED_AT_OUR_KEYS, NAMES_OUR_KEYS_MAPPING, syncsKindFrom } from './prisma-sync-provider';
import { COVERS_TEST_SLOT } from './season-slot-select';

/** An event on no test slot: one that counts as real play. A test event never does, whoever loaded it. */
export const REAL_EVENT: Prisma.SportEventWhereInput = { slots: { none: COVERS_TEST_SLOT } };

/**
 * An event a sync of `kind` may write: one on no test slot, or a test event of a league whose sync
 * of `kind` reads a provider naming our keys that can name the event (`NAMED_AT_OUR_KEYS`: it or a
 * Game of it holds an id there, as its load writes; one made by hand holds none). Per kind, as the provider is selected per kind: a
 * test event whose field is loaded as documents takes no scores from a vendor its scores sync reads.
 */
export function syncMayWrite(kind: ProviderSyncKind): Prisma.SportEventWhereInput {
  // One anti-join on the event's slots, as `REAL_EVENT` reads them: no test slot of an event that
  // is not both of a league whose sync of `kind` names our keys and nameable by such a provider.
  // An OR of the two rules at the top reads every Season slot instead.
  return {
    slots: {
      none: {
        ...COVERS_TEST_SLOT,
        sportEvent: { NOT: { AND: [{ sportLeague: syncsKindFrom(kind, NAMES_OUR_KEYS_MAPPING) }, NAMED_AT_OUR_KEYS] } },
      },
    },
  };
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

/** A synced league whose events may release by themselves (#1823). */
export const AUTO_RELEASED_LEAGUE: Prisma.SportLeagueWhereInput = { ...SYNCED_LEAGUE, autoReleaseDaysBeforeStart: { not: null } };

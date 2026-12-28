/**
 * A sport league's sync providers as a narrow read needs them (#1997, #3288): for each sync kind,
 * the id the kind's provider mapping's provider gives its facts and that provider's name, or null
 * when the kind is not synced. The read joins each mapping's provider league and its provider
 * (#3366), so a provider league added after the task started reads the same as one a migration added.
 */
import { type EventKindSyncProvider, type ProviderCode, syncProviderOf, type ProviderConnection, type ProviderLeagueWithProvider, type SportLeagueFeedMapping, type SportLeagueProviderMapping, type SportLeagueSyncKindProvider } from '@poolmaster/shared/domain';
import type { Prisma } from '@prisma/client';
import { ProviderSyncKind, type ParticipantType } from '@poolmaster/contract';
import type { RepositoryTransactionClient } from '../core/repository-client';

/** A sport league's provider mapping with its provider league and that league's provider. */
export const SELECTED_MAPPING_SELECT = {
  id: true,
  providerLeagueId: true,
  providerLeague: {
    select: { id: true, code: true, name: true, statCorrectionHours: true, listsPlayers: true, provider: { select: { id: true, code: true, name: true, isEnabled: true, hasPlayerStats: true, syncStart: true, namesOurKeys: true } } },
  },
} satisfies Prisma.SportLeagueProviderMappingSelect;

export type SelectedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof SELECTED_MAPPING_SELECT }>;

/** A mapping to the provider league that its league's sync of `kind` reads (#3288). */
export function syncingFrom(providerLeagueId: string, kind: ProviderSyncKind): Prisma.SportLeagueProviderMappingWhereInput {
  return { providerLeagueId, syncKinds: { some: { syncKind: kind } } };
}

/** A sport league's provider mapping as the domain reads it. */
export function toSelectedProviderMapping(mapping: SelectedMappingRow): SportLeagueProviderMapping {
  const { providerLeague: league } = mapping;
  return {
    id: mapping.id,
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: league.provider.code,
    providerName: league.provider.name,
    providerRowId: league.provider.id,
    providerIsEnabled: league.provider.isEnabled,
    providerSyncStart: league.provider.syncStart,
    providerHasPlayerStats: league.provider.hasPlayerStats,
    providerLeagueListsPlayers: league.listsPlayers,
    providerLeagueStatCorrectionHours: league.statCorrectionHours,
  };
}

/**
 * A provider league with its provider, whole (#3383): what a read that will call the provider
 * joins, so the call works for the rows as they are now and nothing is held between two reads.
 * Two statements beside the read's own: the league's sport and its provider.
 */
export const PROVIDER_LEAGUE_WITH_PROVIDER_SELECT = {
  id: true,
  providerId: true,
  code: true,
  name: true,
  sport: { select: { sport: true } },
  webhookEventSet: true,
  quietAfterMinutes: true,
  typicalGameMinutes: true,
  statCorrectionHours: true,
  isEnabled: true,
  listsPlayers: true,
  pollRankCount: true,
  provider: {
    select: {
      id: true, code: true, name: true, syncStart: true, baseUrl: true, requestsPerMinute: true, webhookPollMinutes: true,
      webhookRoundPollMinutes: true, webhooksEnabled: true, hasPlayerStats: true, namesOurKeys: true, isEnabled: true,
    },
  },
} satisfies Prisma.ProviderLeagueSelect;

type ProviderLeagueWithProviderRow = Prisma.ProviderLeagueGetPayload<{ select: typeof PROVIDER_LEAGUE_WITH_PROVIDER_SELECT }>;

/** A Provider row's four connection columns. */
type ProviderConnectionColumns = { [K in keyof ProviderConnection]: ProviderConnection[K] | null };

/**
 * A Provider row's connection: its four columns are all set or all null (a CHECK holds the group
 * whole), so one of them null means the provider has none. The one place a row's columns become
 * its connection.
 */
export function providerConnectionOf({ baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes }: ProviderConnectionColumns): ProviderConnection | null {
  if (baseUrl === null || requestsPerMinute === null || webhookPollMinutes === null || webhookRoundPollMinutes === null) return null;
  return { baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes };
}

export function toProviderLeagueWithProvider(row: ProviderLeagueWithProviderRow): ProviderLeagueWithProvider {
  const { provider, sport, ...league } = row;
  const { baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes, ...columns } = provider;
  return {
    league: { ...league, sport: sport.sport },
    provider: { ...columns, connection: providerConnectionOf({ baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes }) },
  };
}

/** A provider mapping with its provider league and provider whole, for a read that will call the provider (#3383). */
export const FEED_MAPPING_SELECT = {
  id: true,
  providerLeagueId: true,
  providerLeague: { select: PROVIDER_LEAGUE_WITH_PROVIDER_SELECT },
} satisfies Prisma.SportLeagueProviderMappingSelect;

type FeedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof FEED_MAPPING_SELECT }>;

export function toFeedMapping(mapping: FeedMappingRow): SportLeagueFeedMapping {
  const providerLeague = toProviderLeagueWithProvider(mapping.providerLeague);
  const { provider, league } = providerLeague;
  return {
    id: mapping.id,
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: provider.code,
    providerName: provider.name,
    providerRowId: provider.id,
    providerIsEnabled: provider.isEnabled,
    providerSyncStart: provider.syncStart,
    providerHasPlayerStats: provider.hasPlayerStats,
    providerLeagueListsPlayers: league.listsPlayers,
    providerLeagueStatCorrectionHours: league.statCorrectionHours,
    providerLeague,
  };
}

/** Select (or include) them beside a sport league's other columns: one row per kind synced. */
export const SYNC_PROVIDER_SELECT = {
  syncProviders: { select: { syncKind: true, sportLeagueProviderMapping: { select: SELECTED_MAPPING_SELECT } }, orderBy: { syncKind: 'asc' } },
} satisfies Prisma.SportLeagueSelect & Prisma.SportLeagueInclude;

export type SyncProviderRow = Prisma.SportLeagueGetPayload<{ select: typeof SYNC_PROVIDER_SELECT }>;

/** Each synced kind's provider mapping as the domain reads it (`syncProviderOf`). */
export function toSyncProviders(row: SyncProviderRow): SportLeagueSyncKindProvider[] {
  return row.syncProviders.map((each) => ({ syncKind: each.syncKind, mapping: toSelectedProviderMapping(each.sportLeagueProviderMapping) }));
}

/**
 * Each synced kind's provider mapping with its provider league and provider whole, for a read
 * that will call the provider (#3383, #3288).
 */
export const FEED_SYNC_PROVIDERS_SELECT = {
  syncProviders: { select: { syncKind: true, sportLeagueProviderMapping: { select: FEED_MAPPING_SELECT } }, orderBy: { syncKind: 'asc' } },
} satisfies Prisma.SportLeagueSelect;

type FeedSyncProvidersRow = Prisma.SportLeagueGetPayload<{ select: typeof FEED_SYNC_PROVIDERS_SELECT }>;

export function toFeedSyncProviders(row: FeedSyncProvidersRow): SportLeagueSyncKindProvider<SportLeagueFeedMapping>[] {
  return row.syncProviders.map((each) => ({ syncKind: each.syncKind, mapping: toFeedMapping(each.sportLeagueProviderMapping) }));
}

/**
 * The league's sync rows as one event takes them (`eventSyncRowsOf`), as the provider each kind
 * reads: an event's `kindSyncProviders`, for a read that selects the event's league sync rows
 * (`SYNC_PROVIDER_SELECT`) and `NAMED_AT_OUR_KEYS_COUNT` beside its own columns rather than the
 * whole event (#3706).
 */
export function eventKindSyncProvidersOf(league: SyncProviderRow, testEvent: boolean, count: Parameters<typeof nameableAtOurKeys>[0]): EventKindSyncProvider[] {
  return kindSyncProvidersOf(eventSyncRowsOf(league, testEvent, nameableAtOurKeys(count)));
}

/**
 * The mapping row a kind's sync reads, as the league's sync rows were selected; null when that kind
 * is not synced. Asks `syncProviderOf`, the one kind lookup (#3288).
 */
export function syncMappingRowOf<MappingRow>(
  row: { syncProviders: ReadonlyArray<{ syncKind: ProviderSyncKind; sportLeagueProviderMapping: MappingRow }> },
  kind: ProviderSyncKind,
): MappingRow | null {
  return syncProviderOf({ syncProviders: row.syncProviders.map(({ syncKind, sportLeagueProviderMapping }) => ({ syncKind, mapping: sportLeagueProviderMapping })) }, kind);
}

/** The provider league a kind's sync reads, with its provider; null when that kind is not synced. */
function syncProviderLeagueOf(row: SyncProviderRow, kind: ProviderSyncKind): SelectedMappingRow['providerLeague'] | null {
  return syncMappingRowOf(row, kind)?.providerLeague ?? null;
}

/**
 * A league's sync rows as one of its events takes them (#3290; the 12-17 decision on #3260): a
 * real event every kind its league syncs, a test event only the kinds whose provider names our own
 * keys (`Provider.namesOurKeys`), which loads it as documents, and only when such a provider can name
 * it (`NAMED_AT_OUR_KEYS`): one made by hand takes none. The one place an event read decides which
 * of its league's syncs reach it; the database form of the same rule is `syncMayWrite`.
 */
export function eventSyncRowsOf<Row extends SyncProviderRow>(row: Row, testEvent: boolean, nameable: boolean): Row {
  if (!testEvent) return row;
  return { ...row, syncProviders: nameable ? row.syncProviders.filter((each) => each.sportLeagueProviderMapping.providerLeague.provider.namesOurKeys) : [] };
}

/** A provider row of an event or a Game at a provider that names our keys, as the load of a document writes for what it makes (#3290). */
const AT_OUR_KEYS_PROVIDER = { sportLeagueProviderMapping: { providerLeague: { provider: { namesOurKeys: true } } } } as const;

/** A match with a Game such a provider names. */
const MATCH_NAMED_AT_OUR_KEYS = { games: { some: { providerMappings: { some: AT_OUR_KEYS_PROVIDER } } } } as const;

/**
 * An event a provider naming our keys can name (#3290, architecture 12-23): it, or one of its
 * Games, holds an id at such a provider. A test event takes its syncs only then; one made by hand
 * holds none and is fed by nothing, so its hand entries are plain writes. The load of a document is
 * the one writer of a test event's ids (the identity mapping writes none for a test event). This is
 * not a branch for test events that slice D removes: a test event is always loaded or made by hand,
 * and this says which. The database form; the read form is `NAMED_AT_OUR_KEYS_COUNT`.
 *
 * It asks for an id at any names-our-keys provider, not at the provider of the kind being synced.
 * The two differ only for a league whose kinds read two different names-our-keys providers (say
 * TEST_DATA for EVENTS and POOLMASTER for SCORES), which a league cannot have today: it takes its
 * events from its feed or from test data, never both (Derek 12-23, 1-A). If that changes, ask at
 * the kind's own mapping here.
 */
export const NAMED_AT_OUR_KEYS = {
  OR: [{ providerMappings: { some: AT_OUR_KEYS_PROVIDER } }, { matches: { some: MATCH_NAMED_AT_OUR_KEYS } }],
} satisfies Prisma.SportEventWhereInput;

/**
 * `NAMED_AT_OUR_KEYS` asked inside an event's own read, as a filtered relation count: no rows
 * loaded and no added statement. Read with `relationLoadStrategy: 'join'` only, where each count is
 * a lateral subquery on the event; the default strategy groups the whole relation table instead.
 */
export const NAMED_AT_OUR_KEYS_COUNT = {
  select: { providerMappings: { where: AT_OUR_KEYS_PROVIDER }, matches: { where: MATCH_NAMED_AT_OUR_KEYS } },
} as const;

/** Whether the counts `NAMED_AT_OUR_KEYS_COUNT` reads say a provider naming our keys can name the event. */
export function nameableAtOurKeys(count: { providerMappings: number; matches: number }): boolean {
  return count.providerMappings > 0 || count.matches > 0;
}

/** The provider id a kind's synced facts carry; null when that kind is not synced. */
export function syncProviderCodeOf(row: SyncProviderRow, kind: ProviderSyncKind): ProviderCode | null {
  const synced = syncProviderLeagueOf(row, kind);
  return synced === null ? null : synced.provider.code;
}

/** The provider each synced kind reads, by its code (#3288): an event's `kindSyncProviders`. */
export function kindSyncProvidersOf(row: SyncProviderRow): EventKindSyncProvider[] {
  return Object.values(ProviderSyncKind).flatMap((syncKind) => {
    const provider = syncProviderLeagueOf(row, syncKind)?.provider ?? null;
    return provider === null ? [] : [{ syncKind, providerCode: provider.code, syncStart: provider.syncStart }];
  });
}

/**
 * How long after a completed event its provider still corrects it, in hours (#2357): the
 * `statCorrectionHours` of the provider league its scores sync reads; null when scores are not synced.
 */
export function syncCorrectionHoursOf(row: SyncProviderRow): number | null {
  return syncProviderLeagueOf(row, ProviderSyncKind.SCORES)?.statCorrectionHours ?? null;
}

/** A kind's provider's name (#1999), so no reader looks it up by id; null when that kind is not synced. */
export function syncProviderNameOf(row: SyncProviderRow, kind: ProviderSyncKind): string | null {
  return syncProviderLeagueOf(row, kind)?.provider.name ?? null;
}

/**
 * A where on a sport league (#3288): its sync of `kind` reads a provider mapping matching
 * `mapping` (any mapping when left out).
 */
export function syncsKindFrom(kind: ProviderSyncKind, mapping: Prisma.SportLeagueProviderMappingWhereInput = {}): Prisma.SportLeagueWhereInput {
  return { syncProviders: { some: { syncKind: kind, sportLeagueProviderMapping: mapping } } };
}

/**
 * Select on a sport league's `syncProviders` the provider mapping its sync of `kind` reads, with
 * `select` (#3288); read it back with `kindMappingOf`.
 */
export function kindSyncSelect<Select extends Prisma.SportLeagueProviderMappingSelect>(kind: ProviderSyncKind, select: Select) {
  return { where: { syncKind: kind }, select: { sportLeagueProviderMapping: { select } } };
}

/** The provider mapping a `kindSyncSelect` read found; null when that kind is not synced. */
export function kindMappingOf<Mapping>(rows: readonly { sportLeagueProviderMapping: Mapping }[]): Mapping | null {
  // The key (league, kind) holds at most one row.
  return rows.at(0)?.sportLeagueProviderMapping ?? null;
}

/** The id of the provider mapping a `kindSyncSelect(kind, { id: true })` read found; null when that kind is not synced. */
export function kindMappingIdOf(rows: readonly { sportLeagueProviderMapping: { id: string } }[]): string | null {
  return kindMappingOf(rows)?.id ?? null;
}

/**
 * Select on a sport league's `syncProviders` every mapping its syncs read, each with its provider's
 * row id, code and whether it names our own keys (`Provider.namesOurKeys`, #3288 slice c). Read the
 * events one back with `kindMappingOf` after `syncRowsOfKind`, and those at a provider naming our keys with
 * `ourKeysMappingsOf`.
 */
export const SYNC_MAPPINGS_WITH_PROVIDER_SELECT = {
  select: { syncKind: true, sportLeagueProviderMapping: { select: { id: true, providerLeague: { select: { provider: { select: { id: true, code: true, namesOurKeys: true } } } } } } },
} as const satisfies Prisma.SportLeague$syncProvidersArgs;

type SyncMappingWithProviderRow = Prisma.SportLeagueSyncProviderGetPayload<typeof SYNC_MAPPINGS_WITH_PROVIDER_SELECT>;

/** The rows of one kind of a `SYNC_MAPPINGS_WITH_PROVIDER_SELECT` read, for `kindMappingOf`. */
export function syncRowsOfKind(rows: readonly SyncMappingWithProviderRow[], kind: ProviderSyncKind): SyncMappingWithProviderRow[] {
  return rows.filter((row) => row.syncKind === kind);
}

/** A league's sync rows in the sync kinds' own order: the one order every reader of them goes by. */
export function inSyncKindOrder<Row extends { syncKind: ProviderSyncKind }>(rows: readonly Row[]): Row[] {
  const kindOrder = Object.values(ProviderSyncKind);
  return [...rows].sort((left, right) => kindOrder.indexOf(left.syncKind) - kindOrder.indexOf(right.syncKind));
}

/** A mapping some sync of a league reads at a provider that names our keys, with that provider's row id. */
export interface OurKeysSyncMapping {
  sportLeagueProviderMappingId: string;
  providerRowId: string;
}

/**
 * The mappings of a `SYNC_MAPPINGS_WITH_PROVIDER_SELECT` read at a provider that names our keys:
 * a provider whose documents name an event by our own event id. One per provider, since an event
 * holds one id per provider: the one the earliest sync kind reads, in the kinds' own order.
 */
export function ourKeysMappingsOf(rows: readonly SyncMappingWithProviderRow[]): OurKeysSyncMapping[] {
  const byProvider = new Map<string, OurKeysSyncMapping>();
  for (const row of inSyncKindOrder(rows.filter((each) => each.sportLeagueProviderMapping.providerLeague.provider.namesOurKeys))) {
    const providerRowId = row.sportLeagueProviderMapping.providerLeague.provider.id;
    if (!byProvider.has(providerRowId)) byProvider.set(providerRowId, { sportLeagueProviderMappingId: row.sportLeagueProviderMapping.id, providerRowId });
  }
  return [...byProvider.values()];
}

/**
 * Every mapping of a `SYNC_MAPPINGS_WITH_PROVIDER_SELECT` read at a provider that names our keys,
 * once each: where a Game gets its row named by our own id. Unlike `ourKeysMappingsOf`, not one per
 * provider, since a Game holds one id per mapping: two sync kinds reading two provider leagues of one
 * such provider each read the Game at their own mapping.
 */
export function ourKeysGameMappingsOf(rows: readonly SyncMappingWithProviderRow[]): OurKeysSyncMapping[] {
  const byMapping = new Map<string, OurKeysSyncMapping>();
  for (const row of inSyncKindOrder(rows.filter((each) => each.sportLeagueProviderMapping.providerLeague.provider.namesOurKeys))) {
    const mapping = row.sportLeagueProviderMapping;
    if (!byMapping.has(mapping.id)) byMapping.set(mapping.id, { sportLeagueProviderMappingId: mapping.id, providerRowId: mapping.providerLeague.provider.id });
  }
  return [...byMapping.values()];
}

/**
 * The mappings at a provider naming our keys that some sync of a league reads (#3288 slice c3), in
 * one read: where a participant the league gains gets its row named by our own id.
 */
export async function ourKeysMappingsOfLeague(prisma: Pick<RepositoryTransactionClient, 'sportLeagueSyncProvider'>, sportLeagueId: string): Promise<OurKeysSyncMapping[]> {
  return ourKeysMappingsOf(await prisma.sportLeagueSyncProvider.findMany({ where: { sportLeagueId }, ...SYNC_MAPPINGS_WITH_PROVIDER_SELECT }));
}

/** A participant a league gains, as its mapping rows name it. */
interface OurKeysParticipant {
  participantId: string;
  sportLeagueId: string;
  participantType: ParticipantType;
}

/**
 * The rows that name each participant by its own id at every provider of `mappings` but the one
 * whose feed made it (`madeBy`): a provider naming our keys that made it from its own document holds
 * its row already, and an event's own provider is never given a second.
 */
export function ourKeysParticipantRows(mappings: readonly OurKeysSyncMapping[], participants: readonly OurKeysParticipant[], madeBy: string | null) {
  return mappings.filter((mapping) => mapping.providerRowId !== madeBy).flatMap(({ providerRowId }) => participants.map((participant) => ({ ...participant, providerId: providerRowId, externalId: participant.participantId })));
}

/**
 * The rows that name each Game by its own id at every mapping of `mappings` but the one whose feed
 * made it (`madeAt`). The table's key (one id per Game per mapping) leaves one a Game holds as it is.
 */
export function ourKeysGameRows(sportLeagueId: string, mappings: readonly OurKeysSyncMapping[], gameIds: readonly string[], madeAt: string | null) {
  return mappings.filter((mapping) => mapping.sportLeagueProviderMappingId !== madeAt).flatMap(({ sportLeagueProviderMappingId }) => gameIds.map((gameId) => ({ sportEventRoundMatchGameId: gameId, sportLeagueId, sportLeagueProviderMappingId, externalId: gameId })));
}

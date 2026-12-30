/**
 * A sport league's sync providers as a narrow read needs them (#1997, #3288): for each sync kind,
 * the id the kind's provider mapping's provider gives its facts and that provider's name, or null
 * when the kind is not synced. The read joins each mapping's provider league and its provider
 * (#3366), so a provider league added after the task started reads the same as one a migration added.
 */
import type { MappedProviderLeague, ProviderConnection, ProviderLeagueWithProvider } from '@poolmaster/shared/domain';
import type { Prisma } from '@prisma/client';
import { ProviderSyncKind, type ParticipantType, type ProviderCode } from '@poolmaster/contract';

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

/** A provider league, with its provider, as a mapping to it is read. */
export function toMappedProviderLeague(league: SelectedMappingRow['providerLeague']): MappedProviderLeague {
  return {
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

/**
 * A league's mapping of a provider that names our own keys, which loads its rows as documents (#3290).
 * Don't use for: whether an event is one such a provider can name (`NAMED_AT_OUR_KEYS`).
 */
export const NAMES_OUR_KEYS_MAPPING = { providerLeague: { provider: { namesOurKeys: true } } } as const satisfies Prisma.SportLeagueProviderMappingWhereInput;

/**
 * A league's mapping that its sync of one of `kinds` reads (#3288).
 * Don't use for: the leagues whose sync of a kind reads a mapping (`syncsKindFrom`).
 */
export function mappingSyncing(kinds: readonly ProviderSyncKind[]) {
  return { syncKinds: { some: { syncKind: { in: [...kinds] } } } } satisfies Prisma.SportLeagueProviderMappingWhereInput;
}

/** A provider row of an event or a Game at a provider that names our keys, as the load of a document writes for what it makes (#3290). */
const AT_OUR_KEYS_PROVIDER = { sportLeagueProviderMapping: NAMES_OUR_KEYS_MAPPING } as const;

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

/** A participant a league gains, as its mapping rows name it. */
interface OurKeysParticipant {
  participantId: string;
  sportLeagueId: string;
  participantType: ParticipantType;
}

/**
 * The rows that name each participant by its own id at every Provider row of `providerIds` but the one
 * whose feed made it (`madeBy`): a provider naming our keys that made it from its own document holds
 * its row already, and an event's own provider is never given a second.
 */
export function ourKeysParticipantRows(providerIds: readonly string[], participants: readonly OurKeysParticipant[], madeBy: string | null) {
  return providerIds.filter((providerId) => providerId !== madeBy).flatMap((providerId) => participants.map((participant) => ({ ...participant, providerId, externalId: participant.participantId })));
}

/**
 * The rows that name each Game by its own id at every mapping of `mappings` but the one whose feed
 * made it (`madeAt`). The table's key (one id per Game per mapping) leaves one a Game holds as it is.
 */
export function ourKeysGameRows(sportLeagueId: string, mappings: readonly OurKeysSyncMapping[], gameIds: readonly string[], madeAt: string | null) {
  return mappings.filter((mapping) => mapping.sportLeagueProviderMappingId !== madeAt).flatMap(({ sportLeagueProviderMappingId }) => gameIds.map((gameId) => ({ sportEventRoundMatchGameId: gameId, sportLeagueId, sportLeagueProviderMappingId, externalId: gameId })));
}

/** A provider's code and name, for a row that names its provider. Select it as `provider`; read it with `providerNameOf`. */
export const PROVIDER_NAME_SELECT = { select: { code: true, name: true } } as const satisfies Prisma.ProviderDefaultArgs;

/** The order rows naming a provider are listed in: by its name. */
export const PROVIDER_NAME_ORDER = { name: 'asc' } as const satisfies Prisma.ProviderOrderByWithRelationInput;

/** A provider's code and name, from a row selected with `PROVIDER_NAME_SELECT`. */
export function providerNameOf({ code, name }: Prisma.ProviderGetPayload<typeof PROVIDER_NAME_SELECT>) {
  return { providerCode: code, providerName: name };
}

/**
 * The league mappings a game id is read at (#2678): each league's mapping of the provider that one
 * of its sync kinds reads (#3288), the one its syncs and webhooks write. A league can map two
 * provider leagues of one provider (a same-provider switch copies its ids), so its other mapping's
 * stale ids are never read. A league that syncs no kind (one not synced yet) has at most one
 * mapping of a provider, which stands in.
 */
export function gameIdMappingsAt(providerCode: ProviderCode) {
  return {
    providerLeague: { provider: { code: providerCode } },
    OR: [{ syncKinds: { some: {} } }, { sportLeague: { syncProviders: { none: {} } } }],
  } satisfies Prisma.SportLeagueProviderMappingWhereInput;
}

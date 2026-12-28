/**
 * Test support: an event with everything any event read answers, and the named event reads
 * (`SportEventRepository`, #3981) answered from a list of such events, as the adapter answers them
 * from its rows. A test whose service asks for an event holds the event once and hands over
 * `sportEventReadsOf`, so it need not know which of the reads the service uses.
 */
import type { SportEventRepository, SportEventPlay, SportEventRow, SyncedSportEvent } from '@poolmaster/shared/db';
import { SportEventStatus, type SportEvent, type SportEventSyncDetail, type SportEventWithRoundCount } from '@poolmaster/shared/domain';

/** An event with its round count and its sync detail: what the reads below are cut from. */
export type WholeSportEvent = SportEventWithRoundCount & Omit<SportEventSyncDetail, 'slotDefinitions'>;

/** The event's own row: a field the event does not hold reads as null. */
export function sportEventRowOf(event: SportEvent): SportEventRow {
  return {
    id: event.id,
    sportLeagueId: event.sportLeagueId,
    sportLeagueSeasonId: event.sportLeagueSeasonId,
    name: event.name,
    venue: event.venue ?? null,
    location: event.location ?? null,
    format: event.format ?? null,
    status: event.status,
    startDate: event.startDate,
    endDate: event.endDate ?? null,
    endDatePrecision: event.endDatePrecision ?? null,
    autoLifecycleEnabled: event.autoLifecycleEnabled,
  };
}

/** The event as its play moves it. */
export function sportEventPlayOf(event: SportEvent): SportEventPlay {
  return { ...sportEventRowOf(event), scoringFamily: event.scoringFamily, slotDefinitions: event.slotDefinitions };
}

function syncedEventOf(event: WholeSportEvent): SyncedSportEvent {
  return { ...sportEventRowOf(event), weekName: event.weekName, roundCount: event.roundCount, slotDefinitions: event.slotDefinitions };
}

/** The reads of events by their ids, and by a provider's ids for them. */
export type SportEventReads = Pick<
  SportEventRepository,
  | 'existsById' | 'findRowById' | 'findRowsByIds' | 'findScoringFamily' | 'findWithMatchFormats' | 'findAllWithMatchFormats'
  | 'findPlay' | 'findPlays' | 'findSlotsInPlayOrder' | 'findSport' | 'findNoticeEvents' | 'findNames' | 'findContestEvents' | 'findWithRoundCounts'
  | 'findFeedReference' | 'findSyncDetail' | 'findSyncDetails' | 'findBracketSyncTarget' | 'findSyncedByIds' | 'findDraftToWarn'
  | 'findIdsByProviderRefs' | 'findSyncedByProviderRefs'
>;

/**
 * Every named event read over the events `held` gives when it is asked, in the order it gives them.
 * `timeZoneOf` answers an event's sport league's time zone, UTC unless given, and `leagueNameOf` its
 * name, the league's id unless given.
 */
export function sportEventReadsOf(held: readonly WholeSportEvent[] | (() => readonly WholeSportEvent[]), timeZoneOf: (sportLeagueId: string) => string = () => 'UTC', leagueNameOf: (sportLeagueId: string) => string = (sportLeagueId) => sportLeagueId): SportEventReads {
  const all = () => (typeof held === 'function' ? held() : held);
  const one = <Read>(read: (event: WholeSportEvent) => Read) => async (id: string): Promise<Read | null> => {
    const event = all().find((row) => row.id === id);
    return event === undefined ? null : read(event);
  };
  const many = <Read>(read: (event: WholeSportEvent) => Read) => async (ids: readonly string[]): Promise<Read[]> => (
    all().filter((row) => ids.includes(row.id)).map(read)
  );
  const whole = (event: WholeSportEvent) => event;
  const noticeOf = (event: WholeSportEvent) => ({ ...event, sportLeagueName: leagueNameOf(event.sportLeagueId) });
  const atProvider: SportEventRepository['findIdsByProviderRefs'] = async (providerCode, sportLeagueId, externalIds) => all()
    .filter((event) => event.sportLeagueId === sportLeagueId)
    .flatMap((event) => event.providerMappings
      .filter((mapping) => mapping.providerCode === providerCode && externalIds.includes(mapping.externalId))
      .map(({ externalId }) => ({ id: event.id, externalId })));
  return {
    existsById: async (id) => all().some((row) => row.id === id),
    findRowById: one(sportEventRowOf),
    findRowsByIds: many(sportEventRowOf),
    findScoringFamily: one(whole),
    findWithMatchFormats: one(sportEventPlayOf),
    findAllWithMatchFormats: many(sportEventPlayOf),
    findPlay: one(sportEventPlayOf),
    findPlays: many(sportEventPlayOf),
    findSlotsInPlayOrder: async (id) => all().find((row) => row.id === id)?.slotDefinitions ?? [],
    findSport: one((event) => event.sport),
    findNoticeEvents: many(noticeOf),
    findNames: many(whole),
    findContestEvents: many(whole),
    findWithRoundCounts: many(whole),
    findFeedReference: one(whole),
    findSyncDetail: one(whole),
    findSyncDetails: many(whole),
    findBracketSyncTarget: one(whole),
    findSyncedByIds: many(syncedEventOf),
    findDraftToWarn: async (id) => {
      const event = all().find((row) => row.id === id && row.status === SportEventStatus.DRAFT);
      return event === undefined ? null : { ...noticeOf(event), kindSyncProviders: event.kindSyncProviders, timeZone: timeZoneOf(event.sportLeagueId) };
    },
    findIdsByProviderRefs: atProvider,
    findSyncedByProviderRefs: async (providerCode, sportLeagueId, externalIds) => (await atProvider(providerCode, sportLeagueId, externalIds))
      .flatMap(({ id, externalId }) => all().filter((event) => event.id === id).map((event) => ({ ...syncedEventOf(event), externalId }))),
  };
}

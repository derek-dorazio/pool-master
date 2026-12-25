import { EventGrouping, MatchFormat, ParticipantType, ProviderCode, StartPrecision, ProviderSeasonType, ProviderSyncFindingKind, ProviderSyncFindingReason, SeasonSlotStatus, SlotKind, SlotProviderMatchType, type SportLeagueParticipantProviderMapping, type ProviderPlace, type ProviderWeekPoll, samePlace, type SyncSeasonSlot } from '@poolmaster/shared/domain';
import { WeekPollSync } from '../../../packages/core-api/src/modules/events/week-poll-sync';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { AdminOverrideFact, AdminOverrideKind, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { AutoWriteFlag } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

/** The sync's options, as its constructor takes them. */
type WeekPollSyncOptions = ConstructorParameters<typeof WeekPollSync>[0];

const LEAGUE = 'league-ncaaf';
const PROVIDER = { id: 'provider-row', code: ProviderCode.BALLDONTLIE };
const SEASON = { id: 'season-2026', providerSeasonId: '2026' };
const MAPPING = { providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId: 'mapping-1' };
const WEEK_6: ProviderPlace = { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.WHOLE_SEASON, place: 6 };
/** Two days before the week's first game: its poll is not yet missing. */
const EARLY = new Date('2026-10-01T16:00:00Z');
/** Twelve hours before it: within the poll-missing lead. */
const LATE = new Date('2026-10-03T04:00:00Z');
const MAPPED_AT = new Date('2026-08-01T00:00:00Z');


/** Week 6's Season slot as the sync's slot read gives it: scheduled, its event made and its Games placed. */
function slot(overrides: Partial<SyncSeasonSlot> = {}): SyncSeasonSlot {
  return {
    seasonSlotId: 'week-6', status: SeasonSlotStatus.SCHEDULED, matchFormat: MatchFormat.HEAD_TO_HEAD, slotDefinitionId: 'def-6', key: 'WEEK_6', slotKind: SlotKind.WEEK, slotName: null,
    providerPlace: WEEK_6, linkedCode: null, coveredByTemplate: true, placedByWindow: false, sportEventId: 'event-6', eventGrouping: EventGrouping.EVENT_PER_SLOT,
    competitionGrouping: EventGrouping.EVENT_PER_SLOT, testSlot: false, seasonCompetitionId: 'competition-regular', competitionName: null, restOfPhase: false,
    startsAt: new Date('2026-10-03T16:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-10-04T04:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME,
    datedByGames: true, window: null, conferenceTeams: null, confirmedGameIds: new Set(), calendarWeek: null,
    ...overrides,
  };
}

function mapping(externalId: string): SportLeagueParticipantProviderMapping {
  return {
    id: `mapping-${externalId}`, createdAt: MAPPED_AT, updatedAt: MAPPED_AT, mappedAt: MAPPED_AT,
    participantId: `participant-${externalId}`, sportLeagueId: LEAGUE, participantType: ParticipantType.TEAM,
    providerId: PROVIDER.id, providerName: 'BALLDONTLIE', externalId,
  };
}

/** A sync over the slots, polls stored, feed answers and team mappings given, recording what it writes. */
function syncOver(input: { slots?: SyncSeasonSlot[]; polled?: string[]; answers?: ProviderWeekPoll[] | Error; mapped?: string[]; pollRankCount?: number | null; now?: Date; fills?: Array<{ override: StandingAdminOverride; ranks: Array<{ participantId: string; rank: number }> }> }) {
  const written: Array<{ seasonSlotId: string; ranks: readonly { participantId: string; rank: number }[] }> = [];
  const fills = input.fills ?? [];
  const polled = new Set([...(input.polled ?? []), ...fills.map(({ override }) => override.subjectId)]);
  const options: WeekPollSyncOptions = {
    seasons: { findSyncSlots: jest.fn(async () => input.slots ?? [slot()]), findTestSyncSlots: jest.fn(async () => []) },
    polls: { findPollRankCountOfSeason: jest.fn(async () => (input.pollRankCount === undefined ? 25 : input.pollRankCount)), findPolledSeasonSlotIds: jest.fn(async () => polled),
      findWeekPolls: jest.fn(async () => new Map(fills.map(({ override, ranks }) => [override.subjectId, ranks] as const))) },
    overrides: { standingOverridesOn: jest.fn(async () => fills.map(({ override }) => override)), standingOverridesToWrite: jest.fn(async () => fills.map(({ override }) => override)) },
    schedule: { listWeekPolls: jest.fn(async (_league: string, _provider: ProviderCode, _season: string, places: readonly ProviderPlace[]): Promise<ProviderWeekPoll[]> => {
      const { answers } = input;
      if (answers instanceof Error) throw answers;
      return places.map((place) => answers?.find((answer) => samePlace(answer.place, place)) ?? { place, published: false });
    }) },
    mappings: { findByProviderExternalIds: jest.fn(async (_code: ProviderCode, _scope: unknown, ids: readonly string[]) => ids.filter((id) => (input.mapped ?? ids).includes(id)).map(mapping)) },
    writer: { clearWeekPoll: jest.fn(async () => undefined), lockRankedContestsOfWeek: jest.fn(async () => undefined), writeWeekPolls: jest.fn(async (polls: readonly { seasonSlotId: string; ranks: readonly { participantId: string; rank: number }[] }[]) => {
      const stored = polls.filter((poll) => !polled.has(poll.seasonSlotId));
      for (const poll of stored) { written.push(poll); polled.add(poll.seasonSlotId); }
      return stored.map((poll) => poll.seasonSlotId);
    }) },
    findings: { raiseOfProvider: jest.fn(async () => undefined), resolveSlotsOfProvider: jest.fn(async () => 0), raiseOverrideFlags: jest.fn(async () => undefined), resolveOfClosedOverrides: jest.fn(async () => 0) },
    derivations: { afterEachWrite: jest.fn(async () => ({ changedCount: 0, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 0, eventStatus: 0, competitions: 0, results: 0 })) },
    now: () => input.now ?? EARLY,
  };
  const sync = new WeekPollSync(options);
  const runOnce = async () => sync.write(LEAGUE, PROVIDER, await sync.read(LEAGUE, MAPPING, SEASON));
  return { options, written, runOnce };
}

const published = (...teams: string[]): ProviderWeekPoll[] => [{ place: WEEK_6, published: true, ranks: teams.map((externalId, index) => ({ externalId, rank: index + 1 })) }];

describe('a Season\'s weekly polls in the events sync', () => {
  it('writes a published poll whole, once, with every ranked team as its participant, and derives the week\'s tiebreaker games again', async () => {
    const { options, written, runOnce } = syncOver({ answers: published('11', '12') });

    const { rows } = await runOnce();

    expect(written).toEqual([{ seasonSlotId: 'week-6', ranks: [{ participantId: 'participant-11', rank: 1 }, { participantId: 'participant-12', rank: 2 }] }]);
    expect(rows).toHaveLength(1);
    expect(options.derivations.afterEachWrite).toHaveBeenCalledWith([{ sportEventId: 'event-6', wrote: [EventWrite.POLL_WRITTEN] }]);
    expect(options.findings.resolveSlotsOfProvider).toHaveBeenCalledWith(PROVIDER, { kind: ProviderSyncFindingKind.POLL_MISSING, sportLeagueId: LEAGUE, seasonSlotIds: ['week-6'] });
  });

  it('asks no second time and writes no second poll on the next run, once the week holds one', async () => {
    const { options, written, runOnce } = syncOver({ answers: published('11') });

    await runOnce();
    await runOnce();

    expect(written).toHaveLength(1);
    expect(options.schedule.listWeekPolls).toHaveBeenCalledTimes(1);
  });

  it('holds a poll with a team that maps no participant whole, raises that team\'s unmapped finding saying a poll waits on it, and writes it on the run after the team is mapped', async () => {
    const mapped = ['11'];
    const { options, written, runOnce } = syncOver({ answers: published('11', '99'), mapped });

    await runOnce();

    expect(written).toEqual([]);
    expect(options.findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER, [expect.objectContaining({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, providerValue: '99', reason: ProviderSyncFindingReason.WEEK_POLL_WAITING, sportEventId: null,
    })]);
    expect(options.derivations.afterEachWrite).not.toHaveBeenCalled();

    mapped.push('99');
    await runOnce();

    expect(written).toEqual([{ seasonSlotId: 'week-6', ranks: [{ participantId: 'participant-11', rank: 1 }, { participantId: 'participant-99', rank: 2 }] }]);
  });

  it('stores only the ranks within the league\'s poll size', async () => {
    const { written, runOnce } = syncOver({ answers: published('11', '12', '13'), pollRankCount: 2 });

    await runOnce();

    expect(written[0]?.ranks.map((rank) => rank.rank)).toEqual([1, 2]);
  });

  it('fails the read, writing nothing and raising no POLL_MISSING, when the provider\'s poll read fails', async () => {
    const { options, runOnce } = syncOver({ answers: new Error('401 from the provider'), now: LATE });

    await expect(runOnce()).rejects.toThrow('401 from the provider');
    expect(options.writer.writeWeekPolls).not.toHaveBeenCalled();
    expect(options.findings.raiseOfProvider).not.toHaveBeenCalled();
  });

  it('raises POLL_MISSING on the week and its event, and derives its tiebreaker games again, when no poll is published within a day of its first game', async () => {
    const { options, runOnce } = syncOver({ answers: [{ place: WEEK_6, published: false }], now: LATE });

    await runOnce();

    expect(options.findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER, [expect.objectContaining({ kind: ProviderSyncFindingKind.POLL_MISSING, sportEventId: 'event-6', seasonSlotId: 'week-6' })]);
    expect(options.derivations.afterEachWrite).toHaveBeenCalledWith([{ sportEventId: 'event-6', wrote: [EventWrite.POLL_MISSING] }]);
    expect(options.findings.resolveSlotsOfProvider).not.toHaveBeenCalled();
  });

  it('derives a week whose poll it wrote and a week whose poll is missing in one derivation, so no event lock follows the status refresh\'s', async () => {
    const week7: ProviderPlace = { ...WEEK_6, place: 7 };
    const slots = [slot(), slot({ seasonSlotId: 'week-7', slotDefinitionId: 'def-7', key: 'WEEK_7', providerPlace: week7, sportEventId: 'event-7' })];
    const { options, runOnce } = syncOver({ slots, answers: published('11'), now: LATE });

    await runOnce();

    expect(options.derivations.afterEachWrite).toHaveBeenCalledTimes(1);
    expect(options.derivations.afterEachWrite).toHaveBeenCalledWith([
      { sportEventId: 'event-6', wrote: [EventWrite.POLL_WRITTEN] },
      { sportEventId: 'event-7', wrote: [EventWrite.POLL_MISSING] },
    ]);
  });

  it('raises no POLL_MISSING while the week\'s first game is more than a day away, and resolves any it had', async () => {
    const { options, runOnce } = syncOver({ answers: [{ place: WEEK_6, published: false }], now: EARLY });

    await runOnce();

    expect(options.findings.raiseOfProvider).not.toHaveBeenCalled();
    expect(options.findings.resolveSlotsOfProvider).toHaveBeenCalledWith(PROVIDER, { kind: ProviderSyncFindingKind.POLL_MISSING, sportLeagueId: LEAGUE, seasonSlotIds: ['week-6'] });
  });

  it('resolves POLL_MISSING for a week that has started without its poll, and asks for it no more', async () => {
    const { options, runOnce } = syncOver({ slots: [slot({ status: SeasonSlotStatus.IN_PROGRESS })], now: LATE });

    await runOnce();

    expect(options.schedule.listWeekPolls).not.toHaveBeenCalled();
    expect(options.findings.resolveSlotsOfProvider).toHaveBeenCalledWith(PROVIDER, { kind: ProviderSyncFindingKind.POLL_MISSING, sportLeagueId: LEAGUE, seasonSlotIds: ['week-6'] });
  });

  it('asks the waiting weeks one at a time in start order and no further than the first with no poll published, so a later week is not asked', async () => {
    const week = (place: number, day: string) => slot({ seasonSlotId: `week-${String(place)}`, sportEventId: `event-${String(place)}`, providerPlace: { ...WEEK_6, place }, startsAt: new Date(`${day}T16:00:00Z`) });
    const { options, written, runOnce } = syncOver({ slots: [week(8, '2026-10-17'), week(6, '2026-10-03'), week(7, '2026-10-10')], answers: published('11') });

    await runOnce();

    expect(jest.mocked(options.schedule.listWeekPolls).mock.calls.map((call) => call[3])).toEqual([[WEEK_6], [{ ...WEEK_6, place: 7 }]]);
    expect(written.map((poll) => poll.seasonSlotId)).toEqual(['week-6']);
  });

  it('asks on past a week whose poll is already missing, so a poll the vendor skipped holds back none after it, and raises POLL_MISSING on that week only', async () => {
    const week = (place: number, day: string) => slot({ seasonSlotId: `week-${String(place)}`, sportEventId: `event-${String(place)}`, providerPlace: { ...WEEK_6, place }, startsAt: new Date(`${day}T16:00:00Z`) });
    const poll = (place: number): ProviderWeekPoll => ({ place: { ...WEEK_6, place }, published: true, ranks: [{ externalId: '11', rank: 1 }] });
    const { options, written, runOnce } = syncOver({ slots: [week(6, '2026-10-03'), week(7, '2026-10-10')], answers: [poll(7)], now: LATE });

    await runOnce();

    expect(written.map((each) => each.seasonSlotId)).toEqual(['week-7']);
    expect(options.findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER, [expect.objectContaining({ kind: ProviderSyncFindingKind.POLL_MISSING, seasonSlotId: 'week-6' })]);
  });

  it('asks and writes every waiting week in one run while each answers a published poll, as a loaded document does', async () => {
    const week = (place: number, day: string) => slot({ seasonSlotId: `week-${String(place)}`, sportEventId: `event-${String(place)}`, providerPlace: { ...WEEK_6, place }, startsAt: new Date(`${day}T16:00:00Z`) });
    const poll = (place: number): ProviderWeekPoll => ({ place: { ...WEEK_6, place }, published: true, ranks: [{ externalId: '11', rank: 1 }] });
    const { written, runOnce } = syncOver({ slots: [week(6, '2026-10-03'), week(7, '2026-10-10')], answers: [poll(6), poll(7)] });

    await runOnce();

    expect(written.map((each) => each.seasonSlotId)).toEqual(['week-6', 'week-7']);
  });

  it('asks and writes the poll of a week whose event this run makes, before its games are placed, as a provider that syncs only on load needs, and raises no POLL_MISSING for a week whose games are not placed', async () => {
    const { written, runOnce } = syncOver({ slots: [slot({ sportEventId: null, datedByGames: false })], answers: published('11') });

    await runOnce();

    expect(written.map((poll) => poll.seasonSlotId)).toEqual(['week-6']);
  });

  it('raises no POLL_MISSING for a week with no event or no placed games, however near its slot starts', async () => {
    const { options, runOnce } = syncOver({ slots: [slot({ sportEventId: null, datedByGames: false })], answers: [{ place: WEEK_6, published: false }], now: LATE });

    await runOnce();

    expect(options.findings.raiseOfProvider).not.toHaveBeenCalled();
  });

  it('reads nothing more for a league whose provider league ranks no poll', async () => {
    const { options, runOnce } = syncOver({ pollRankCount: null });

    expect(await runOnce()).toEqual({ rows: [] });
    expect(options.seasons.findSyncSlots).not.toHaveBeenCalled();
    expect(options.schedule.listWeekPolls).not.toHaveBeenCalled();
  });

  describe('a week whose poll a root admin filled (#3898)', () => {
    const fill = (): StandingAdminOverride => standingOverrideOn('week-6', { id: 'fill-6', subjectId: 'week-6', kind: AdminOverrideKind.FILL, ...factAt(AdminOverrideFact.WEEK_POLL, { seasonSlotId: 'week-6' }) });
    const filledRanks = [{ participantId: 'participant-11', rank: 1 }, { participantId: 'participant-12', rank: 2 }];

    it('closes the fill when the feed\'s poll agrees, writing no rank row and raising no flag', async () => {
      const { options, written, runOnce } = syncOver({ answers: published('11', '12'), fills: [{ override: fill(), ranks: filledRanks }] });

      await runOnce();

      expect(written).toEqual([]);
      expect(options.writer.writeWeekPolls).toHaveBeenCalledWith([], { at: EARLY, effects: [expect.objectContaining({ overrideId: 'fill-6', effect: 'CLOSE' })] });
      expect(options.findings.resolveOfClosedOverrides).toHaveBeenCalledWith(['fill-6']);
      expect(options.findings.raiseOverrideFlags).not.toHaveBeenCalled();
    });

    it('keeps the fill against a feed poll that differs: nothing is written and the feed-disagrees flag is raised', async () => {
      const { options, written, runOnce } = syncOver({ answers: published('12', '11'), fills: [{ override: fill(), ranks: filledRanks }] });

      const { rows } = await runOnce();

      expect(written).toEqual([]);
      expect(options.writer.writeWeekPolls).not.toHaveBeenCalled();
      expect(options.findings.raiseOverrideFlags).toHaveBeenCalledWith({ sportLeagueId: LEAGUE, sportEventId: null, flags: [{ overrideId: 'fill-6', flag: AutoWriteFlag.FEED_DISAGREES }] });
      expect(options.findings.resolveOfClosedOverrides).not.toHaveBeenCalled();
      expect(rows).toHaveLength(1);
    });

    it('raises no POLL_MISSING for a filled week whose feed has not published, though its first game is within a day', async () => {
      const { options, runOnce } = syncOver({ now: LATE, fills: [{ override: fill(), ranks: filledRanks }] });

      await runOnce();

      expect(options.findings.raiseOfProvider).not.toHaveBeenCalledWith(PROVIDER, expect.arrayContaining([expect.objectContaining({ kind: ProviderSyncFindingKind.POLL_MISSING })]));
      expect(options.writer.writeWeekPolls).not.toHaveBeenCalled();
    });
  });
});


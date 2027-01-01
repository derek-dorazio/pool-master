/**
 * A postseason's Season bracket seats (#2182): a root admin's choices and a root admin's load of the
 * provider's seeds through the one writer, a field sync that seats no team, the empty-seat and
 * unreadable-seat findings that follow, and the refusals.
 */
import { recordingDerivations } from '../../support/event-derivations';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { expect, jest } from '@jest/globals';
import { buildSportEventParticipant } from '../../factories';
import type { BracketSeatTeam, SeasonSeatGroup, PlayInMatchAdvances, SeasonSeedGroup, SeasonSeedGroupName } from '@poolmaster/shared/db';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import type { BracketMatchHolder, SeasonSlotBracketSeats } from '../../../packages/core-api/src/modules/events/season-slot-seats-reader';
import {
  BackgroundJobType,
  CompetitionFieldSource,
  MatchStatus,
  PlayInLinkTargetKind,
  PlayInOutcome,
  ProviderCode,
  ProviderPlayoffSeeds,
  type ProviderRowRef,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SlotKind,
  SlotPairing,
  SportEventParticipantStatus,
  SportEventStatus,
  type BracketSeat,
  type PlayInLink,
  type ProviderSyncFindingRaise,
  type SportEvent,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import { BracketSeatService } from '../../../packages/core-api/src/modules/events/bracket-seat-service';
import type { PlayInLinkInput } from '../../../packages/core-api/src/modules/events/play-in-links';
import { calledVia, viaAdmin, viaJobHandler, type TestEntryPoints } from '../../support/in-memory-background-jobs';
import { routeUnitOfWorkOverADouble } from '../../support/unit-of-work';
import { testDomainEvents } from '../../support/domain-events';
import { inUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

const EVENT_ID = 'event-1';
const LEAGUE_ID = 'league-1';

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number, startingSideNumber: number, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId, teamSetAt: null };
}

/** A league-wide four-team playoff: 1 v 4 and 2 v 3 in the semifinal, the winners in the final. */
function playoff(seats: BracketSeat[], fieldSource: CompetitionFieldSource = CompetitionFieldSource.FEED): EventBracketSeats {
  return {
    rounds: [
      { roundNumber: 1, seasonSlotId: 'SF', kindDefinition: kindDefinitionOf(SlotKind.SEMIFINAL), pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: 'F', kindDefinition: kindDefinitionOf(SlotKind.FINAL), pairing: SlotPairing.FIXED },
    ],
    seats,
    seedGroups: [{ id: 'LEAGUE', name: 'League', conferenceId: null }],
    fieldSource,
    playInLinks: [],
  };
}

const EMPTY = [seat('SF', 'LEAGUE', 1, 1, 1), seat('SF', 'LEAGUE', 4, 1, 2), seat('SF', 'LEAGUE', 2, 2, 1), seat('SF', 'LEAGUE', 3, 2, 2)];
const ACTIVE = SportEventParticipantStatus.ACTIVE;
const FIELD: FieldRow[] = ['a', 'b', 'c', 'd'].map((team) => ({ id: `row-${team}`, participantId: team, status: ACTIVE }));

type FieldRow = { id: string; participantId: string; status: SportEventParticipantStatus; seedNumber?: number | null };

const TEAMS = ['a', 'b', 'c', 'd'].map((team) => ({ participantId: team, name: team.toUpperCase(), conferenceId: 'conf-all', feedId: `feed-${team}` }));

/** A seed group as the Season route reads it: its code is its id here, named per Season only when asked. */
function seasonGroup(id: string, name: string, conferenceId: string | null, named: { namedPerSeason: boolean; seasonName: string | null } = { namedPerSeason: false, seasonName: null }): SeasonSeedGroup {
  return { id, code: id, name, conferenceId, ...named };
}

/** Season slot SF's seats as the Season route reads them, with the event playing it, if any. */
function season(
  seats: BracketSeat[],
  event: SeasonSlotBracketSeats['event'],
  provider: Pick<SeasonSlotBracketSeats, 'providerSeeds' | 'providerSeasonId'> = { providerSeeds: ProviderPlayoffSeeds.NOT_SENT, providerSeasonId: '2025' },
): SeasonSlotBracketSeats {
  return { seasonSlotId: 'SF', sportLeagueId: LEAGUE_ID, slotKind: SlotKind.SEMIFINAL, slotKinds: new Map([['SF', SlotKind.SEMIFINAL]]), playInLinks: [], event, sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seats, seedGroups: [seasonGroup('LEAGUE', 'League', null)], teams: TEAMS, seasonGroupSeatIds: new Set(), provider: { id: 'provider', code: ProviderCode.BALLDONTLIE }, providerGroupValues: new Map(), providerGroupValuesOfOtherCompetitions: new Set(), ...provider };
}

const SENT = { providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2025' };

/**
 * How the app calls the seat service (#3414): a root admin sets seats, seed groups and
 * play-in links through the admin routes; the provider game slate's sync job follows a loaded bracket.
 */
const SEAT_ENTRIES: TestEntryPoints<BracketSeatService> = {
  setSeasonSlotSeats: viaAdmin(),
  setSeasonSeedGroupNames: viaAdmin(),
  loadProviderSeeds: viaAdmin(),
  setPlayInLinks: viaAdmin(),
  followLoadedBracket: viaJobHandler,
};

function harness(options: {
  seats: EventBracketSeats | null;
  field?: readonly FieldRow[];
  holders?: readonly BracketMatchHolder[];
  season?: SeasonSlotBracketSeats;
  /** The slot as a second read finds it, after the provider's seeds were read; the first read's otherwise. */
  seasonOnRead?: SeasonSlotBracketSeats;
  providerSeeds?: readonly { externalId: string; seed: number; groupValue: string | null }[];
  matches?: readonly SportEventRoundMatchResults[];
  /** How many standing picks the re-pointed seats hold; none unless given. */
  picksOnRefedSeats?: number;
}) {
  /** The seats each link correction asked to have their picks voided. */
  const voidedSeats: string[][] = [];
  const derivations = recordingDerivations();
  const linkWrites: [{ seasonSlotId: string; sportLeagueSeasonCompetitionId: string }, PlayInLink[], PlayInMatchAdvances[]][] = [];
  /** The events given a new schedule version, each write's in order. */
  const raisedSchedules: string[][] = [];
  const nameWrites: [{ sportLeagueSeasonCompetitionId: string; sportLeagueCompetitionId: string }, SeasonSeedGroupName[]][] = [];
  const providerReads: [string, string][] = [];
  /** Whether a unit of work was open at each provider read and each seat write, in order (#3005). */
  const inUnit: string[] = [];
  let slotReads = 0;
  const written: BracketSeatTeam[][] = [];
  const groupWrites: SeasonSeatGroup[][] = [];
  /** The jobs each seat or link write carried, by type, in order (#3896). */
  const writtenJobs: BackgroundJobType[][] = [];
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: { kind: string }[] = [];
  const valuesResolved: { kind: string; sportLeagueId: string; provider: ProviderRowRef; exceptProviderValues: readonly string[] }[] = [];
  /** Each time the field was set to the seats: the event and the teams seated, in order. */
  const followed: [string, string[], string[] | null][] = [];
  /** The field reads and field follows, in the order they ran. */
  const reads: string[] = [];
  const event = { id: EVENT_ID, sportLeagueId: LEAGUE_ID, status: SportEventStatus.DRAFT } as SportEvent;
  const service = calledVia(new BracketSeatService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    eventSeats: { findForEvent: () => Promise.resolve(options.seats) },
    slotSeats: {
      findForSeasonSlot: (seasonSlotId) => {
        slotReads += 1;
        const found = slotReads > 1 && options.seasonOnRead !== undefined ? options.seasonOnRead : options.season;
        return Promise.resolve(found?.seasonSlotId === seasonSlotId ? found : null);
      },
      findMatchHolders: (seasonId, seasonSlotIds, mappingId) => Promise.resolve((options.holders ?? []).filter((holder) => seasonId === 'season' && mappingId === 'mapping' && seasonSlotIds.includes(holder.seasonSlotId))),
    },
    seats: {
      isEventSeatsFed: () => Promise.resolve(options.seats?.fieldSource === CompetitionFieldSource.SEATS),
      setTeams: (teams, groups, jobs) => {
        writtenJobs.push(jobs.map((job) => job.type));
        inUnit.push(`write ${String(inUnitOfWork())}`);
        written.push([...teams]);
        if (groups.length > 0) groupWrites.push([...groups]);
        return Promise.resolve();
      },
      setSeasonSeedGroupNames: (target, names) => {
        nameWrites.push([target, [...names]]);
        return Promise.resolve();
      },
      setPlayInLinks: (target, links, jobs) => {
        writtenJobs.push(jobs.map((job) => job.type));
        linkWrites.push([target, [...links], []]);
        return Promise.resolve();
      },
    },
    // The matches a link write re-applies to, beside the links it follows.
    slotPlayWriter: {
      setPlayInAdvances: (advances) => {
        linkWrites.at(-1)?.[2].push(...advances);
        return Promise.resolve();
      },
    },
    seatPickVoids: {
      voidPicksOfSeats: (seatIds) => {
        voidedSeats.push([...seatIds]);
        return Promise.resolve(options.picksOnRefedSeats ?? 0);
      },
    },
    eventGames: { slotShapes: (_eventIds, seasonSlotIds) => Promise.resolve((options.matches ?? []).filter((match) => seasonSlotIds.includes(match.slot.seasonSlotId))) },
    field: { hasField: () => {
      reads.push('field');
      return Promise.resolve((options.field ?? FIELD).length > 0);
    }, findBySportEvent: jest.fn(() => {
      reads.push('field');
      return Promise.resolve((options.field ?? FIELD).map((row) => buildSportEventParticipant({
        id: row.id, participantId: row.participantId, status: row.status, sportEventId: EVENT_ID, ...(row.seedNumber == null ? {} : { seedNumber: row.seedNumber }),
      })));
    }) },
    fieldWriter: {
      followSeats: (sportEventId, teams, removable) => {
        reads.push('follow');
        const sorted = (each: ReadonlySet<string>) => [...each].sort((one, other) => one.localeCompare(other));
        followed.push([sportEventId, sorted(teams), removable === undefined ? null : sorted(removable)]);
        return Promise.resolve({ added: 0, removed: 0, kept: 0 });
      },
    },
    findings: {
      raise: (raises) => {
        raised.push(...raises);
        return Promise.resolve();
      },
      resolveOfEvent: (subject) => {
        resolved.push(subject);
        return Promise.resolve(1);
      },
      resolveCompetitionValuesExceptOfProvider: (subject) => {
        valuesResolved.push(subject);
        return Promise.resolve(0);
      },
    },
    derivations,
    domainEvents: testDomainEvents(),
    ...UNCONTENDED_EVENT_ROWS,
    sportEvents: {
      findIdsPlayingIn: (sportLeagueSeasonCompetitionId) => Promise.resolve(sportLeagueSeasonCompetitionId === 'season-competition' ? ['event-a', 'event-b'] : []),
      markScheduleChanged: (ids) => { if (ids.length > 0) raisedSchedules.push([...ids]); return Promise.resolve(); },
    },
    unitOfWork: routeUnitOfWorkOverADouble(),
    providerSeeds: {
      listPlayoffSeeds: (sportLeagueId, providerSeasonId) => {
        inUnit.push(`read ${String(inUnitOfWork())}`);
        providerReads.push([sportLeagueId, providerSeasonId]);
        return Promise.resolve([...(options.providerSeeds ?? [])]);
      },
    },
  }), SEAT_ENTRIES);
  return { service, event, written, groupWrites, writtenJobs, raised, resolved, valuesResolved, providerReads, inUnit, nameWrites, raisedSchedules, followed, reads, linkWrites, voidedSeats, derivations };
}

describe('BracketSeatService', () => {
  it('answers the teams holding each match of the asked slots, by their feed ids at the league\'s provider, for the events sync to place a series by', async () => {
    const holders = [{ seasonSlotId: 'slot-1', teamFeedIds: ['1', '8'] as const }, { seasonSlotId: 'slot-9', teamFeedIds: ['2', '7'] as const }];
    const { service } = harness({ seats: null, holders });

    await expect(service.matchHolders('season', ['slot-1'], 'mapping')).resolves.toEqual([holders[0]]);
  });

  it('raises one BRACKET_SEATS_EMPTY warning while the field is known and seats the feed does not seed are empty', async () => {
    const { service, event, raised } = harness({ seats: playoff(EMPTY) });

    const built = await service.seatedBracket(event, new Set());

    expect(built.kind).toBe('SEATED');
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, sportLeagueId: LEAGUE_ID, sportEventId: EVENT_ID,
      severity: ProviderSyncFindingSeverity.WARNING, providerId: null, providerValue: null, providerValueName: null,
    }]);
  });

  it('resolves the empty-seat warning once every seat holds a team, and raises nothing before the field is known', async () => {
    const full = harness({ seats: playoff(EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }))) });
    await full.service.seatedBracket(full.event, new Set());
    expect(full.raised).toEqual([]);
    expect(full.resolved.map((subject) => subject.kind)).toContain(ProviderSyncFindingKind.BRACKET_SEATS_EMPTY);

    const noField = harness({ seats: playoff(EMPTY), field: [] });
    await noField.service.seatedBracket(noField.event, new Set());
    expect(noField.raised).toEqual([]);
  });

  it('has a seats-fed field follow its seats again once the seated bracket loads, so one sync settles it, and a fed field never', async () => {
    const full = EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }));
    const seatsFed = harness({ seats: playoff(full, CompetitionFieldSource.SEATS) });
    const built = await seatsFed.service.seatedBracket(seatsFed.event, new Set());
    if (built.kind !== 'SEATED') throw new Error('Expected a seated bracket');
    seatsFed.followed.length = 0;

    await seatsFed.service.followLoadedBracket(EVENT_ID, built);

    expect(seatsFed.followed).toEqual([[EVENT_ID, ['a', 'b', 'c', 'd'], null]]);

    const fed = harness({ seats: playoff(full) });
    const fedBuilt = await fed.service.seatedBracket(fed.event, new Set());
    if (fedBuilt.kind !== 'SEATED') throw new Error('Expected a seated bracket');
    fed.followed.length = 0;
    await fed.service.followLoadedBracket(EVENT_ID, fedBuilt);
    expect(fed.followed).toEqual([]);
  });

  it('raises a BRACKET_SEATS_UNREADABLE error and loads no bracket when the seats fit no round', async () => {
    const { service, event, raised } = harness({ seats: playoff([...EMPTY, seat('SF', 'LEAGUE', 5, 3, 1)]) });

    const built = await service.seatedBracket(event, new Set());

    expect(built.kind).toBe('UNREADABLE');
    expect(raised.map((each) => [each.kind, each.severity])).toContainEqual([ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, ProviderSyncFindingSeverity.ERROR]);
  });

  it('raises a THIRD_PLACE_SOURCE_MISMATCH error, not the seats error, and loads no bracket when a third-place round follows no pair of semifinals', async () => {
    const seats = playoff([seat('QF', 'LEAGUE', 1, 1, 1), seat('QF', 'LEAGUE', 4, 1, 2), seat('QF', 'LEAGUE', 2, 2, 1), seat('QF', 'LEAGUE', 3, 2, 2)]);
    seats.rounds = [
      { roundNumber: 1, seasonSlotId: 'QF', kindDefinition: kindDefinitionOf(SlotKind.QUARTERFINAL), pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: '3P', kindDefinition: kindDefinitionOf(SlotKind.THIRD_PLACE), pairing: SlotPairing.FIXED },
      { roundNumber: 3, seasonSlotId: 'F', kindDefinition: kindDefinitionOf(SlotKind.FINAL), pairing: SlotPairing.FIXED },
    ];
    const { service, event, raised } = harness({ seats });

    const built = await service.seatedBracket(event, new Set());

    expect(built.kind).toBe('UNREADABLE');
    expect(raised.map((each) => [each.kind, each.severity])).toContainEqual([ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH, ProviderSyncFindingSeverity.ERROR]);
    expect(raised.map((each) => each.kind)).not.toContain(ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE);
  });

  it('clears both the seats error and the third-place finding once the seats load', async () => {
    const { service, event, resolved } = harness({ seats: playoff(EMPTY) });

    expect((await service.seatedBracket(event, new Set())).kind).toBe('SEATED');
    expect(resolved.map((subject) => subject.kind)).toEqual(expect.arrayContaining([ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH]));
  });

  it('reads none for an event whose slots have no seats', async () => {
    const { service, event } = harness({ seats: null });

    expect(await service.seatedBracket(event, new Set())).toEqual({ kind: 'NONE' });
  });

  it('sets each seat whose team changes at the time a past bracket was announced, and leaves a seat given its own team again unwritten, so it keeps its time', async () => {
    const announced = new Date('2025-12-07T17:00:00Z');
    const held = EMPTY.map((each) => (each.seatId === 'SF-LEAGUE-1' ? { ...each, participantId: 'a', teamSetAt: announced } : each));
    const { service, written } = harness({ seats: null, season: season(held, null) });

    await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }, { seatId: 'SF-LEAGUE-4', participantId: 'd', seedGroupId: null }], 'admin-1', announced);

    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-4', participantId: 'd', teamSetAt: announced }]]);
  });

  it('refuses a stated announcement in the future with a 422, writing no seat, since it would hold back every game until then', async () => {
    const { service, written } = harness({ seats: null, season: season(EMPTY, null) });

    await expect(service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1', new Date(Date.now() + 60_000)))
      .rejects.toMatchObject({ code: 'BRACKET_SEATS_SET_IN_FUTURE', statusCode: 422 });
    expect(written).toEqual([]);
  });

  it('empties a seat with no time, so a side built from it later has none', async () => {
    const held = EMPTY.map((each) => (each.seatId === 'SF-LEAGUE-1' ? { ...each, participantId: 'a', teamSetAt: new Date('2025-12-07T17:00:00Z') } : each));
    const { service, written } = harness({ seats: null, season: season(held, null) });

    await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: null, seedGroupId: null }], 'admin-1');

    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-1', participantId: null, teamSetAt: null }]]);
  });

  it('offers every Season team on each seat of a slot whose postseason has no event yet, and writes a root admin\'s seats with no finding', async () => {
    const { service, written, writtenJobs, raised, resolved } = harness({ seats: null, season: season(EMPTY, null) });

    expect(await service.seasonSlotSeats('SF')).toEqual({
      seasonSlotId: 'SF',
      editable: true,
      namesEditable: true,
      sportEventId: null,
      groups: [{ id: 'LEAGUE', code: 'LEAGUE', name: 'League', conferenceId: null, namedPerSeason: false, seasonName: null }],
      teams: TEAMS.map((team) => ({ participantId: team.participantId, name: team.name })),
      seats: [1, 2, 3, 4].map((seed) => ({ id: `SF-LEAGUE-${String(seed)}`, seedGroupId: 'LEAGUE', groupSetPerSeason: false, seed, matchNumber: seed === 1 || seed === 4 ? 1 : 2, startingSideNumber: seed <= 2 ? 1 : 2, participantId: null,
        // A league-wide group's seat, every seat empty: each offers every Season team (#3295).
        choices: TEAMS.map((team) => ({ participantId: team.participantId, name: team.name })), groupChoices: [] })),
      playInLinks: [],
      providerSeeds: ProviderPlayoffSeeds.NOT_SENT,
    });

    const slot = await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1');

    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-1', participantId: 'a', teamSetAt: expect.any(Date) }]]);
    // Changed seats are what an offer's bracket checks read: the event pages' clear rides with them (#3896).
    expect(writtenJobs).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);
    expect(slot.seats.find((each) => each.id === 'SF-LEAGUE-1')?.participantId).toBe('a');
    expect([...raised, ...resolved]).toEqual([]);
  });

  it('puts a seats-fed draft\'s seated teams on its field when a seat is written, and lets only the teams the write unseated leave, before the empty-seat check reads the field', async () => {
    const before = [seat('SF', 'LEAGUE', 1, 1, 1, 'b'), seat('SF', 'LEAGUE', 4, 1, 2), seat('SF', 'LEAGUE', 2, 2, 1, 'c'), seat('SF', 'LEAGUE', 3, 2, 2, 'd')];
    const after = [seat('SF', 'LEAGUE', 1, 1, 1, 'a'), seat('SF', 'LEAGUE', 4, 1, 2), seat('SF', 'LEAGUE', 2, 2, 1, 'c'), seat('SF', 'LEAGUE', 3, 2, 2, 'd')];
    const { service, followed, reads } = harness({ seats: playoff(after, CompetitionFieldSource.SEATS), season: season(before, { id: EVENT_ID, isDraft: true }) });

    await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1');

    expect(followed).toEqual([[EVENT_ID, ['a', 'c', 'd'], ['b']]]);
    expect(reads).toEqual(['follow', 'field']);
  });

  it('adds a feed-fed draft\'s seated teams to its field on a seat write and on the field sync, taking none of the feed\'s teams off, so a team on a bye is on the field before its first game', async () => {
    const seated = EMPTY.map((each) => (each.seatId === 'SF-LEAGUE-1' ? { ...each, participantId: 'a' } : each));
    const { service, followed } = harness({ seats: playoff(seated), season: season(EMPTY, { id: EVENT_ID, isDraft: true }) });

    await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1');
    await service.seatedBracket({ id: EVENT_ID, sportLeagueId: LEAGUE_ID }, new Set());

    expect(followed).toEqual([[EVENT_ID, ['a'], []], [EVENT_ID, ['a'], []]]);
  });

  it('writes only seats while no event plays the slot, so the events sync gives the event its seated teams later', async () => {
    const { service, followed, written } = harness({ seats: playoff(EMPTY, CompetitionFieldSource.SEATS), season: season(EMPTY, null) });

    await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1');

    expect(written).toHaveLength(1);
    expect(followed).toEqual([]);
  });

  it('sets a seats-fed draft\'s field to its seated teams on the field sync before it builds the bracket, so an event made after its seats takes them', async () => {
    const seated = EMPTY.map((each, index) => ({ ...each, participantId: ['a', 'd', 'b', 'c'][index] }));
    const { service, followed, reads } = harness({ seats: playoff(seated, CompetitionFieldSource.SEATS) });

    const built = await service.seatedBracket({ id: EVENT_ID, sportLeagueId: LEAGUE_ID }, new Set());

    expect(built.kind).toBe('SEATED');
    expect(followed).toEqual([[EVENT_ID, ['a', 'b', 'c', 'd'], null]]);
    expect(reads).toEqual(['follow', 'field']);
  });

  it('offers every Season team for any seat, and refuses a team from another conference for a conference\'s seat, or a team outside the Season', async () => {
    const conferenceSeats = [seat('SF', 'EAST', 1, 1, 1), seat('SF', 'WEST', 1, 2, 1)];
    const data = {
      ...season(conferenceSeats, null),
      seedGroups: [seasonGroup('EAST', 'East', 'conf-east'), seasonGroup('WEST', 'West', 'conf-west')],
      teams: [{ participantId: 'a', name: 'A', conferenceId: 'conf-east', feedId: null }, { participantId: 'b', name: 'B', conferenceId: 'conf-west', feedId: null }],
    };
    const { service, written } = harness({ seats: null, season: data });

    // The picker offers every Season team; the server holds a conference seat to its conference.
    expect((await service.seasonSlotSeats('SF')).teams.map((team) => team.participantId)).toEqual(['a', 'b']);
    await expect(service.setSeasonSlotSeats('SF', [{ seatId: 'SF-EAST-1', participantId: 'b', seedGroupId: null }], 'admin-1')).rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_NOT_IN_GROUP', statusCode: 422 });
    await expect(service.setSeasonSlotSeats('SF', [{ seatId: 'SF-EAST-1', participantId: 'z', seedGroupId: null }], 'admin-1')).rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_NOT_IN_SEASON', statusCode: 422 });
    expect(written).toEqual([]);
  });

  it('writes only the seats of a root admin\'s Season seats on a draft\'s slot, no field row, and resolves the warning once none is empty', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => (each.seed === 3 ? each : { ...each, participantId: FIELD[index].participantId }));
    const filled = EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }));
    const { service, written, resolved } = harness({ seats: playoff(filled), season: season(held, { id: EVENT_ID, isDraft: true }) });

    const slot = await service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-3', participantId: 'd', seedGroupId: null }], 'admin-1');

    // The seat is the seed's one home: the field reads it from there, so the write is the seat's alone.
    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-3', participantId: 'd', teamSetAt: expect.any(Date) }]]);
    expect(slot.seats.find((each) => each.id === 'SF-LEAGUE-3')?.participantId).toBe('d');
    expect(resolved.map((subject) => subject.kind)).toEqual([ProviderSyncFindingKind.BRACKET_SEATS_EMPTY]);
  });

  it('seats no team on a field sync, whatever seeds the field rows hold, and leaves the empty seats to a root admin', async () => {
    const field = FIELD.map((row, index) => ({ ...row, seedNumber: index + 1 }));
    const { service, event, written, raised } = harness({ seats: playoff(EMPTY), field });

    const built = await service.seatedBracket(event, new Set());

    expect(written).toEqual([]);
    if (built.kind !== 'SEATED') throw new Error('Expected a seated bracket');
    expect(built.bracket.flatMap((match) => match.sides.map((side) => side.sportEventParticipantId))).toEqual([null, null, null, null, null, null]);
    expect(raised.map((each) => each.kind)).toEqual([ProviderSyncFindingKind.BRACKET_SEATS_EMPTY]);
  });

  it('writes nothing on a sync of a seated field, whose rows read their seeds from the seats', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }));
    const { service, event, written } = harness({ seats: playoff(held) });

    expect((await service.seatedBracket(event, new Set())).kind).toBe('SEATED');
    expect(written).toEqual([]);
  });

  it('refuses Season seats once the slot\'s event is released, for an unknown slot, a seat of another slot and a team that would hold two seats, writing nothing', async () => {
    const released = harness({ seats: playoff(EMPTY), season: season(EMPTY, { id: EVENT_ID, isDraft: false }) });
    expect((await released.service.seasonSlotSeats('SF')).editable).toBe(false);
    await expect(released.service.setSeasonSlotSeats('SF', [{ seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1'))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_BRACKET_LOCKED', statusCode: 409 });

    const missing = harness({ seats: null });
    await expect(missing.service.seasonSlotSeats('QF')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });

    const open = harness({ seats: null, season: season([...EMPTY, seat('F', 'LEAGUE', 1, 1, 1)], null) });
    await expect(open.service.setSeasonSlotSeats('SF', [{ seatId: 'F-LEAGUE-1', participantId: 'a', seedGroupId: null }], 'admin-1'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_NOT_IN_SLOT', statusCode: 422 });
    await expect(open.service.setSeasonSlotSeats('SF', [
      { seatId: 'SF-LEAGUE-1', participantId: 'a', seedGroupId: null }, { seatId: 'SF-LEAGUE-2', participantId: 'a', seedGroupId: null },
    ], 'admin-1')).rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_TAKEN', statusCode: 422 });
    expect([...released.written, ...open.written]).toEqual([]);
  });

  it('loads the provider\'s seeds into the slot\'s seats with one read of the provider, through the same write, and answers the seats for review', async () => {
    const providerSeeds = [{ externalId: 'feed-a', seed: 1, groupValue: null }, { externalId: 'feed-d', seed: 4, groupValue: null }, { externalId: 'feed-unknown', seed: 2, groupValue: null }];
    const { service, written, providerReads } = harness({ seats: null, season: season(EMPTY, null, SENT), providerSeeds });

    const slot = await service.loadProviderSeeds('SF', 'admin-1');

    expect(providerReads).toEqual([[LEAGUE_ID, '2025']]);
    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-1', participantId: 'a', teamSetAt: expect.any(Date) }, { seatId: 'SF-LEAGUE-4', participantId: 'd', teamSetAt: expect.any(Date) }]]);
    expect(slot.providerSeeds).toBe(ProviderPlayoffSeeds.SENT);
    expect(slot.seats.map((each) => each.participantId)).toEqual(['a', null, null, 'd']);
  });

  it('reads the provider\'s seeds with no unit of work open, then writes the seats inside one (#3005)', async () => {
    const { service, inUnit } = harness({ seats: null, season: season(EMPTY, null, SENT), providerSeeds: [{ externalId: 'feed-a', seed: 1, groupValue: null }] });

    await service.loadProviderSeeds('SF', 'admin-1');

    expect(inUnit).toEqual(['read false', 'write true']);
  });

  it('answers 503 BUSY_TRY_AGAIN and writes nothing when the slot\'s provider Season changed while its seeds were read', async () => {
    const { service, written } = harness({ seats: null, season: season(EMPTY, null, SENT), seasonOnRead: season(EMPTY, null, { ...SENT, providerSeasonId: '2026' }), providerSeeds: [{ externalId: 'feed-a', seed: 1, groupValue: null }] });

    await expect(service.loadProviderSeeds('SF', 'admin-1')).rejects.toMatchObject({ code: 'BUSY_TRY_AGAIN', statusCode: 503 });
    expect(written).toEqual([]);
  });

  it('refuses a load, reading no provider and writing nothing, for a league whose provider sends no seeds, a Season the provider has no id for, and a released slot', async () => {
    const notSent = harness({ seats: null, season: season(EMPTY, null), providerSeeds: [{ externalId: 'feed-a', seed: 1, groupValue: null }] });
    await expect(notSent.service.loadProviderSeeds('SF', 'admin-1')).rejects.toMatchObject({ code: 'PROVIDER_PLAYOFF_SEEDS_NOT_SENT', statusCode: 422 });

    const unmapped = harness({ seats: null, season: season(EMPTY, null, { ...SENT, providerSeasonId: null }) });
    await expect(unmapped.service.loadProviderSeeds('SF', 'admin-1')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_MAPPED', statusCode: 422 });

    const released = harness({ seats: playoff(EMPTY), season: season(EMPTY, { id: EVENT_ID, isDraft: false }, SENT) });
    await expect(released.service.loadProviderSeeds('SF', 'admin-1')).rejects.toMatchObject({ code: 'SPORT_EVENT_BRACKET_LOCKED', statusCode: 409 });

    expect([...notSent.providerReads, ...unmapped.providerReads, ...released.providerReads]).toEqual([]);
    expect([...notSent.written, ...unmapped.written, ...released.written]).toEqual([]);
  });

  describe('a seat whose group the Season sets (10h.3a)', () => {
    /** Group A's winner and runner-up seats, and one third's seat whose group the Season sets. */
    const GROUPS = [seasonGroup('A', 'Group A', null), seasonGroup('B', 'Group B', null)];
    const SEATS = [seat('SF', 'A', 1, 1, 1), seat('SF', 'A', 2, 2, 1), { ...seat('SF', 'A', 3, 1, 2), seatId: 'THIRD', seedGroupId: null }];
    const worldCup = (seats = SEATS): SeasonSlotBracketSeats => ({
      ...season(seats, null, SENT), seedGroups: GROUPS, seasonGroupSeatIds: new Set(['THIRD']), providerGroupValues: new Map([['A', 'A'], ['B', 'B']]),
    });

    it('writes a third\'s group with its team, answers the seat as one whose group the Season sets, and offers every group of the competition', async () => {
      const { service, written, groupWrites } = harness({ seats: null, season: worldCup() });

      const slot = await service.setSeasonSlotSeats('SF', [{ seatId: 'THIRD', participantId: 'c', seedGroupId: 'B' }], 'admin-1');

      expect(written).toEqual([[{ seatId: 'THIRD', participantId: 'c', teamSetAt: expect.any(Date) }]]);
      expect(groupWrites).toEqual([[{ seatId: 'THIRD', seedGroupId: 'B' }]]);
      expect(slot.seats.find((each) => each.id === 'THIRD')).toMatchObject({ seedGroupId: 'B', groupSetPerSeason: true, participantId: 'c' });
      expect(slot.groups.map((group) => group.id)).toEqual(['A', 'B']);
    });

    it('corrects a third\'s group alone, writing no team, and refuses a team without its group with nothing written', async () => {
      const seated = harness({ seats: null, season: worldCup(SEATS.map((each) => (each.seatId === 'THIRD' ? { ...each, seedGroupId: 'B', participantId: 'c' } : each))) });
      await seated.service.setSeasonSlotSeats('SF', [{ seatId: 'THIRD', participantId: 'c', seedGroupId: 'A' }], 'admin-1');
      expect(seated.written).toEqual([[]]);
      expect(seated.groupWrites).toEqual([[{ seatId: 'THIRD', seedGroupId: 'A' }]]);

      const open = harness({ seats: null, season: worldCup() });
      await expect(open.service.setSeasonSlotSeats('SF', [{ seatId: 'THIRD', participantId: 'c', seedGroupId: null }], 'admin-1')).rejects.toMatchObject({ code: 'BRACKET_SEAT_GROUP_REQUIRED', statusCode: 422 });
      expect([...open.written, ...open.groupWrites]).toEqual([]);
    });

    it('loads a seed the feed sends in a group through the group\'s provider mapping row, raises SEED_GROUP_UNMAPPED once for a group value with no row, seating nothing from it, and resolves the provider\'s other values of that kind', async () => {
      const providerSeeds = [
        { externalId: 'feed-a', seed: 1, groupValue: 'A' }, { externalId: 'feed-b', seed: 2, groupValue: 'A' },
        { externalId: 'feed-c', seed: 1, groupValue: 'M' }, { externalId: 'feed-d', seed: 2, groupValue: 'M' },
      ];
      const { service, written, raised, valuesResolved } = harness({ seats: null, season: worldCup(), providerSeeds });

      await service.loadProviderSeeds('SF', 'admin-1');

      expect(valuesResolved).toEqual([{ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, sportLeagueId: LEAGUE_ID, provider: { id: 'provider', code: ProviderCode.BALLDONTLIE }, sportLeagueCompetitionId: 'competition', exceptProviderValues: ['M'] }]);

      expect(written).toEqual([[{ seatId: 'SF-A-1', participantId: 'a', teamSetAt: expect.any(Date) }, { seatId: 'SF-A-2', participantId: 'b', teamSetAt: expect.any(Date) }]]);
      expect(raised).toEqual([{ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: LEAGUE_ID, sportEventId: null, providerId: 'provider', providerValue: 'M', providerValueName: null, sportLeagueCompetitionId: 'competition' }]);
    });

    it('raises nothing for a group value another competition of the league maps, as the provider\'s seeds read is league-wide, and seats nothing from it (#3398)', async () => {
      const providerSeeds = [{ externalId: 'feed-a', seed: 1, groupValue: 'A' }, { externalId: 'feed-c', seed: 1, groupValue: 'M' }];
      const { service, raised, valuesResolved } = harness({ seats: null, season: { ...worldCup(), providerGroupValuesOfOtherCompetitions: new Set(['M']) }, providerSeeds });

      await service.loadProviderSeeds('SF', 'admin-1');

      expect(raised).toEqual([]);
      expect(valuesResolved).toEqual([{ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, sportLeagueId: LEAGUE_ID, provider: { id: 'provider', code: ProviderCode.BALLDONTLIE }, sportLeagueCompetitionId: 'competition', exceptProviderValues: [] }]);
    });
  });

});

describe('a root admin\'s Season seed group names (10h.2f)', () => {
  const named = { namedPerSeason: true, seasonName: null };
  const regions = (): SeasonSlotBracketSeats => ({
    ...season([], null),
    seedGroups: [seasonGroup('REGION_1', 'Region 1', null, named), seasonGroup('REGION_2', 'Region 2', null, { namedPerSeason: true, seasonName: 'Midwest' }), seasonGroup('AFC', 'AFC', null)],
  });

  it('writes each name under the slot\'s Season competition, a null clearing one, and answers every group with its new name, even after release', async () => {
    const { service, nameWrites, raisedSchedules } = harness({ seats: null, season: { ...regions(), event: { id: EVENT_ID, isDraft: false } } });

    const groups = await service.setSeasonSeedGroupNames('SF', [{ seedGroupId: 'REGION_1', name: 'East' }, { seedGroupId: 'REGION_2', name: null }], 'admin-1');

    // Boards show the names, so every event of the Season competition gets a new schedule version (#3914).
    expect(raisedSchedules).toEqual([['event-a', 'event-b']]);
    expect(nameWrites).toEqual([[{ sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition' }, [{ seedGroupId: 'REGION_1', name: 'East' }, { seedGroupId: 'REGION_2', name: null }]]]);
    expect(groups.map((group) => [group.code, group.seasonName])).toEqual([['REGION_1', 'East'], ['REGION_2', null], ['AFC', null]]);
  });

  it('gives no event a new schedule version when every name is sent as the group holds it (#3914)', async () => {
    const { service, nameWrites, raisedSchedules } = harness({ seats: null, season: regions() });

    await service.setSeasonSeedGroupNames('SF', [{ seedGroupId: 'REGION_2', name: 'Midwest' }], 'admin-1');

    expect(nameWrites).toHaveLength(1);
    expect(raisedSchedules).toEqual([]);
  });

  it('refuses, writing nothing, a group whose name holds every Season, a group of another competition, and a group listed twice', async () => {
    const { service, nameWrites } = harness({ seats: null, season: regions() });

    await expect(service.setSeasonSeedGroupNames('SF', [{ seedGroupId: 'AFC', name: 'American' }], 'admin-1')).rejects.toMatchObject({ code: 'SEED_GROUP_NOT_NAMED_PER_SEASON', statusCode: 422 });
    await expect(service.setSeasonSeedGroupNames('SF', [{ seedGroupId: 'ELSEWHERE', name: 'East' }], 'admin-1')).rejects.toMatchObject({ code: 'SEED_GROUP_NOT_IN_COMPETITION', statusCode: 422 });
    await expect(service.setSeasonSeedGroupNames('SF', [{ seedGroupId: 'REGION_1', name: 'East' }, { seedGroupId: 'REGION_1', name: 'West' }], 'admin-1')).rejects.toMatchObject({ code: 'SEED_GROUP_LISTED_TWICE', statusCode: 422 });
    await expect(service.setSeasonSeedGroupNames('NOPE', [{ seedGroupId: 'REGION_1', name: 'East' }], 'admin-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    expect(nameWrites).toEqual([]);
  });

  it('reads every group of the slot\'s competition with its name this Season', async () => {
    const { service } = harness({ seats: null, season: regions() });

    expect((await service.seasonSeedGroups('SF')).map((group) => [group.code, group.namedPerSeason, group.seasonName])).toEqual([['REGION_1', true, null], ['REGION_2', true, 'Midwest'], ['AFC', false, null]]);
  });
});

describe('a root admin\'s Season play-in links (10h.2f.2)', () => {
  // Play-in match 1 (teams e and f) feeds the semifinal's 4 seat, which no team holds.
  const SEATS = [seat('PI', 'LEAGUE', 0, 1, 1, 'e'), seat('PI', 'LEAGUE', 0, 1, 2, 'f'), seat('SF', 'LEAGUE', 1, 1, 1, 'a'), seat('SF', 'LEAGUE', 4, 1, 2), seat('SF', 'LEAGUE', 2, 2, 1, 'b'), seat('SF', 'LEAGUE', 3, 2, 2, 'c')];
  const FOUR_SEAT = 'SF-LEAGUE-4';
  const eventSeats: EventBracketSeats = {
    ...playoff(SEATS, CompetitionFieldSource.SEATS),
    rounds: [{ roundNumber: 1, seasonSlotId: 'PI', kindDefinition: kindDefinitionOf(SlotKind.PLAY_IN), pairing: SlotPairing.FIXED }, ...playoff([]).rounds.map((round) => ({ ...round, roundNumber: round.roundNumber + 1 }))],
  };
  const playInSlot = (event: SeasonSlotBracketSeats['event']): SeasonSlotBracketSeats => ({
    ...season(SEATS, event),
    seasonSlotId: 'PI',
    slotKind: SlotKind.PLAY_IN,
    slotKinds: new Map([['PI', SlotKind.PLAY_IN], ['SF', SlotKind.SEMIFINAL]]),
  });
  const match = (id: string, roundNumber: number, matchNumber: number, status: MatchStatus = MatchStatus.SCHEDULED) => ({ id, roundNumber, matchNumber, status, slot: { seasonSlotId: roundNumber === 1 ? 'PI' : 'SF' } }) as SportEventRoundMatchResults;
  const MATCHES = [match('pi-1', 1, 1), match('sf-1', 2, 1), match('sf-2', 2, 2)];
  const winnerToFourSeat: PlayInLinkInput = { matchNumber: 1, outcome: PlayInOutcome.WINNER, toSeatId: FOUR_SEAT, toMatchNumber: null, toSideNumber: null };
  const link: PlayInLink = { slotId: 'PI', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: FOUR_SEAT } };

  it('writes a draft\'s links with the play-in match\'s winner sent onto the stored match and side its seat starts on, resolves the empty-seat warning the fed seat no longer holds, and answers the links', async () => {
    const { service, linkWrites, writtenJobs, resolved, raised } = harness({ seats: eventSeats, season: playInSlot({ id: EVENT_ID, isDraft: true }), matches: MATCHES });

    const answer = await service.setPlayInLinks('PI', [winnerToFourSeat], 'admin-1');

    expect(linkWrites).toEqual([[
      { seasonSlotId: 'PI', sportLeagueSeasonCompetitionId: 'season-competition' },
      [link],
      [{ sportEventRoundMatchId: 'pi-1', advancesToMatchId: 'sf-1', advancesToSideNumber: 2, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null }],
    ]]);
    expect(resolved).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, sportEventId: EVENT_ID })]);
    expect(raised).toEqual([]);
    expect(answer.playInLinks).toEqual([link]);
    expect(writtenJobs).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);
  });

  it('queues no event pages\' clear when an admin writes the links the slot already has, as no seat\'s team moves (#3896)', async () => {
    const { service, linkWrites, writtenJobs } = harness({ seats: { ...eventSeats, playInLinks: [link] }, season: { ...playInSlot({ id: EVENT_ID, isDraft: true }), playInLinks: [link] }, matches: MATCHES });

    await service.setPlayInLinks('PI', [winnerToFourSeat], 'admin-1');

    expect(linkWrites).toHaveLength(1);
    expect(writtenJobs).toEqual([[]]);
  });

  it('voids the picks on the seat the links re-point, and moves the event\'s results version only when a pick was voided', async () => {
    const outcomes = await Promise.all([0, 2].map(async (picksOnRefedSeats) => {
      const { service, voidedSeats, derivations } = harness({ seats: eventSeats, season: playInSlot({ id: EVENT_ID, isDraft: true }), matches: MATCHES, picksOnRefedSeats });
      await service.setPlayInLinks('PI', [winnerToFourSeat], 'admin-1');
      return { voidedSeats, results: derivations.resultEventIds };
    }));

    expect(outcomes).toEqual([{ voidedSeats: [[FOUR_SEAT]], results: [] }, { voidedSeats: [[FOUR_SEAT]], results: [EVENT_ID] }]);
  });

  it('raises the empty-seat warning again when the links are cleared, since the 4 seat then waits for a team', async () => {
    const { service, raised } = harness({ seats: { ...eventSeats, playInLinks: [link] }, season: { ...playInSlot({ id: EVENT_ID, isDraft: true }), playInLinks: [link] }, matches: MATCHES });

    expect((await service.setPlayInLinks('PI', [], 'admin-1')).playInLinks).toEqual([]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, severity: ProviderSyncFindingSeverity.WARNING })]);
  });

  it('writes only the links, with no advance and no finding, while no event plays the slot', async () => {
    const { service, linkWrites, resolved, raised } = harness({ seats: null, season: playInSlot(null) });

    await service.setPlayInLinks('PI', [winnerToFourSeat], 'admin-1');

    expect(linkWrites).toEqual([[expect.anything(), [link], []]]);
    expect([...resolved, ...raised]).toEqual([]);
  });

  it('refuses, writing nothing, a link with no target, links on a slot that is not a play-in slot, a change to a decided play-in match, and a released bracket with no match for the new target', async () => {
    const refusals: [ReturnType<typeof harness>, string, Promise<unknown>][] = [];
    const attempt = (options: Parameters<typeof harness>[0], slotId: string, inputs: PlayInLinkInput[], code: string) => {
      const run = harness(options);
      refusals.push([run, code, run.service.setPlayInLinks(slotId, inputs, 'admin-1')]);
    };
    attempt({ seats: null, season: playInSlot(null) }, 'PI', [{ ...winnerToFourSeat, toSeatId: null }], 'PLAY_IN_LINK_TARGET_INVALID');
    attempt({ seats: null, season: season(EMPTY, null) }, 'SF', [winnerToFourSeat], 'PLAY_IN_LINK_SLOT_NOT_PLAY_IN');
    attempt({ seats: eventSeats, season: playInSlot({ id: EVENT_ID, isDraft: true }), matches: [match('pi-1', 1, 1, MatchStatus.COMPLETED), ...MATCHES.slice(1)] }, 'PI', [winnerToFourSeat], 'PLAY_IN_DECIDED');
    attempt({ seats: eventSeats, season: playInSlot({ id: EVENT_ID, isDraft: false }), matches: [match('pi-1', 1, 1)] }, 'PI', [winnerToFourSeat], 'SPORT_EVENT_BRACKET_LOCKED');

    for (const [run, code, result] of refusals) {
      await expect(result).rejects.toMatchObject({ code, statusCode: code === 'SPORT_EVENT_BRACKET_LOCKED' ? 409 : 422 });
      expect(run.linkWrites).toEqual([]);
    }
  });
});

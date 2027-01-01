import { expect } from '@jest/globals';
import type { PlayerSetPlacement, PlayerSetRow, ValuedSlot, SportEventSlotTierDefinition } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  duePlayerSetSlots,
  FieldOrderBasis,
  MatchStatus,
  PlatformTierProfileLastTier,
  SeasonSlotStatus,
  SlotKind,
  SportEventStatus,
  TierProfileType,
  ValuationSource,
  type BackgroundJobRequest,
  type PlatformTierProfile,
  type SportEvent,
  type SportEventRoundMatchResults,
  type SportEventTierSlot,
  knockedOutBefore,
} from '@poolmaster/shared/domain';
import { PlayerTierSetService, type PlayerTierSetServiceDeps } from '../../../packages/core-api/src/modules/events/player-tier-set-service';
import type { FinalBoxScoreWaiting } from '../../../packages/core-api/src/modules/ingestion/stats/final-box-score-wait';
import { buildParticipant, buildSportLeague } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import type { FastifyBaseLogger } from 'fastify';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { sportLeagueReadsOf } from '../../support/sport-league-reads';

// The one builder of a league's player tier sets (#2030): which slots it builds, who is in each
// set, and the order and tiers they take. What the writes do in Postgres is asserted in
// player-tier-sets.integration.

const PROFILE: PlatformTierProfile = {
  id: 'profile-stars',
  code: 'CLUTCH_CARD_STARS',
  name: '6 tiers of 5, by rating',
  description: 'Equal groups by player rating.',
  type: TierProfileType.EQUAL_GROUPS,
  tierCount: 2,
  tierSize: 2,
  lastTier: PlatformTierProfileLastTier.ALL_REMAINING,
  lastTierMax: null,
  sources: [FieldOrderBasis.RATING],
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const EVENT = { id: 'event-1', sportLeagueId: 'league-1', status: SportEventStatus.SCHEDULED } as SportEvent;

function slot(id: string, seasonSlotStatus: SeasonSlotStatus, holdsPlayerSet = true): SportEventTierSlot {
  return { id, sportEventId: EVENT.id, seasonSlotId: `season-${id}`, slotDefinitionId: `definition-${id}`, seasonSlotStatus, locksAt: null, holdsTierSet: false, isTierSetSlot: false, holdsPlayerSet, tierSettings: null, salaryCap: null };
}

/** A player of a team, as the event's field holds them. */
function player(participantId: string, team: string): PlayerSetRow {
  return { sportEventParticipantId: `row-${participantId}`, participantId, teamSportEventParticipantId: team };
}

/** A completed match of the slot `slotId` that `winner` won over `loser`. */
/** A completed game of the slot: `winner` won it, so `loser` is out. */
function decided(slotId: string, winner: string, loser: string): SportEventRoundMatchResults {
  return legacyMatch({
    id: `match-${winner}-${loser}`,
    sportEventId: EVENT.id,
    status: MatchStatus.COMPLETED,
    slot: roundSlot(SlotKind.WEEK, { seasonSlotId: `season-${slotId}` }),
    awaySportEventParticipantId: winner,
    homeSportEventParticipantId: loser,
    winnerSide: MatchSide.AWAY,
  });
}

/** A logger that keeps each message it is given, so a test reads what was logged. */
function loggerInto(logged: string[] | undefined): FastifyBaseLogger {
  const logger = fakeLogger();
  const keep = (_context: unknown, message?: unknown) => {
    if (typeof message === 'string') logged?.push(message);
  };
  logger.info.mockImplementation(keep);
  logger.warn.mockImplementation(keep);
  return logger;
}

interface Setup {
  league?: 'missing';
  sources?: PlatformTierProfile['sources'];
  logged?: string[];
  profileId?: string | null;
  slots?: SportEventTierSlot[];
  built?: string[];
  players?: PlayerSetRow[];
  matches?: SportEventRoundMatchResults[];
  ratings?: Record<string, number>;
  writes?: boolean;
  /** What the rated slot still waits on (#2688): none unless a test says so. */
  waiting?: FinalBoxScoreWaiting | null;
  /** When the rated slot's last final box score was scored (#2688). */
  lastFinalBoxScoreAt?: Date | null;
}

const NOW = new Date('2027-01-10T18:00:00.000Z');

function serviceOver(setup: Setup = {}) {
  const written: Array<{ slot: ValuedSlot; tiers: readonly SportEventSlotTierDefinition[]; placements: readonly PlayerSetPlacement[]; jobs: readonly BackgroundJobRequest[] }> = [];
  const domainEvents = new RecordingDomainEvents();
  const deps: PlayerTierSetServiceDeps = {
    now: () => NOW,
    sportLeagues: sportLeagueReadsOf(setup.league === 'missing' ? [] : [buildSportLeague({ id: 'league-1', playerPlatformTierProfileId: setup.profileId === undefined ? PROFILE.id : setup.profileId })]),
    platformTierProfiles: { findById: async (id) => (id === PROFILE.id ? { ...PROFILE, sources: setup.sources ?? PROFILE.sources } : null) },
    // The due slots by the one rule, as the adapter answers them (player-tier-sets.integration).
    sportEvents: { findPlayerSetDue: async (_sportLeagueId, ratedAsOfSeasonSlotId, now) => {
      const slots = setup.slots ?? [slot('wild-card', SeasonSlotStatus.SCHEDULED)];
      return duePlayerSetSlots(EVENT, slots, new Set(setup.built ?? []), ratedAsOfSeasonSlotId, now)
        .map((due) => ({ id: due.id, sportEventId: due.sportEventId, earlierSeasonSlotIds: slots.slice(0, slots.indexOf(due)).map((earlier) => earlier.seasonSlotId) }));
    } },
    playerSets: {
      findActivePlayerRows: async () => setup.players ?? [],
      writeSet: async (input) => {
        written.push(input);
        return setup.writes ?? true;
      },
    },
    eventGames: { knockedOutBefore: async (_sportEventId, earlierSeasonSlotIds) => knockedOutBefore(setup.matches ?? [], earlierSeasonSlotIds) },
    participants: { findByIds: async (ids) => ids.map((id) => buildParticipant({ id, name: `Player ${id}` })) },
    ratings: { findFieldRatings: async () => new Map(Object.entries(setup.ratings ?? {})) },
    finalBoxScores: { waitingOn: async () => setup.waiting ?? null },
    stats: { findLatestFinalBoxScoreAt: async () => setup.lastFinalBoxScoreAt ?? null },
    domainEvents,
    logger: loggerInto(setup.logged),
  };
  return { service: calledVia(new PlayerTierSetService(deps), viaJobHandler), written, domainEvents };
}

/** What a run answers having built these slots' sets, and waiting on nothing. */
const built = (sportEventSlotIds: string[]) => ({ sportEventSlotIds, waiting: null, ratedBeforeFinalBoxScores: false });

describe('PlayerTierSetService.buildDue', () => {
  it('builds the first slot\'s set of a released event: players best-rated first, two to a tier, the last tier taking everyone left', async () => {
    const { service, written } = serviceOver({
      players: [player('a', 'team-1'), player('b', 'team-1'), player('c', 'team-2'), player('d', 'team-2'), player('e', 'team-3')],
      ratings: { a: 10, b: 30, c: 20, d: 50, e: 40 },
    });

    expect(await service.buildDue('league-1', null)).toEqual(built(['wild-card']));
    expect(written[0]?.tiers).toEqual([{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
    expect(written[0]?.placements.map(({ sportEventParticipantId, tierNumber, tierOrderIndex }) => [sportEventParticipantId, tierNumber, tierOrderIndex])).toEqual([
      ['row-d', 1, 1],
      ['row-e', 1, 2],
      ['row-b', 2, 3],
      ['row-c', 2, 4],
      ['row-a', 2, 5],
    ]);
    expect(written[0]?.placements.every((placement) => placement.source === ValuationSource.AUTO_RATING)).toBe(true);
  });

  it('builds no set from ratings as of a slot whose final Games wait on their final box scores, and says when to look again', async () => {
    const waiting = { games: 1, recheckAt: new Date('2026-01-11T23:32:00.000Z'), readJobs: [] };
    const { service, written } = serviceOver({
      slots: [slot('wild-card', SeasonSlotStatus.COMPLETED), slot('divisional', SeasonSlotStatus.SCHEDULED)],
      built: ['wild-card'],
      players: [player('a', 'team-1')],
      ratings: { a: 10 },
      waiting,
    });

    expect(await service.buildDue('league-1', 'season-wild-card', new Date('2026-01-11T23:31:00.000Z'))).toEqual({ sportEventSlotIds: [], waiting, ratedBeforeFinalBoxScores: false });
    expect(written).toEqual([]);
  });

  it('leaves the set to a later rating run when its ratings were taken before the slot\'s last final box score was scored, and builds from a run after it', async () => {
    const setup = {
      slots: [slot('wild-card', SeasonSlotStatus.COMPLETED), slot('divisional', SeasonSlotStatus.SCHEDULED)],
      built: ['wild-card'],
      players: [player('a', 'team-1')],
      ratings: { a: 10 },
      lastFinalBoxScoreAt: new Date('2026-01-11T23:40:00.000Z'),
    };
    const early = serviceOver(setup);
    const late = serviceOver(setup);

    expect(await early.service.buildDue('league-1', 'season-wild-card', new Date('2026-01-11T23:31:00.000Z'))).toEqual({ sportEventSlotIds: [], waiting: null, ratedBeforeFinalBoxScores: true });
    expect(early.written).toEqual([]);
    expect(await late.service.buildDue('league-1', 'season-wild-card', new Date('2026-01-11T23:41:00.000Z'))).toEqual(built(['divisional']));
  });

  it('leaves out the players of a team knocked out in an earlier slot, and keeps a team on a bye', async () => {
    const { service, written } = serviceOver({
      slots: [slot('wild-card', SeasonSlotStatus.COMPLETED), slot('divisional', SeasonSlotStatus.SCHEDULED)],
      built: ['wild-card'],
      // team-1 beat team-2 in the Wild Card round; team-3 had a bye.
      matches: [decided('wild-card', 'team-1', 'team-2')],
      players: [player('a', 'team-1'), player('c', 'team-2'), player('e', 'team-3')],
      ratings: { a: 10, c: 20, e: 40 },
    });

    expect(await service.buildDue('league-1', 'season-wild-card')).toEqual(built(['divisional']));
    expect(written[0]?.placements.map((placement) => placement.sportEventParticipantId)).toEqual(['row-e', 'row-a']);
  });

  it('builds nothing for a league with no player tier profile', async () => {
    const { service, written } = serviceOver({ profileId: null, players: [player('a', 'team-1')], ratings: { a: 1 } });

    expect(await service.buildDue('league-1', null)).toEqual(built([]));
    expect(written).toEqual([]);
  });

  it('builds no set when no player of a team still in is on the field, or none of them has a rating', async () => {
    const empty = serviceOver();
    const unrated = serviceOver({ players: [player('a', 'team-1')] });

    expect([await empty.service.buildDue('league-1', null), await unrated.service.buildDue('league-1', null)]).toEqual([built([]), built([])]);
    expect([...empty.written, ...unrated.written]).toEqual([]);
  });

  it('reports no set for a slot another run wrote first', async () => {
    const { service, written, domainEvents } = serviceOver({ players: [player('a', 'team-1')], ratings: { a: 1 }, writes: false });

    expect(await service.buildDue('league-1', null)).toEqual(built([]));
    expect(written).toHaveLength(1);
    // The write carried the event pages' clear, which its refusal wrote nowhere: nothing is said built (#3921).
    expect([written[0]?.jobs.map((job) => job.type), domainEvents.committed]).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES], []]);
  });

  it('says a set built with its write, its clear of the event pages riding with it, as a tiered or budget offer opens on it (#3921)', async () => {
    const { service, written, domainEvents } = serviceOver({ players: [player('a', 'team-1')], ratings: { a: 1 } });

    await service.buildDue('league-1', null);

    expect(written.map((input) => input.jobs.map((job) => job.type))).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);
    expect(domainEvents.committed).toEqual([{ type: DomainEventType.PLAYER_TIER_SET_BUILT, sportEventId: EVENT.id, sportEventSlotId: written[0]?.slot.id }]);
  });

  it('fails loudly when the league names a player tier profile that does not exist', async () => {
    const { service } = serviceOver({ profileId: 'profile-gone' });

    await expect(service.buildDue('league-1', null)).rejects.toThrow('Player tier profile profile-gone of sport league league-1 was not found.');
  });

  it('builds nothing for a sport league that is gone', async () => {
    const { service, written } = serviceOver({ league: 'missing' });

    expect(await service.buildDue('league-1', null)).toEqual(built([]));
    expect(written).toEqual([]);
  });

  it('reads no ratings for a profile that orders by odds, and builds no set when no player has odds; it logs why', async () => {
    const logged: string[] = [];
    const { service, written } = serviceOver({ sources: [FieldOrderBasis.ODDS], players: [player('a', 'team-1')], ratings: { a: 1 }, logged });

    expect(await service.buildDue('league-1', null)).toEqual(built([]));
    expect(written).toEqual([]);
    expect(logged).toEqual(['Built no player tier set: no player of a team still in has a value its profile orders by']);
  });

  it('logs each set it builds, and each it leaves to the run that wrote it first', async () => {
    const built: string[] = [];
    const lost: string[] = [];
    await serviceOver({ players: [player('a', 'team-1')], ratings: { a: 1 }, logged: built }).service.buildDue('league-1', null);
    await serviceOver({ players: [player('a', 'team-1')], ratings: { a: 1 }, logged: lost, writes: false }).service.buildDue('league-1', null);

    expect([built, lost]).toEqual([['Built a player tier set'], ['Left a player tier set another run built first']]);
  });
});

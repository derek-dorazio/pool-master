/**
 * PlayerTierSetService — the one builder of player tier sets (#2030, plan §8): the stars a Clutch
 * Card picks from, one set for each slot a Clutch Card template may start at
 * (`choosePlayerSetSlots`). A slot's set covers the ACTIVE player rows of the teams still in
 * entering it (a bye team is still in), ordered by their stored ratings (#2028) and laid out by the
 * league's player tier profile. It is built once the slot is due (`duePlayerSetSlots`: the event
 * is released and the slot before has completed, or it is the event's first), and then kept as
 * built: nothing here builds a slot's set again.
 *
 * The BUILD_PLAYER_TIER_SETS job runs it for a sport league when one of its events is released and
 * when its players are rated again after a slot completes. A build from ratings as of a slot waits
 * until every final Game of that slot has its final box score (#2688): ratings taken before then
 * count a Game whose box score has not come as 0, and a set once built is kept. It builds only
 * from a rating run after those box scores were scored; an earlier run's build leaves it to the
 * rating their scoring set off.
 */
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  GamePlayerStatRepository,
  SportLeagueParticipantRepository,
  PlatformTierProfileRepository,
  PlayerRatingRepository,
  PlayerSetPlacement,
  PlayerSetRow,
  PlayerTierSetRepository,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SportEventSlotTierRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import {
  duePlayerSetSlots,
  FieldOrderBasis,
  fieldOrderValue,
  knockedOutBefore,
  orderField,
  PLAYER_SET_EVENT_STATUSES,
  placeByLayout,
  tierCountOf,
  type PlatformTierProfile,
  type SportEvent,
  type SportEventTierSlot,
  itemAt,
} from '@poolmaster/shared/domain';
import { SOURCE_BY_BASIS } from './sport-event-tier-service';
import type { FinalBoxScoreWait, FinalBoxScoreWaiting } from '../ingestion/stats/final-box-score-wait';

export interface PlayerTierSetServiceDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  platformTierProfiles: Pick<PlatformTierProfileRepository, 'findById'>;
  sportEvents: Pick<SportEventRepository, 'findBySportLeague'>;
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots'>;
  playerSets: PlayerTierSetRepository;
  /** The event's matches, whose results say which teams are out before a slot. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** The players' names, the order's last tie-break. */
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** The players' stored ratings (#2028): the order. */
  ratings: Pick<PlayerRatingRepository, 'findFieldRatings'>;
  /** The clock a slot's lock is judged passed by (#3078): a slot locked takes no new player set. */
  now: Clock;
  /** What a build from ratings as of a slot waits on (#2688): the slot's Games' final box scores. */
  finalBoxScores: Pick<FinalBoxScoreWait, 'waitingOn'>;
  /** When the rated slot's last final box score was scored (#2688). */
  stats: Pick<GamePlayerStatRepository, 'findLatestFinalBoxScoreAt'>;
  /** What follows a set being built, written with it (#3921): an event page's offer opens on it. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: FastifyBaseLogger;
}

/** What one run built: each slot whose set it wrote. */
export interface PlayerTierSetsBuilt {
  sportEventSlotIds: string[];
  /** What the build waits on, while the rated slot's Games wait on their final box scores (#2688); null otherwise. */
  waiting: FinalBoxScoreWaiting | null;
  /** Whether the ratings were taken before the rated slot's final box scores were scored, so a later rating run builds instead (#2688). */
  ratedBeforeFinalBoxScores: boolean;
}

const NOTHING_BUILT: PlayerTierSetsBuilt = { sportEventSlotIds: [], waiting: null, ratedBeforeFinalBoxScores: false };

export class PlayerTierSetService {
  constructor(private readonly deps: PlayerTierSetServiceDeps) {}

  /**
   * Builds every due player set (`duePlayerSetSlots`) of the league's released events still to
   * finish, from ratings as of `ratedAsOfSeasonSlotId` (null at an event's release). A league with no player tier profile builds none. The events, their slots and which
   * slots hold a set are three reads however many events; each set built reads its event's
   * players, matches, ratings and names once, however many players.
   */
  async buildDue(sportLeagueId: string, ratedAsOfSeasonSlotId: string | null, ratedAt: Date | null = null): Promise<PlayerTierSetsBuilt> {
    const league = await this.deps.sportLeagues.findById(sportLeagueId);
    if (league === null || league.playerPlatformTierProfileId === null) return NOTHING_BUILT;
    if (ratedAsOfSeasonSlotId !== null) {
      const waiting = await this.deps.finalBoxScores.waitingOn([ratedAsOfSeasonSlotId]);
      if (waiting !== null) {
        this.deps.logger?.info({ sportLeagueId, ratedAsOfSeasonSlotId, gamesWaiting: waiting.games, recheckAt: waiting.recheckAt }, 'A player tier set build waits on the rated slot\'s final box scores');
        return { ...NOTHING_BUILT, waiting };
      }
      const lastFinal = await this.deps.stats.findLatestFinalBoxScoreAt([ratedAsOfSeasonSlotId]);
      if (ratedAt !== null && lastFinal !== null && ratedAt < lastFinal) {
        this.deps.logger?.info({ sportLeagueId, ratedAsOfSeasonSlotId, ratedAt, lastFinal }, 'Left a player tier set build to the rating run after the rated slot\'s final box scores');
        return { ...NOTHING_BUILT, ratedBeforeFinalBoxScores: true };
      }
    }
    const [profile, events] = await Promise.all([
      this.deps.platformTierProfiles.findById(league.playerPlatformTierProfileId),
      this.deps.sportEvents.findBySportLeague(sportLeagueId, PLAYER_SET_EVENT_STATUSES),
    ]);
    if (profile === null) {
      throw new Error(`Player tier profile ${league.playerPlatformTierProfileId} of sport league ${sportLeagueId} was not found.`);
    }
    const slotsByEvent = await this.deps.tiers.findTierSlots(events.map((event) => event.id));
    const built = await this.deps.playerSets.findBuiltSlotIds([...slotsByEvent.values()].flat().filter((slot) => slot.holdsPlayerSet).map((slot) => slot.id));
    const written: string[] = [];
    for (const event of events) {
      const slots = slotsByEvent.get(event.id) ?? [];
      for (const slot of duePlayerSetSlots(event, slots, built, ratedAsOfSeasonSlotId, this.deps.now())) {
        // One set per due slot, a few in a playoff round at most.
        if (await this.build(event, slots, slot, profile)) written.push(slot.id);
      }
    }
    return { ...NOTHING_BUILT, sportEventSlotIds: written };
  }

  /** Writes one slot's set; false when there is no one to place, no rating to order them by, or the set was written first elsewhere. */
  private async build(event: SportEvent, slotsInPlayOrder: readonly SportEventTierSlot[], slot: SportEventTierSlot, profile: PlatformTierProfile): Promise<boolean> {
    // The slots before it in play order: a team that lost a decided match in one is out.
    const earlier = new Set<string>();
    for (const candidate of slotsInPlayOrder) {
      if (candidate.id === slot.id) break;
      earlier.add(candidate.seasonSlotId);
    }
    const [players, knockedOut] = await Promise.all([
      this.deps.playerSets.findActivePlayerRows(event.id),
      earlier.size === 0 ? Promise.resolve(new Set<string>()) : this.deps.matches.findBySportEvent(event.id).then((matches) => knockedOutBefore(matches, earlier)),
    ]);
    const stillIn = players.filter((player) => !knockedOut.has(player.teamSportEventParticipantId));
    if (stillIn.length === 0) {
      this.deps.logger?.warn({ sportEventId: event.id, sportEventSlotId: slot.id }, 'Built no player tier set: no player of a team still in');
      return false;
    }
    const placements = await this.placements(event.id, stillIn, profile);
    if (placements === null) {
      this.deps.logger?.warn({ sportEventId: event.id, sportEventSlotId: slot.id }, 'Built no player tier set: no player of a team still in has a value its profile orders by');
      return false;
    }
    const tiers = Array.from({ length: tierCountOf(profile) }, (_, index) => ({ tierKey: `tier-${index + 1}`, tierNumber: index + 1 }));
    // A tiered or budget offer opens on this set (#3921): its change rides with the write, and is
    // queued only when the write lands, never when another run built the set first.
    const built = await this.deps.domainEvents.collect({ type: DomainEventType.PLAYER_TIER_SET_BUILT, sportEventId: event.id, sportEventSlotId: slot.id });
    const wrote = await this.deps.playerSets.writeSet({ slot, tiers, placements, jobs: built.jobs });
    if (wrote) built.queued();
    this.deps.logger?.info(
      { sportEventId: event.id, sportEventSlotId: slot.id, platformTierProfileId: profile.id, playerCount: placements.length, wrote },
      wrote ? 'Built a player tier set' : 'Left a player tier set another run built first',
    );
    return wrote;
  }

  /** The players in their one order by the profile's sources, each in its tier by the profile's layout; null when none has any of them. */
  private async placements(sportEventId: string, players: readonly PlayerSetRow[], profile: PlatformTierProfile): Promise<PlayerSetPlacement[] | null> {
    const participantIds = players.map((player) => player.participantId);
    const [participants, ratingOf] = await Promise.all([
      this.deps.participants.findByIds(participantIds),
      profile.sources.includes(FieldOrderBasis.RATING) ? this.deps.ratings.findFieldRatings(sportEventId, participantIds) : Promise.resolve(new Map<string, number>()),
    ]);
    const nameOf = new Map(participants.map((participant) => [participant.id, participant.name]));
    const order = orderField(
      // A full tie keeps this order, so the set never depends on how the rows were read.
      [...players].sort((left, right) => left.participantId.localeCompare(right.participantId)).map((player) => ({
        player,
        oddsToWin: null,
        seedNumber: null,
        ranking: null,
        // The roster row's stored rating (#2028); nothing here derives it.
        rating: ratingOf.get(player.participantId) ?? null,
        name: nameOf.get(player.participantId) ?? '',
      })),
      profile.sources,
    );
    if (order === null) return null;
    // The profile's sources in priority order: the first orders the field.
    const firstSource = itemAt(profile.sources, 0, 'tier profile source');
    const { tierIndexes } = placeByLayout(profile, tierCountOf(profile), order.ordered.map((entry) => fieldOrderValue(entry, firstSource)));
    const source = SOURCE_BY_BASIS[order.decision.basis];
    return order.ordered.map((entry, index) => {
      const tierIndex = tierIndexes.at(index) ?? null;
      return { sportEventParticipantId: entry.player.sportEventParticipantId, tierNumber: tierIndex === null ? null : tierIndex + 1, tierOrderIndex: index + 1, source };
    });
  }
}

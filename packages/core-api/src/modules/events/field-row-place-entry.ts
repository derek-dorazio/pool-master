/**
 * FieldRowPlaceEntry — a root admin's place for one field row in its event (#3284, epic #3280): the
 * position and how it is shown ("T3"), where the event's place is fed (`ScoringFamilyDefinition.feedStatesPlace`). The place
 * is a correctable fact (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*): one `AdminOverride` (FIELD_ROW_PLACE) on the field row, opened in the same request as
 * the write with the admin's note. The score sync then leaves the place as entered until the feed
 * states the same place or the admin removes the override (`decideAutoWrite`). A place worked out
 * from results (a race, a bracket) is never entered: the fix is the result it is
 * worked out from. The offer and the entry answer by the same function, so an offered entry is
 * never refused for where the place comes from.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, FieldGameRepository, FieldStanding, ScoringFamilyDefinitionReader, SportEventParticipantRepository, SportEventRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, scoreRankOf } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES, type FieldRowPlace } from '../admin-overrides/fact-policies';
import { fieldRowPlaceOf, type StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import { SportEventError } from './errors';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';

const PLACE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_PLACE];

export interface FieldRowPlaceEntryDeps {
  /** Whether the row's championship year takes no change any more (#4017): nothing is offered then. */
  years: ChampionshipYearFrozenRead;
  sportEvents: Pick<SportEventRepository, 'findScoringFamily'>;
  /** What the event's scoring family is: whether its feed states places. */
  scoringFamilyDefinitions: Pick<ScoringFamilyDefinitionReader, 'definitionOf'>;
  field: Pick<SportEventParticipantRepository, 'findById'>;
  /** The row's standing, which holds its place. */
  fieldGames: Pick<FieldGameRepository, 'findStandingsOfRows'>;
  /** The place's one writer: the stroke play results, the only family whose place is fed. */
  places: Pick<StrokePlayResultService, 'writePlace'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** What a field row's place entry offers now. */
export interface FieldRowPlaceOffer {
  /** The row's place now; null while it has none. */
  place: FieldRowPlace | null;
  /** Whether a root admin may enter its place: the event's place is fed and the row has a standing. */
  enterable: boolean;
  /** The standing override that holds the place; null where the place, if any, is the feed's. */
  adminOverrideId: string | null;
}

/** A place as a root admin enters it: the position, and whether another row shares it. */
export interface FieldRowPlaceEntered {
  position: number;
  tied: boolean;
}

export class FieldRowPlaceEntry {
  constructor(private readonly deps: FieldRowPlaceEntryDeps) {}

  /**
   * What the row's place entry offers now. 404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the
   * event's field, an unknown event included. Not enterable once the event's championship year is
   * closing or settled (#4017).
   */
  async offer(sportEventId: string, sportEventParticipantId: string): Promise<FieldRowPlaceOffer> {
    const fed = await this.placeIsFed(sportEventId, sportEventParticipantId);
    const standing = await this.standingOf(sportEventParticipantId);
    const override = await this.deps.overrides.standingOverride({ fact: AdminOverrideFact.FIELD_ROW_PLACE, subjectId: sportEventParticipantId });
    return { place: standing === null ? null : fieldRowPlaceOf(standing), enterable: fed && standing !== null && !(await this.deps.years.isFrozen({ sportEventId })), adminOverrideId: override?.id ?? null };
  }

  /**
   * Saves the row's place as entered, worded by `scoreRankOf` ("T3" when tied), and opens its
   * override with the admin's note: a correction over the feed's stated place, or a fill where the
   * feed has stated none. 404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event's field; 422
   * EVENT_PLACE_WORKED_OUT where the event's place is worked out from results; 409
   * EVENT_PLACE_NO_STANDING for a row with no standing yet; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the
   * place the row already holds; 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed's place a
   * standing correction holds out, which Remove puts back. Answers the place and its override.
   */
  async enter(sportEventId: string, sportEventParticipantId: string, entered: FieldRowPlaceEntered, admin: { userId: string; note: string }): Promise<{ place: FieldRowPlace; adminOverrideId: string }> {
    if (!(await this.placeIsFed(sportEventId, sportEventParticipantId))) {
      throw new SportEventError(`Sport event ${sportEventId}'s places are worked out from its results: correct the result instead.`, 'EVENT_PLACE_WORKED_OUT', 422);
    }
    // The event's lock first, before the place is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.FIELD_ROW_PLACE], { sportEventId });
    const standing = await this.standingOf(sportEventParticipantId);
    if (standing === null) {
      throw new SportEventError(`Field row ${sportEventParticipantId} has no standing yet: a place comes with its first result.`, 'EVENT_PLACE_NO_STANDING', 409);
    }
    const { position, displayPosition } = scoreRankOf(entered.position, entered.tied);
    const place: FieldRowPlace = { position, displayPosition };
    const subject = { fact: AdminOverrideFact.FIELD_ROW_PLACE, subjectId: sportEventParticipantId } as const;
    const decision = decideAdminEntry(PLACE, await this.deps.overrides.standingOverride(subject), fieldRowPlaceOf(standing), place, null);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError('The row already holds that place: send only a place that changes.', 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError('The place entered is the feed\'s the standing correction holds out: remove the correction instead.', 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
        // A place may always be corrected.
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error('A field row\'s place was refused as fed in full, which a correctable fact never is.'),
      });
    }
    const source = { kind: 'ADMIN', userId: admin.userId, note: admin.note } as const;
    const at = this.deps.now();
    await this.deps.places.writePlace(sportEventId, sportEventParticipantId, place, source, at);
    const override = await this.deps.entries.record(lock, subject, decision, source, at);
    this.deps.logger?.info({ sportEventId, sportEventParticipantId, kind: decision.kind }, 'A root admin entered a field row\'s place; the feed leaves it to the admin');
    return { place, adminOverrideId: override.id };
  }

  /** Whether the event's place is fed, for a row on its field (`ScoringFamilyDefinition.feedStatesPlace`): the one answer the offer and the entry share. */
  private async placeIsFed(sportEventId: string, sportEventParticipantId: string): Promise<boolean> {
    const [row, event] = await Promise.all([
      this.deps.field.findById(sportEventParticipantId),
      this.deps.sportEvents.findScoringFamily(sportEventId),
    ]);
    if (row === null || row.sportEventId !== sportEventId || event === null) {
      throw new SportEventError(`Field row ${sportEventParticipantId} is not on sport event ${sportEventId}'s field.`, 'EVENT_PARTICIPANT_NOT_FOUND', 404);
    }
    return this.deps.scoringFamilyDefinitions.definitionOf(event.scoringFamily).feedStatesPlace;
  }

  /** The row's standing; null before its first result. */
  private async standingOf(sportEventParticipantId: string): Promise<FieldStanding | null> {
    const [standing] = await this.deps.fieldGames.findStandingsOfRows([sportEventParticipantId]);
    return standing ?? null;
  }
}

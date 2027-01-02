/**
 * An event's results as a root admin reads and corrects them (#3284): the Games of one match, or the
 * one Game of a round the whole field plays, each value with where it came from and the override
 * standing on it. Every result is a Game's own fact or one of its sides', so the rows are the same
 * for every sport; which facts a side keeps is its event's scoring family's, or its slot's periods.
 * Read when a root admin opens the match or the round, in a fixed number of statements however many
 * sides play it.
 */
import type {
  AdminOverrideRepository,
  FieldGameRepository,
  FieldRoundSide,
  EnteredStandingAdminOverride,
  ScoringFamilyDefinitionReader,
  SlotKindDefinitionReader,
  SportEventParticipantRepository,
  SportEventPlay,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
} from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  CodedError,
  gameKickoffWithPrecisionOf,
  gameScheduleNaming,
  isEventReleased,
  MatchStatus,
  type AdminOverrideStoredValue,
  type ScoringFamilyDefinition,
  SportEventStatus,
  type SportEventRoundMatchResults,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import { entryOfferOf } from '../admin-overrides/admin-entry';
import { enterableValueOf, type EnterableValueView, type EntryRefusalCode } from '../admin-overrides/enterable-value';
import { ADMIN_OVERRIDE_FACT_POLICIES, sideFinalScoreOf, sidePeriodScoresOf, type AdminOverrideFactPolicy } from '../admin-overrides/fact-policies';
import { raceResultOfSide } from '../scoring-families/finish-position/race-result-service';
import { adminResultsRefusalOf, cancelRefusalOf, sideScoreRefusalOf, takesStatusByHand } from '../scoring-families/head-to-head/admin-result-refusals';
import { strokePlayRoundOf } from '../scoring-families/stroke-play/stroke-play-result-service';
import { formsNoBracket } from './bracket-problems';
import type { GameResultsReads } from './game-results-reader';

export interface EventResultSide {
  sideNumber: number;
  /** Null, with `name`, until the side is decided. */
  sportEventParticipantId: string | null;
  name: string | null;
  /** One per fact the event keeps of a side: the same ones, in the same order, on every side. */
  values: EnterableValueView[];
}

export interface EventResultGame {
  gameId: string;
  gameNumber: number;
  values: EnterableValueView[];
  /** In the order a page draws them. */
  sides: EventResultSide[];
}

export interface EventResultsReaderDeps {
  sportEvents: Pick<SportEventRepository, 'findPlay' | 'findScoringFamily'>;
  slotKinds: Pick<SlotKindDefinitionReader, 'definitionOf'>;
  /** Whether the event's championship year takes no entry any more. */
  years: ChampionshipYearFrozenRead;
  matches: Pick<SportEventRoundMatchRepository, 'findMatchLinks'>;
  rounds: Pick<SportEventRoundRepository, 'findIdByNumber'>;
  gameResults: Pick<GameResultsReads, 'matchResults'>;
  fieldGames: Pick<FieldGameRepository, 'findRoundResults'>;
  fieldRows: Pick<SportEventParticipantRepository, 'findCompetitorNames'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOfResults'>;
  scoringFamilies: Pick<ScoringFamilyDefinitionReader, 'definitionOf'>;
}

/** What one side or Game holds of a fact, in the fact's stored form, and why no entry of it can be made, by the standing override or its lack. */
interface HeldValue {
  fact: AdminOverrideFact;
  value: AdminOverrideStoredValue | null;
  entryRefusal: (standing: EnteredStandingAdminOverride | null) => EntryRefusalCode | null;
}

export class EventResultsReader {
  constructor(private readonly deps: EventResultsReaderDeps) {}

  /**
   * Every Game of one head-to-head match, in game order, each with its sides in the order a schedule
   * names the Game. 404 EVENT_NOT_FOUND; 404 BRACKET_MATCH_NOT_FOUND for a match that is not the event's.
   * Called by: `getEventMatchResults`.
   * Don't use for: a round of the field (`roundResults`); a score shown without its source
   * (`GameResultsReader.eventGameResult`).
   */
  async matchResults(sportEventId: string, sportEventRoundMatchId: string): Promise<EventResultGame[]> {
    const [event, match, yearClosed] = await Promise.all([
      this.deps.sportEvents.findPlay(sportEventId),
      this.deps.gameResults.matchResults(sportEventRoundMatchId),
      this.deps.years.isFrozen({ sportEventId }),
    ]);
    if (event === null) throw new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
    if (match?.sportEventId !== sportEventId) throw new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${sportEventId} has no match ${sportEventRoundMatchId}.`);
    const [names, standing, links] = await Promise.all([
      this.deps.fieldRows.findCompetitorNames(match.sides.flatMap((side) => side.sportEventParticipantId ?? [])),
      this.deps.overrides.standingOverridesOfResults(match.games.map((game) => game.id)),
      this.deps.matches.findMatchLinks(sportEventId),
    ]);
    const withSource = sourcedBy(standing, yearClosed);
    const inBracket = !formsNoBracket(links, (each) => each.advancesToMatchId !== null);
    const scoresRefusal = adminResultsRefusalOf({
      status: event.status,
      slotDefinitions: event.slotDefinitions.map(({ matchFormat, slotKind }) => ({ matchFormat, kindDefinition: this.deps.slotKinds.definitionOf(slotKind) })),
    });
    return match.games.map((game) => ({
      gameId: game.id,
      gameNumber: game.gameNumber,
      values: withSource(game.id, null, [
        held(AdminOverrideFact.GAME_KICKOFF, ADMIN_OVERRIDE_FACT_POLICIES.GAME_KICKOFF, gameKickoffWithPrecisionOf(game, match), (standing) => kickoffRefusalOf(standing, gameKickoffWithPrecisionOf(game, match))),
        held(AdminOverrideFact.GAME_STATUS, ADMIN_OVERRIDE_FACT_POLICIES.GAME_STATUS, game.status, () => scheduledStatusRefusalOf(event, match, inBracket)),
      ]),
      sides: gameScheduleNaming(game, match.sides).sides.map(({ sideNumber, sportEventParticipantId }) => ({
        sideNumber,
        sportEventParticipantId,
        name: sportEventParticipantId === null ? null : names.get(sportEventParticipantId) ?? null,
        values: withSource(game.id, sideNumber, matchSideValues(event, match, game, sideNumber, scoresRefusal)),
      })),
    }));
  }

  /**
   * The one Game of a round the whole field plays (a golf round, a race), its sides by finishing
   * place, then score to par, then name, those with neither last. None before the round has a result,
   * and for a round of head-to-head matches, which are read one at a time. 404 EVENT_NOT_FOUND; 404
   * ROUND_NOT_FOUND for a round the event does not have.
   * Called by: `getEventRoundResults`.
   * Don't use for: a match (`matchResults`); ranking the event (`FieldGameRepository.findResults`).
   */
  async roundResults(sportEventId: string, roundNumber: number): Promise<EventResultGame[]> {
    const [event, roundId, round, yearClosed] = await Promise.all([
      this.deps.sportEvents.findScoringFamily(sportEventId),
      this.deps.rounds.findIdByNumber(sportEventId, roundNumber),
      this.deps.fieldGames.findRoundResults(sportEventId, roundNumber),
      this.deps.years.isFrozen({ sportEventId }),
    ]);
    if (event === null) throw new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
    if (roundId === null) throw new CodedError('ROUND_NOT_FOUND', `Sport event ${sportEventId} has no round ${String(roundNumber)}.`);
    if (round === null) return [];
    const family = this.deps.scoringFamilies.definitionOf(event.scoringFamily);
    const withSource = sourcedBy(await this.deps.overrides.standingOverridesOfResults([round.gameId]), yearClosed);
    return [{
      gameId: round.gameId,
      gameNumber: 1,
      values: withSource(round.gameId, null, [
        // A round the whole field plays takes no status of its own: it is called off whole (`getEventRoundCallOff`).
        held(AdminOverrideFact.GAME_STATUS, ADMIN_OVERRIDE_FACT_POLICIES.GAME_STATUS, round.status, () => 'SPORT_EVENT_NOT_BRACKET'),
      ]),
      sides: [...round.sides].sort(inFinishingOrder).map((side) => ({
        sideNumber: side.sideNumber,
        sportEventParticipantId: side.sportEventParticipantId,
        name: side.name,
        values: withSource(round.gameId, side.sideNumber, fieldSideValues(family, side)),
      })),
    }];
  }
}

function held<Value>(fact: AdminOverrideFact, policy: Pick<AdminOverrideFactPolicy<Value>, 'toStored'>, value: Value | null, entryRefusal: HeldValue['entryRefusal'] = () => null): HeldValue {
  return { fact, value: value === null ? null : policy.toStored(value), entryRefusal };
}

/** A kickoff the feed stated with its time is the feed's (`RootAdminKickoffEntry`). */
function kickoffRefusalOf(standing: EnteredStandingAdminOverride | null, kickoff: StartWithPrecision | null): EntryRefusalCode | null {
  return entryOfferOf(ADMIN_OVERRIDE_FACT_POLICIES.GAME_KICKOFF, standing, kickoff).refused === null ? null : 'GAME_KICKOFF_FED';
}

/** Why a match's Game cannot be called off, the one status an admin enters (`GameStatusEntry`), in the order its write refuses. */
function scheduledStatusRefusalOf(event: SportEventPlay, match: SportEventRoundMatchResults, inBracket: boolean): EntryRefusalCode | null {
  // One already called off holds the only status an entry could give it.
  if (match.status === MatchStatus.CANCELLED) return 'ADMIN_OVERRIDE_SAME_AS_FEED';
  // A draft's games are edited freely, so it takes no status even where it takes scores.
  if (!isEventReleased(event)) return 'SPORT_EVENT_NOT_RELEASED';
  if (event.status === SportEventStatus.CANCELLED) return 'SPORT_EVENT_TAKES_NO_SCORES';
  return takesStatusByHand(match) ? cancelRefusalOf(match, inBracket) : 'GAME_STATUS_INVALID';
}

/** What a match's side holds in a Game: its final score, and its score by period where the slot's games keep one. */
function matchSideValues(event: SportEventPlay, match: SportEventRoundMatchResults, game: SportEventRoundMatchResults['games'][number], sideNumber: number, eventRefusal: EntryRefusalCode | null): HeldValue[] {
  return [
    held(AdminOverrideFact.GAME_SIDE_SCORE, ADMIN_OVERRIDE_FACT_POLICIES.GAME_SIDE_SCORE, sideFinalScoreOf(game, sideNumber), () => eventRefusal ?? sideScoreRefusalOf(event, match, game, sideNumber, AdminOverrideFact.GAME_SIDE_SCORE)),
    ...(match.slot.periods === null ? [] : [held(AdminOverrideFact.GAME_PERIOD_SCORES, ADMIN_OVERRIDE_FACT_POLICIES.GAME_PERIOD_SCORES, sidePeriodScoresOf(game, sideNumber), () => eventRefusal ?? sideScoreRefusalOf(event, match, game, sideNumber, AdminOverrideFact.GAME_PERIOD_SCORES))]),
  ];
}

/** What a competitor holds in a round of the field: what its event's scoring family keeps. */
function fieldSideValues(family: Pick<ScoringFamilyDefinition, 'storesGolfRoundScores' | 'storesRaceResults'>, side: FieldRoundSide): HeldValue[] {
  return [
    ...(family.storesGolfRoundScores ? [held(AdminOverrideFact.STROKE_PLAY_ROUND, ADMIN_OVERRIDE_FACT_POLICIES.STROKE_PLAY_ROUND, strokePlayRoundOf(side))] : []),
    ...(family.storesRaceResults ? [held(AdminOverrideFact.RACE_RESULT, ADMIN_OVERRIDE_FACT_POLICIES.RACE_RESULT, raceResultOfSide(side))] : []),
  ];
}

/** Gives the values of one Game, or of one side of it (`sideNumber`), the override standing on each; none takes an entry in a closed championship year. */
function sourcedBy(standing: readonly EnteredStandingAdminOverride[], yearClosed: boolean): (gameId: string, sideNumber: number | null, values: readonly HeldValue[]) => EnterableValueView[] {
  const keyOf = (gameId: string, sideNumber: number | null, fact: AdminOverrideFact) => `${gameId}|${String(sideNumber)}|${fact}`;
  const byPlace = new Map(standing.flatMap((override) => {
    const { where } = override;
    return 'gameId' in where ? [[keyOf(where.gameId, 'sideNumber' in where ? where.sideNumber : null, override.fact), override] as const] : [];
  }));
  return (gameId, sideNumber, values) => values.map(({ fact, value, entryRefusal }) => {
    const override = byPlace.get(keyOf(gameId, sideNumber, fact)) ?? null;
    return enterableValueOf(fact, value, override, yearClosed ? 'CHAMPIONSHIP_YEAR_CLOSED' : entryRefusal(override));
  });
}

/** A field's sides as a results page draws them. */
function inFinishingOrder(left: FieldRoundSide, right: FieldRoundSide): number {
  return ascendingNullsLast(left.position, right.position)
    || ascendingNullsLast(left.scoreToPar, right.scoreToPar)
    || left.name.localeCompare(right.name)
    || left.sideNumber - right.sideNumber;
}

function ascendingNullsLast(left: number | null, right: number | null): number {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return left - right;
}

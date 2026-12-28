import { sportPlay } from '../../support/sport-play';
import { NO_FINDINGS_RAISED } from '../../support/no-settled-slots';
import { testDomainEvents } from '../../support/domain-events';
import {
  BoardLayout,
  CompetitionFieldSource,
  SPORT_DEFINITIONS,
  ScoringFamily,
  Sport,
  SportEventStatus,
  ScoringDefinition,
  assertNever,
  type ContestScoringSettings,
  type SportLeagueEvent, ProviderCode } from '@poolmaster/shared/domain';
import {
  getScoringFamilyModule,
  scoringFamilyForEvent,
} from '../../../packages/core-api/src/modules/scoring-families';
import { expectDefined } from '../../support/expect-defined';
import { FIELD_MATCH_WHERE } from '../../../packages/core-api/src/adapters/season-slot-select';
import { asAppClient } from '../../support/prisma-double';
import { viaJobUnitOfWorkOver, withUnitOfWork } from '../../support/unit-of-work';
import { buildOwners } from '../../../packages/core-api/src/composition/owners';
import { modulePorts } from '../../../packages/core-api/src/composition/services';
import { buildAdapters } from '../../../packages/core-api/src/composition/adapters';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { recordingDerivations } from '../../support/event-derivations';

// The scoring-family conformance suite (#606): every family in the registry gets these checks.

/** A contest's scoring on an event of a family, with representative settings: what its templates use. */
function defaultScoring(event: SportLeagueEvent): ContestScoringSettings {
  switch (event.scoringFamily) {
    case ScoringFamily.STROKE_PLAY:
      return { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } };
    case ScoringFamily.FINISH_POSITION:
      return { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 } };
    case ScoringFamily.HEAD_TO_HEAD:
      return { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } };
    default:
      return assertNever(event.scoringFamily);
  }
}

/** An event of each family: one of a sport whose leagues are seeded with it. */
const EVENT_BY_SCORING_FAMILY = new Map<ScoringFamily, SportLeagueEvent>(
  Object.values(SPORT_DEFINITIONS).map((definition) => [sportPlay(definition.sport).scoringFamily, { sport: definition.sport, ...sportPlay(definition.sport) }] as const),
);

describe.each(Object.values(ScoringFamily))('scoring family %s', (family) => {
  const module = getScoringFamilyModule(family);
  // A family is only reached through an event whose sport names it, so it is exercised as one.
  const event = expectDefined(EVENT_BY_SCORING_FAMILY.get(family), `an event scored by ${family}`);

  it('scores an empty field as no participants', () => {
    expect(module.scoreField([], { ...event, rounds: [], matches: [], status: SportEventStatus.IN_PROGRESS, slotDefinitions: [] }, defaultScoring(event), { slotDefinitionIds: [] })).toEqual([]);
  });

  it('is the module an event of its sport league resolves to', () => {
    expect(scoringFamilyForEvent(event)).toBe(module);
  });
});

/** The live score writers' ports over a stubbed client, built as the composition root builds them (#3004). */
const portsOver = (prisma: ReturnType<typeof asAppClient>) => modulePorts(buildAdapters(prisma, { leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) }), buildOwners(prisma));

describe('stroke play', () => {
  it('accepts GOLF live scores, the category its golf round rows are written from', () => {
    expect(getScoringFamilyModule(ScoringFamily.STROKE_PLAY).liveScores?.category).toBe('GOLF');
  });
});

describe('head to head', () => {
  it('accepts game scores, and only game scores, so the score publisher skips a golf batch for a bracket event (#1496)', () => {
    expect(getScoringFamilyModule(ScoringFamily.HEAD_TO_HEAD).liveScores?.category).toBe('GAME');
  });

  it('writes a GAME batch against the event\'s own matches and Games, reading each once, and reports a batch with no games as nothing written', async () => {
    const writer = getScoringFamilyModule(ScoringFamily.HEAD_TO_HEAD).liveScores;
    if (writer?.category !== 'GAME') throw new Error('head to head takes GAME live scores');
    const findMany = jest.fn().mockResolvedValue([]);
    const findGames = jest.fn().mockResolvedValue([]);

    // In the score sync's unit of work, where the batch first takes the event's lock (#3501).
    const client = asAppClient(withUnitOfWork({ sportEventRoundMatch: { findMany }, sportEventRoundMatchGame: { findMany: findGames }, adminOverride: { findMany: jest.fn().mockResolvedValue([]) } }));
    const result = await viaJobUnitOfWorkOver(client)(() => writer.persist(
      { ports: portsOver(client), providerCode: ProviderCode.BALLDONTLIE, domainEvents: testDomainEvents(), findings: NO_FINDINGS_RAISED, derivations: recordingDerivations() },
      { id: 'event-1', fieldSource: CompetitionFieldSource.FEED },
      { category: 'GAME', games: [] },
    ));

    expect(findMany).toHaveBeenCalledTimes(1);
    // The event's head-to-head matches: a FIELD match is read as its side results (#2008).
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { sportEventId: 'event-1', NOT: FIELD_MATCH_WHERE } }));
    expect(findGames).toHaveBeenCalledTimes(1);
    expect(findGames).toHaveBeenCalledWith(expect.objectContaining({ where: { sportEventId: 'event-1' } }));
    expect(result).toMatchObject({ updatesReturned: 0, updatesPersisted: 0, updatesSkipped: 0 });
  });
});

describe('finish position', () => {
  it('accepts RACE live scores, so the score publisher hands a race feed\'s sessions to it and skips any other category', () => {
    expect(getScoringFamilyModule(ScoringFamily.FINISH_POSITION).liveScores?.category).toBe('RACE');
  });

  it('writes a RACE batch through the race result service, reading which sessions the event\'s league plays once, and writes nothing when its scores sync reads no provider', async () => {
    const writer = getScoringFamilyModule(ScoringFamily.FINISH_POSITION).liveScores;
    if (writer?.category !== 'RACE') throw new Error('finish position takes RACE live scores');
    const findScoresMapping = jest.fn().mockResolvedValue(null);
    const session = { providerSessionId: '5503', sessionType: 'Race', startsAt: '2025-05-25T13:00:00.000Z', isOfficial: true, runners: [{ participantExternalId: '31', status: 'FINISHED' as const, position: 1 }] };

    const result = await writer.persist(
      { ports: portsOver(asAppClient({ sportLeagueProviderMapping: { findFirst: findScoresMapping } })), providerCode: ProviderCode.BALLDONTLIE, domainEvents: testDomainEvents(), findings: NO_FINDINGS_RAISED, derivations: recordingDerivations() },
      { id: 'event-1', fieldSource: CompetitionFieldSource.FEED },
      { category: 'RACE', externalEventId: 'f1-1108', sessions: [session] },
    );

    expect(findScoresMapping).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
  });
});

describe('a refused batch\'s count of results that differ (#3798)', () => {
  const deps = (client: ReturnType<typeof asAppClient>) => ({ ports: portsOver(client), providerCode: ProviderCode.BALLDONTLIE, domainEvents: testDomainEvents(), findings: NO_FINDINGS_RAISED, derivations: recordingDerivations() });
  const EVENT = { id: 'event-1', fieldSource: CompetitionFieldSource.FEED };

  it('counts a GAME batch with no final game as none differing, reading none of the event\'s matches', async () => {
    const writer = getScoringFamilyModule(ScoringFamily.HEAD_TO_HEAD).liveScores;
    if (writer?.category !== 'GAME') throw new Error('head to head takes GAME live scores');
    const findMany = jest.fn().mockResolvedValue([]);

    await expect(writer.differsFromStored(deps(asAppClient({ sportEventRoundMatch: { findMany } })), EVENT, { category: 'GAME', games: [] })).resolves.toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('counts a GOLF batch with no round as none differing, reading none of the event\'s rounds', async () => {
    const writer = getScoringFamilyModule(ScoringFamily.STROKE_PLAY).liveScores;
    if (writer?.category !== 'GOLF') throw new Error('stroke play takes GOLF live scores');
    const findMany = jest.fn().mockResolvedValue([]);

    await expect(writer.differsFromStored(deps(asAppClient({ sportEventRound: { findMany } })), EVENT, { category: 'GOLF', externalEventId: 'golf-1', rounds: [] })).resolves.toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('counts a RACE batch whose scores sync reads no provider as none differing, reading which sessions the league plays once', async () => {
    const writer = getScoringFamilyModule(ScoringFamily.FINISH_POSITION).liveScores;
    if (writer?.category !== 'RACE') throw new Error('finish position takes RACE live scores');
    const findScoresMapping = jest.fn().mockResolvedValue(null);
    const session = { providerSessionId: '5503', sessionType: 'Race', startsAt: '2025-05-25T13:00:00.000Z', isOfficial: true, runners: [{ participantExternalId: '31', status: 'FINISHED' as const, position: 1 }] };

    await expect(writer.differsFromStored(deps(asAppClient({ sportLeagueProviderMapping: { findFirst: findScoresMapping } })), EVENT, { category: 'RACE', externalEventId: 'f1-1108', sessions: [session] })).resolves.toBe(0);
    expect(findScoresMapping).toHaveBeenCalledTimes(1);
  });
});

describe('scoring family registry', () => {
  it('resolves an event to the module of its sport league\'s scoring family, whatever the sport', () => {
    for (const family of Object.values(ScoringFamily)) {
      expect(scoringFamilyForEvent({ sport: Sport.GOLF, scoringFamily: family })).toBe(getScoringFamilyModule(family));
    }
  });

  it('lays a head-to-head board out as matchups and a stroke-play or finish-position board as a field', () => {
    expect(Object.fromEntries(Object.values(ScoringFamily).map((family) => [family, getScoringFamilyModule(family).boardLayout]))).toEqual({
      [ScoringFamily.HEAD_TO_HEAD]: BoardLayout.MATCHUPS,
      [ScoringFamily.STROKE_PLAY]: BoardLayout.FIELD,
      [ScoringFamily.FINISH_POSITION]: BoardLayout.FIELD,
    });
  });
});

/**
 * The answers and service inputs the events and leagues handlers once built inline (#3469): each
 * now comes from a mapper, and these say what each mapper sends.
 */
import { expect } from '@jest/globals';
import { HomeAway, LeagueOfferRefusal, MatchStatus, type SportEventRoundMatchResults, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';
import { errorResponses } from '../../../packages/core-api/src/plugins/schema-components';
import { toSeasonSeatChanges } from '../../../packages/core-api/src/mappers/bracket-seats.mapper';
import { toChosenGameChoicesResponse, toContestStartDto } from '../../../packages/core-api/src/mappers/contest-management.mapper';
import { toRoundMatchupsResponse } from '../../../packages/core-api/src/mappers/sport-event-matches.mapper';
import { toRoundSchedules, toTiersReplacePreviewResponse } from '../../../packages/core-api/src/mappers/sport-events.mapper';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch } from '../../support/match-sides';
import { weekRoundSlot } from '../../support/round-slots';

const KICKOFF = new Date('2026-03-01T12:00:00.000Z');
const GAME_2_START = new Date('2026-03-03T19:00:00.000Z');

function seriesMatch(): SportEventRoundMatchResults {
  return legacyMatch({
    id: 'match-1', sportEventId: 'event-1', roundNumber: 1, slot: weekRoundSlot(), matchNumber: 1,
    homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away', scheduledDate: KICKOFF, status: MatchStatus.SCHEDULED,
  });
}

describe('toContestStartDto', () => {
  it.each([
    ['its first game\'s date', KICKOFF, KICKOFF.toISOString()],
    ['no date while its slots have none', null, null],
  ])('sends a start Change event lists with %s, and no slot row', (_what, startsAt, sent) => {
    const start = { sportEventId: 'event-1', startingSlotId: 'slot-1', label: 'Wild Card', isCurrent: true };

    expect(toContestStartDto({ ...start, startsAt })).toEqual({ ...start, startsAt: sent });
  });
});

describe('toChosenGameChoicesResponse', () => {
  it('sends each Game with its round, who plays where in that Game, the side playing away in it first, and its kickoff, Game 1 at its match\'s date and a later Game at its own, and no score, with the league\'s contest on it and the default it is given', () => {
    const match = seriesMatch();
    const gameOne = expectDefined(match.games[0]);
    const gameTwo: SportEventRoundMatchGame = { ...gameOne, id: 'game-2', gameNumber: 2, scheduledDate: GAME_2_START, sides: gameOne.sides.map((side) => ({ ...side, homeAway: side.homeAway === HomeAway.HOME ? HomeAway.AWAY : HomeAway.HOME })) };
    const sides = match.sides.map(({ sideNumber, sportEventParticipantId }) => ({ sideNumber, sportEventParticipantId, homeAway: sportEventParticipantId === 'home' ? HomeAway.HOME : HomeAway.AWAY }));

    expect(toChosenGameChoicesResponse({ games: [{ game: gameOne, match, existingContestId: 'contest-1', suggestedName: 'One Squares' }, { game: gameTwo, match, existingContestId: null, suggestedName: 'Two Squares' }], defaultGameId: 'game-2', setUpRefusal: null })).toEqual({
      games: [
        { sportEventRoundMatchGameId: gameOne.id, gameNumber: 1, scheduledDate: KICKOFF.toISOString(), roundNumber: 1, isNeutralSite: false, sides, existingContestId: 'contest-1', suggestedName: 'One Squares' },
        { sportEventRoundMatchGameId: 'game-2', gameNumber: 2, scheduledDate: GAME_2_START.toISOString(), roundNumber: 1, isNeutralSite: false, sides: [...sides].reverse().map((side) => ({ ...side, homeAway: side.homeAway === HomeAway.HOME ? HomeAway.AWAY : HomeAway.HOME })), existingContestId: null, suggestedName: 'Two Squares' },
      ],
      defaultSportEventRoundMatchGameId: 'game-2',
      setUpRefusal: null,
    });
  });

  it('sends no kickoff for a Game still to be announced', () => {
    const match = { ...seriesMatch(), scheduledDate: null };
    const game: SportEventRoundMatchGame = { ...expectDefined(match.games[0]), scheduledDate: null };

    const answer = toChosenGameChoicesResponse({ games: [{ game, match, existingContestId: null, suggestedName: 'Three Squares' }], defaultGameId: game.id, setUpRefusal: null });

    expect(answer.games.map((choice) => choice.scheduledDate)).toEqual([null]);
  });

  it('sends no default and why none can be chosen when every Game is used', () => {
    expect(toChosenGameChoicesResponse({ games: [], defaultGameId: null, setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING })).toEqual({ games: [], defaultSportEventRoundMatchGameId: null, setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING });
  });
});

describe('toRoundMatchupsResponse', () => {
  it('sends each proposed match with its sides as proposed', () => {
    const sides = [{ sideNumber: 1, sportEventParticipantId: 'seed-1' }, { sideNumber: 2, sportEventParticipantId: 'seed-8' }];

    expect(toRoundMatchupsResponse([{ matchNumber: 1, sides }])).toEqual({ matches: [{ matchNumber: 1, sides }] });
  });
});

describe('toTiersReplacePreviewResponse', () => {
  it('sends each hand placement the replace would drop, with its row and its tier', () => {
    expect(toTiersReplacePreviewResponse([{ sportEventParticipantId: 'row-1', tierKey: 'A' }]))
      .toEqual({ droppedHandPlacements: [{ sportEventParticipantId: 'row-1', tierKey: 'A' }] });
  });
});

describe('toRoundSchedules', () => {
  it('parses each round\'s dates, clears an end sent as null, and leaves out an end not sent so the round keeps its own', () => {
    expect(toRoundSchedules({ rounds: [
      { roundNumber: 1, scheduledDate: '2026-04-09T11:00:00.000Z', scheduledEndAt: '2026-04-09T23:00:00.000Z' },
      { roundNumber: 2, scheduledDate: '2026-04-10T11:00:00.000Z', scheduledEndAt: null },
      { roundNumber: 3, scheduledDate: '2026-04-11T11:00:00.000Z' },
    ] })).toEqual([
      { roundNumber: 1, scheduledDate: new Date('2026-04-09T11:00:00.000Z'), scheduledEndAt: new Date('2026-04-09T23:00:00.000Z') },
      { roundNumber: 2, scheduledDate: new Date('2026-04-10T11:00:00.000Z'), scheduledEndAt: null },
      { roundNumber: 3, scheduledDate: new Date('2026-04-11T11:00:00.000Z') },
    ]);
  });
});

describe('toSeasonSeatChanges', () => {
  it('passes each seat\'s team and seed group, and gives a seat with no seed group named none', () => {
    expect(toSeasonSeatChanges([
      { seatId: 'seat-1', participantId: 'team-a', seedGroupId: 'west' },
      { seatId: 'seat-2', participantId: null },
    ])).toEqual([
      { seatId: 'seat-1', participantId: 'team-a', seedGroupId: 'west' },
      { seatId: 'seat-2', participantId: null, seedGroupId: null },
    ]);
  });
});

describe('errorResponses', () => {
  it('answers each error status a route names with the ErrorEnvelope component', () => {
    expect(errorResponses(401, 404)).toEqual({ 401: { $ref: 'ErrorEnvelope#' }, 404: { $ref: 'ErrorEnvelope#' } });
  });
});

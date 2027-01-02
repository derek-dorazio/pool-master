/**
 * #1612 — the pick preview handlers: the unsaved setup and trial picks off the body go to the
 * services as they are, and each preview answers its published shape.
 */
import { teamHolder } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
import { AWAY_SIDE, HOME_SIDE, legacyMatch } from '../../support/match-sides';
import { expect } from '@jest/globals';
import { ContestEntryMethod, HomeAway, MatchSideOutcome, MatchStatus, SeriesFormat, PickEmMode, ContestType, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { GamePickPreviewResponseSchema, RosterPickPreviewResponseSchema } from '@poolmaster/shared/dto';
import { createPickPreviewHandlers } from '../../../packages/core-api/src/modules/selections/preview-handler';
import { PredictionService, type GamesPreview } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { SelectionService } from '../../../packages/core-api/src/modules/selections/service';
import type { LineupPreview } from '../../../packages/core-api/src/modules/selections/types';
import { callHandler, stubRequest } from '../../support/handler-call';
import { slotOfRound } from '../../support/round-slots';
import { stubInstance } from '../../support/stub-instance';

const EVENT = '00000000-0000-4000-8000-000000000001';
const GAME = '00000000-0000-4000-8000-000000000002';
const HOME = '00000000-0000-4000-8000-000000000003';
const AWAY = '00000000-0000-4000-8000-000000000004';
const KICKOFF = new Date('2099-09-10T20:00:00.000Z');

const team = (id: string) => ({ sportEventParticipantId: id, participantId: id, name: `Team ${id.slice(-1)}`, shortName: null, seedNumber: null });

const LINEUP: LineupPreview = {
  sportEventId: EVENT,
  contestType: ContestType.TIERED,
  rosterSize: 1,
  selectionGroups: [{
    groupId: 'tier-1',
    groupName: 'Tier 1',
    groupNumber: 1,
    picksFromGroup: 1,
    participants: [{
      sportEventParticipantId: HOME, participantId: HOME, participantName: 'Golfer', status: SportEventParticipantStatus.ACTIVE, isAvailable: true, pickRefusal: null, isSelected: true, seedNumber: null,
    }],
  }],
  sportEventParticipantIds: [HOME],
  pickCount: 1,
  isComplete: true,
  lineupSummary: null,
};

function gamesPreview(withPick: boolean): GamesPreview {
  return {
    sportEventId: EVENT,
    contestType: ContestType.PICK_EM,
    entryMethod: ContestEntryMethod.GAME_PICKS,
    ownEntry: true,
    onePickPerRound: false,
    mode: PickEmMode.STRAIGHT_UP,
    againstTheSpread: false,
    slate: null,
    pickedCount: withPick ? 1 : 0,
    gameCount: 1,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: GAME,
    tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME,
    bracket: null,
    games: [{
      match: legacyMatch({ id: GAME, matchNumber: 1, roundNumber: 1, slot: slotOfRound(1), status: MatchStatus.SCHEDULED, isNeutralSite: false, homeSpread: null }),
      kickoff: KICKOFF,
      kickoffScheduled: true,
      locksAt: new Date(KICKOFF.getTime() - 5 * 60_000),
      isNeutralSite: false,
      sides: [
        { sideNumber: AWAY_SIDE, homeAway: HomeAway.AWAY, team: team(AWAY), outcome: MatchSideOutcome.PENDING, predictedTeam: team(AWAY), predictedFedSeat: null, pickHolder: teamHolder(team(AWAY).sportEventParticipantId), reachedByPickOutcome: null, spread: null, pollRank: null, pickRefusal: null, usedInSlot: null },
        { sideNumber: HOME_SIDE, homeAway: HomeAway.HOME, team: team(HOME), outcome: MatchSideOutcome.PENDING, predictedTeam: team(HOME), predictedFedSeat: null, pickHolder: teamHolder(team(HOME).sportEventParticipantId), reachedByPickOutcome: null, spread: null, pollRank: null, pickRefusal: null, usedInSlot: null },
      ],
      locked: false,
      inSlate: true,
      canPick: true,
      revealed: false,
      pick: withPick ? { sportEventRoundMatchId: GAME, sportEventParticipantId: AWAY, fedSeasonSeatId: null, confidence: null } : null,
    }],
  };
}

function setup(games: GamesPreview) {
  const selections = { previewLineup: jest.fn((..._args: unknown[]) => Promise.resolve(LINEUP)) };
  const predictions = { previewGames: jest.fn((..._args: unknown[]) => Promise.resolve(games)) };
  const handlers = createPickPreviewHandlers(stubInstance(SelectionService, selections), stubInstance(PredictionService, predictions));
  return { selections, predictions, handlers };
}

describe('pick preview handlers', () => {
  it('hands the roster setup and its trial picks to the room\'s preview and answers RosterPickPreviewResponse', async () => {
    const { selections, handlers } = setup(gamesPreview(false));
    const rules = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 };

    const reply = await callHandler(handlers.previewRosterPicks, stubRequest({
      params: { id: 'league-1' },
      body: { sportEventId: EVENT, rules, sportEventParticipantIds: [HOME], change: AWAY },
    }));

    expect(selections.previewLineup.mock.calls).toEqual([[{ sportEventId: EVENT, viewer: { isRootAdmin: false }, rules, sportEventParticipantIds: [HOME], change: AWAY }]]);
    expect(RosterPickPreviewResponseSchema.parse(reply.body)).toMatchObject({ rosterSize: 1, pickCount: 1, isComplete: true });
  });

  it('reads the game setup\'s trial picks, an omitted confidence as none, and answers each game with the pick that stands', async () => {
    const { predictions, handlers } = setup(gamesPreview(true));
    const rules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP };

    const reply = await callHandler(handlers.previewGamePicks, stubRequest({
      params: { id: 'league-1' },
      body: { sportEventId: EVENT, rules, picks: [{ sportEventRoundMatchId: GAME, holder: { kind: 'TEAM', sportEventParticipantId: AWAY } }] },
    }));

    expect(predictions.previewGames.mock.calls).toEqual([[{
      sportEventId: EVENT,
      viewer: { isRootAdmin: false },
      rules,
      picks: [{ sportEventRoundMatchId: GAME, sportEventParticipantId: AWAY, fedSeasonSeatId: null, confidence: null }],
    }]]);
    const body = GamePickPreviewResponseSchema.parse(reply.body);
    expect(body.games[0]).toMatchObject({ kickoff: KICKOFF.toISOString(), locksAt: new Date(KICKOFF.getTime() - 5 * 60_000).toISOString(), locked: false, revealed: false, pick: { holder: { kind: 'TEAM', sportEventParticipantId: AWAY }, confidence: null, outcome: null, points: null, survivorOutcome: null } });
    expect(body.ownEntry).toBe(true);
  });

  it('hands on the one tapped pick beside the picks that stand, its omitted confidence left out so the pick keeps its own', async () => {
    const { predictions, handlers } = setup(gamesPreview(true));

    await callHandler(handlers.previewGamePicks, stubRequest({
      params: { id: 'league-1' },
      body: {
        sportEventId: EVENT,
        rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE },
        picks: [{ sportEventRoundMatchId: GAME, holder: { kind: 'TEAM', sportEventParticipantId: AWAY }, confidence: 1 }],
        change: { sportEventRoundMatchId: GAME, holder: { kind: 'TEAM', sportEventParticipantId: HOME } },
      },
    }));

    expect(predictions.previewGames).toHaveBeenCalledWith(expect.objectContaining({
      picks: [{ sportEventRoundMatchId: GAME, sportEventParticipantId: AWAY, fedSeasonSeatId: null, confidence: 1 }],
      change: { sportEventRoundMatchId: GAME, sportEventParticipantId: HOME, fedSeasonSeatId: null },
    }));
  });

  it('answers a game with no trial pick with none', async () => {
    const { handlers } = setup(gamesPreview(false));

    const reply = await callHandler(handlers.previewGamePicks, stubRequest({
      params: { id: 'league-1' },
      body: { sportEventId: EVENT, rules: { contestType: ContestType.SURVIVOR }, picks: [] },
    }));

    expect(GamePickPreviewResponseSchema.parse(reply.body).games[0]?.pick).toBeNull();
  });
});

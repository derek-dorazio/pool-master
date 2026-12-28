import { jest } from '@jest/globals';
import {
  AdminEntryReach,
  AdminOverrideFact,
  AdminOverrideKind,
  MatchStatus,
  ProviderSyncKind,
  ScoringFamily,
  Sport,
  type FactSource,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import type { AdminOverrideKey, ContestReach, ContestStatus } from '@poolmaster/shared/domain';
import type { AdminOverrideEntry, SportEventScoringFamily } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { RoundCallOffEntry } from '../../../packages/core-api/src/modules/events/round-call-off-entry';
import type { RoundCallOffGame, RoundCallOffOwner, RoundCallOffPlan } from '../../../packages/core-api/src/modules/scoring-families/round-call-off';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin calls off one round of an event (#3700): the event's scoring family resolves the
// round to its Games through its declared owner, a family with none is refused, and on a synced
// event each Game cancelled opens one GAME_STATUS correction with the request's note.

const EVENT_ID = 'event-1';
const NOW = new Date('2027-04-10T12:00:00.000Z');
const NOTE = 'The league called the week\'s last round off.';
const ADMIN = { userId: 'admin-1', note: NOTE };

/** A round of two Games not yet played, unless the test says otherwise. */
const OPEN_ROUND: readonly RoundCallOffGame[] = [{ gameId: 'game-1', status: MatchStatus.SCHEDULED }, { gameId: 'game-2', status: MatchStatus.SCHEDULED }];

interface EntrySetup {
  family?: ScoringFamily;
  isTest?: boolean;
  plan?: RoundCallOffPlan;
  /** The Games the owner's write answers it cancelled; the plan's Games unless given. */
  cancelled?: readonly string[];
  standing?: readonly StandingAdminOverride[];
  event?: boolean;
}

function entry({ family = ScoringFamily.HEAD_TO_HEAD, isTest = false, plan = { refusal: null, games: OPEN_ROUND }, cancelled, standing = [], event = true }: EntrySetup = {}) {
  const steps: string[] = [];
  const callOffRound = jest.fn(async (_eventId: string, _round: number, _source: FactSource, _at: Date) => {
    steps.push('write');
    return { gameIds: cancelled ?? (plan.games ?? []).flatMap((game) => (game.gameId === null ? [] : [game.gameId])) };
  });
  const owner: RoundCallOffOwner = {
    roundToCallOff: async () => { steps.push('read round'); return plan; },
    callOffRound,
    writeGameStatus: async () => undefined,
  };
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  const overrides = {
    lock: async () => { steps.push('lock'); },
    open: async () => { throw new Error('A call-off opens its overrides together.'); },
    openMany: async (openings: readonly AdminOverrideEntry[]) => { opened.push(...openings.map(({ subject, kind, note }) => ({ subject, kind, note }))); },
    closeByAdmin: async () => true,
    closeManyByAdmin: async (): Promise<string[]> => [],
  };
  const scoringEvent = { id: EVENT_ID, sport: Sport.BASKETBALL, scoringFamily: family } satisfies SportEventScoringFamily;
  const countOnEvent = jest.fn(async (_eventId: string, _statuses: readonly ContestStatus[]): Promise<ContestReach> => ({ contests: 2, leagues: 1 }));
  const callOffs = new RoundCallOffEntry({
    years: OPEN_CHAMPIONSHIP_YEARS,
    sportEvents: {
      findScoringFamily: async (id) => (event && id === EVENT_ID ? scoringEvent : null),
      findHandEntryState: async () => ({ testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.SCORES] }),
    },
    rounds: { findIdByNumber: async (_sportEventId, roundNumber) => ([1, 2].includes(roundNumber) ? `round-${String(roundNumber)}` : null) },
    owners: { [ScoringFamily.HEAD_TO_HEAD]: owner, [ScoringFamily.STROKE_PLAY]: owner, [ScoringFamily.FINISH_POSITION]: null },
    contests: { countOnEvent },
    overrides: { standingOverridesOf: async (keys) => standing.filter((each) => keys.some((key) => key.subjectId === each.subjectId)) },
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
    now: () => NOW,
  });
  return { callOffs, callOffRound, opened, steps, countOnEvent };
}

/** The feed's CANCELLED a correction held out: what its removal would write back. */
const HELD_CANCELLED = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS].toStored(MatchStatus.CANCELLED);

const statusCorrection = (gameId: string, overrides: Partial<StandingAdminOverride> = {}) => standingOverrideOn(gameId, {
  id: `override-${gameId}`, kind: AdminOverrideKind.CORRECTION, ...overrides, ...factAt(AdminOverrideFact.GAME_STATUS, { sportEventId: EVENT_ID, gameId }),
});

describe('RoundCallOffEntry.read', () => {
  it('offers a round of two open Games on a synced event, with a note required, reaching both Games and the event\'s unended contests', async () => {
    const { callOffs, countOnEvent } = entry();

    const read = await callOffs.read(EVENT_ID, 2);

    expect(read).toEqual({ roundNumber: 2, refusal: null, noteRequired: true, consequence: { reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount: 2, contests: { contests: 2, leagues: 1 } } });
    expect(countOnEvent).toHaveBeenCalledWith(EVENT_ID, ['DRAFT', 'OPEN', 'ACTIVE']);
  });

  it('answers ROUND_CALL_OFF_NOT_SUPPORTED for a family that declares no call-off, the owner\'s own refusal, ADMIN_OVERRIDE_SAME_AS_FEED for a round already called off, and a note required on a test event as on any', async () => {
    const race = await entry({ family: ScoringFamily.FINISH_POSITION }).callOffs.read(EVENT_ID, 1);
    const played = await entry({ plan: { refusal: { code: 'MATCH_ALREADY_PLAYED', status: 409, message: 'Played.' }, games: null } }).callOffs.read(EVENT_ID, 1);
    const calledOff = await entry({ plan: { refusal: null, games: [{ gameId: 'game-1', status: MatchStatus.CANCELLED }] } }).callOffs.read(EVENT_ID, 1);
    const test = await entry({ isTest: true }).callOffs.read(EVENT_ID, 1);

    expect([race, played, calledOff].map(({ refusal, consequence }) => [refusal, consequence.gameCount])).toEqual([['ROUND_CALL_OFF_NOT_SUPPORTED', 0], ['MATCH_ALREADY_PLAYED', 0], ['ADMIN_OVERRIDE_SAME_AS_FEED', 0]]);
    expect([test.refusal, test.noteRequired, test.consequence.gameCount]).toEqual([null, true, 2]);
  });

  it('answers ADMIN_OVERRIDE_REMOVE_TO_RESTORE where a Game holds a correction whose removal would call it off, and refuses an unknown event and round with 404', async () => {
    const kept = statusCorrection('game-1', { heldFeedValue: HELD_CANCELLED });
    const { callOffs } = entry({ standing: [kept] });

    expect((await callOffs.read(EVENT_ID, 1)).refusal).toBe('ADMIN_OVERRIDE_REMOVE_TO_RESTORE');
    await expect(callOffs.read(EVENT_ID, 3)).rejects.toMatchObject({ code: 'ROUND_NOT_FOUND', statusCode: 404 });
    await expect(entry({ event: false }).callOffs.read(EVENT_ID, 1)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('RoundCallOffEntry.callOff', () => {
  it('takes the event\'s lock before reading the round, writes through the family\'s owner as the admin with the note, and opens one CORRECTION per Game cancelled', async () => {
    const { callOffs, callOffRound, opened, steps } = entry();

    const answer = await callOffs.callOff(EVENT_ID, 2, ADMIN);

    expect(answer).toEqual({ reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount: 2, contests: { contests: 2, leagues: 1 } });
    expect(steps).toEqual(['lock', 'read round', 'write']);
    expect(callOffRound).toHaveBeenCalledWith(EVENT_ID, 2, { kind: 'ADMIN', userId: 'admin-1', note: NOTE }, NOW);
    expect(opened).toEqual(['game-1', 'game-2'].map((subjectId) => ({ subject: { fact: AdminOverrideFact.GAME_STATUS, subjectId }, kind: AdminOverrideKind.CORRECTION, note: NOTE })));
  });

  it('opens a correction on a Game the call-off created, a field round never played, decided over its first status', async () => {
    const { callOffs, opened } = entry({ family: ScoringFamily.STROKE_PLAY, plan: { refusal: null, games: [{ gameId: null, status: MatchStatus.SCHEDULED }] }, cancelled: ['field-game-4'] });

    await callOffs.callOff(EVENT_ID, 2, ADMIN);

    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.GAME_STATUS, subjectId: 'field-game-4' }, kind: AdminOverrideKind.CORRECTION, note: NOTE }]);
  });

  it('takes a call-off on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same overrides', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.callOffs.callOff(EVENT_ID, 1, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await test.callOffs.callOff(EVENT_ID, 1, ADMIN);
    await synced.callOffs.callOff(EVENT_ID, 1, ADMIN);

    expect(test.opened.length).toBeGreaterThan(0);
    expect(test.opened).toEqual(synced.opened);
  });

  it('refuses with the code its read answers, writing nothing: an unsupported family, no note, the owner\'s refusal, a round already called off and a Game whose correction calls it off', async () => {
    const refusals = await Promise.all([
      entry({ family: ScoringFamily.FINISH_POSITION }).callOffs.callOff(EVENT_ID, 1, ADMIN),
      entry().callOffs.callOff(EVENT_ID, 1, { userId: 'admin-1', note: null }),
      entry({ plan: { refusal: { code: 'MATCH_IN_BRACKET', status: 422, message: 'A knockout.' }, games: null } }).callOffs.callOff(EVENT_ID, 1, ADMIN),
      entry({ plan: { refusal: null, games: [{ gameId: 'game-1', status: MatchStatus.CANCELLED }] } }).callOffs.callOff(EVENT_ID, 1, ADMIN),
      entry({ standing: [statusCorrection('game-2', { heldFeedValue: HELD_CANCELLED })] }).callOffs.callOff(EVENT_ID, 1, ADMIN),
    ].map((call) => call.then(() => null, (error: unknown) => error)));

    expect(refusals).toEqual([
      expect.objectContaining({ code: 'ROUND_CALL_OFF_NOT_SUPPORTED', statusCode: 422 }),
      expect.objectContaining({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 }),
      expect.objectContaining({ code: 'MATCH_IN_BRACKET', statusCode: 422 }),
      expect.objectContaining({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 }),
      expect.objectContaining({ code: 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', statusCode: 409 }),
    ]);
  });

  it('supersedes a Game\'s standing correction that holds it scheduled, opening the call-off\'s in its place', async () => {
    const { callOffs, opened } = entry({ standing: [statusCorrection('game-1')] });

    await callOffs.callOff(EVENT_ID, 1, ADMIN);

    expect(opened.map(({ subject }) => subject.subjectId)).toEqual(['game-1', 'game-2']);
  });
});

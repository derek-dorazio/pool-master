import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sport } from '@poolmaster/contract';
import { enumLabel, sportWord } from '@poolmaster/contract/display-strings';
import type { AdminOverrideResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { dismissAllToasts, Toaster } from '@/features/shared/ui';
import { AdminOverrideConfirm } from './admin-override-confirm';
import { ADMIN_OVERRIDE_WORDS } from './admin-override-text';
import type { AdminOverrideAction } from './use-admin-overrides';

// The confirm of one action on a root admin's override (#3281): it words the consequence the API
// answers for that action, in the value's own shape, and offers Yes only once that answer is in.

const mocks = vi.hoisted(() => ({
  getAdminOverride: vi.fn(),
  removeAdminOverride: vi.fn(),
  putBackAdminOverrideValue: vi.fn(),
}));

bindApiMocks(mocks);

type Override = AdminOverrideResponse['adminOverride'];
const TEST_ID = 'confirm';
const KICKOFF = { fact: 'GAME_KICKOFF' as const, kickoff: '2026-11-22T18:00:00.000Z', precision: 'DATE_TIME' as const };
const quarters = (...scores: number[]) => ({
  fact: 'GAME_PERIOD_SCORES' as const,
  periods: scores.map((score, index) => ({ kind: 'REGULAR' as const, periodNumber: index + 1, score })),
});

function override(overrides: Partial<Override>): AdminOverrideResponse {
  return {
    adminOverride: {
      id: 'override-1', fact: 'GAME_KICKOFF', kind: 'FILL', status: 'OPEN', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-1' },
      note: 'From the league site', enteredBy: { id: 'admin-1', displayName: 'Ada Admin' }, enteredAt: '2026-11-20T12:00:00.000Z',
      value: KICKOFF, heldFeedValue: null, heldFeedValueAt: null, periodsDifferingFromFeed: [],
      keptAgainstFeedValue: null, closeReason: null, closedValue: null, actions: [], yearClosed: false,
      ...overrides,
    },
  };
}

function openConfirm(action: AdminOverrideAction, onClose = vi.fn(), sport: Sport = Sport.FOOTBALL) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminOverrideConfirm action={action} onClose={onClose} open overrideId="override-1" sport={sport} testId={TEST_ID} />
      <Toaster />
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => {
  vi.clearAllMocks();
  dismissAllToasts();
});

/** The automatic Re-settle the API names for a change on a settled result: counts only. */
const RESETTLE = { seasonSlotId: 'slot-1', resettles: { contests: 3, leagues: 2 } };

describe('AdminOverrideConfirm', () => {
  it('says removing a fill clears the value, names who entered it, and removes it on Yes with no note asked', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-1' }, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your value is cleared, and the feed\'s next sync writes whatever it sends.');
    expect(consequence).not.toHaveTextContent('settles again');
    expect(screen.getByTestId(`${TEST_ID}-kind`)).toHaveTextContent('Admin · Fill');
    expect(screen.queryByTestId(`${TEST_ID}-kept`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${TEST_ID}-who`)).toHaveTextContent('Ada Admin');
    expect(screen.getByTestId(`${TEST_ID}-who`)).toHaveTextContent('“From the league site”');
    expect(screen.queryByTestId(`${TEST_ID}-note`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(mocks.removeAdminOverride).toHaveBeenCalledWith(expect.objectContaining({ path: { overrideId: 'override-1' } })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('names the contests played on a cleared fill, as the API counts them for a week\'s poll', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: 2, automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [remove] }) });
    openConfirm('REMOVE_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('2 contests are played on it and lose their games until then.');
  });

  it('removes a Season\'s stated schedule on Yes, and closes once the API answers its Season', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null };
    const season = { subject: 'SEASON' as const, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'SEASON_SCHEDULE_STATE', where: season, value: { fact: 'SEASON_SCHEDULE_STATE', scheduleState: 'COMPLETE' }, actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: season, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('Your value is cleared');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('removes a Season slot\'s entered start on Yes, and closes once the API answers its slot', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: null };
    const slot = { subject: 'SEASON_SLOT' as const, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'SEASON_SLOT_START', where: slot, value: { fact: 'SEASON_SLOT_START', startsAt: '2027-04-08T12:40:00.000Z', precision: 'DATE_TIME' }, actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: slot, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('Your value is cleared');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('words the automatic Re-settle the API names for clearing a fill on a settled result, with its counts and who is emailed, and toasts when the Re-settle it queued is due', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'CLEARS_VALUE' as const, contestCount: null, automaticResettle: RESETTLE };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'GAME', sportEventId: 'event-1', gameId: 'game-1' }, consequence: remove, resettleQueued: { seasonSlotId: 'slot-1', dueAt: '2026-11-22T18:30:00.000Z' } } });
    openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('whatever it sends. Contests have settled on this result, so its slot settles again by itself after the change, reaching 3 contests in 2 leagues.');
    expect(consequence).toHaveTextContent('The root admins are emailed how it ended');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    expect(await screen.findByText(/Re-settle queued at/)).toHaveTextContent(/2026/);
  });

  it('offers no Yes on a value whose championship year closed, saying why from the API\'s answer', async () => {
    mocks.getAdminOverride.mockResolvedValue({ data: override({ yearClosed: true, actions: [] }) });
    openConfirm('REMOVE_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-not-offered`)).toHaveTextContent('That championship year is over');
    expect(screen.getByTestId(`${TEST_ID}-confirm`)).toBeDisabled();
  });

  it('says a removed correction stays until the feed is asked, with no feed value named when the feed has sent none', async () => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'GAME_PERIOD_SCORES', kind: 'CORRECTION', status: 'KEPT_OVER_FEED', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, value: quarters(7, 3), enteredBy: null, actions: [{ action: 'REMOVE_OVERRIDE', removal: 'SYNCS_FEED' as const, feedValue: null, automaticResettle: null }] }),
    });
    openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your value stays until that sync writes the feed\'s.');
    expect(consequence).not.toHaveTextContent('which last sent');
    expect(screen.getByTestId(`${TEST_ID}-kind`)).toHaveTextContent('Admin · Correction');
    expect(screen.getByTestId(`${TEST_ID}-kept`)).toHaveTextContent('Kept over feed');
    expect(screen.getByTestId(`${TEST_ID}-who`)).not.toHaveTextContent('Ada Admin');
  });

  it('says a removed correction whose feed value is held writes the value the feed last sent, with when, and the Re-settle it causes', async () => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'GAME_PERIOD_SCORES', kind: 'CORRECTION', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, value: quarters(7, 3), actions: [{ action: 'REMOVE_OVERRIDE', removal: 'WRITES_HELD_FEED_VALUE' as const, feedValue: quarters(7, 3, 12), feedValueAt: '2026-11-22T18:30:00.000Z', automaticResettle: RESETTLE }] }),
    });
    openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your correction is closed, and the value the feed last sent');
    expect(consequence).toHaveTextContent(/sent .*2026.*\) is written now\./);
    expect(consequence).toHaveTextContent('its slot settles again by itself after the change, reaching 3 contests in 2 leagues.');
    expect(consequence).not.toHaveTextContent('the feed is asked for this event now');
  });

  it('says a removed correction of a participant\'s name with no feed value held stays until the feed next writes it, naming no time, and removes it on Yes', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'FEEDS_NEXT_WRITE' as const, automaticResettle: null };
    const participant = { subject: 'PARTICIPANT' as const, sportLeagueId: 'league-1', participantId: 'participant-1' };
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'PARTICIPANT_NAME', kind: 'CORRECTION', where: participant, value: { fact: 'PARTICIPANT_NAME', name: 'Ludvig Åberg', firstName: 'Ludvig', lastName: 'Åberg' }, actions: [remove] }),
    });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: participant, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your correction is closed. Your value stays until the feed next writes it, which can\'t be asked for now.');
    expect(consequence).not.toHaveTextContent(/sent .*2026/);
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('says a removed correction of an event\'s venue writes the venue the feed last sent, naming it, and removes it on Yes', async () => {
    const event = { subject: 'EVENT' as const, sportLeagueId: 'league-1', sportEventId: 'event-1' };
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'WRITES_HELD_FEED_VALUE' as const, feedValue: { fact: 'EVENT_VENUE' as const, venue: 'Royal Portrush' }, feedValueAt: '2026-11-22T18:30:00.000Z', automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'EVENT_VENUE', kind: 'CORRECTION', where: event, value: { fact: 'EVENT_VENUE', venue: 'Royal Troon' }, actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: event, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('the value the feed last sent (Royal Portrush, sent');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('says a removed correction of an event\'s location writes the location the feed last sent, naming it', async () => {
    const event = { subject: 'EVENT' as const, sportLeagueId: 'league-1', sportEventId: 'event-1' };
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'WRITES_HELD_FEED_VALUE' as const, feedValue: { fact: 'EVENT_LOCATION' as const, location: 'Portrush, Northern Ireland' }, feedValueAt: '2026-11-22T18:30:00.000Z', automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'EVENT_LOCATION', kind: 'CORRECTION', where: event, value: { fact: 'EVENT_LOCATION', location: 'Troon, Scotland' }, actions: [remove] }) });
    openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('the value the feed last sent (Portrush, Northern Ireland, sent');
  });

  it('says a removed correction of an event\'s name asks the feed now, naming the name it last sent', async () => {
    const event = { subject: 'EVENT' as const, sportLeagueId: 'league-1', sportEventId: 'event-1' };
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'EVENT_NAME', kind: 'CORRECTION', where: event, value: { fact: 'EVENT_NAME', name: 'The 153rd Open' }, actions: [{ action: 'REMOVE_OVERRIDE', removal: 'SYNCS_FEED' as const, feedValue: { fact: 'EVENT_NAME' as const, name: 'The Open' }, automaticResettle: null }] }),
    });
    openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('which last sent The Open.');
  });

  it.each([
    [{ fact: 'STROKE_PLAY_ROUND' as const, strokes: 69, scoreToPar: -3, thru: 18, status: 'FINISHED' as const }, { fact: 'STROKE_PLAY_ROUND' as const, strokes: 70, scoreToPar: -2, thru: null, status: null }, 'Your value stays over the feed\'s 70 strokes · -2 to par.'],
    [{ fact: 'STROKE_PLAY_ROUND' as const, strokes: 69, scoreToPar: -3, thru: 18, status: 'FINISHED' as const }, { fact: 'STROKE_PLAY_ROUND' as const, strokes: 35, scoreToPar: -1, thru: 9, status: null }, 'Your value stays over the feed\'s 35 strokes · -1 to par · thru 9.'],
  ])('words a golfer\'s round kept over the feed\'s %o as its strokes, to par and the holes played while it is being played', async (value, keptAgainst, sentence) => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'STROKE_PLAY_ROUND', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, value, heldFeedValue: keptAgainst, actions: [{ action: 'KEEP_OVERRIDE' as const, keptAgainst }] }),
    });
    openConfirm('KEEP_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent(sentence);
  });

  it('words a player\'s box score stat kept over the feed\'s as its number', async () => {
    const keptAgainst = { fact: 'GAME_PLAYER_STAT' as const, value: 112 };
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'GAME_PLAYER_STAT', where: { subject: 'GAME_PLAYER_STAT', sportEventId: 'event-1', gameId: 'game-1', participantId: 'player-1', stat: 'RUSHING_YARDS' }, value: { fact: 'GAME_PLAYER_STAT', value: 121 }, heldFeedValue: keptAgainst, actions: [{ action: 'KEEP_OVERRIDE' as const, keptAgainst }] }),
    });
    openConfirm('KEEP_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('Your value stays over the feed\'s 112.');
  });

  it.each([
    [{ fact: 'RACE_RESULT' as const, status: 'FINISHED' as const, position: 3 }, { fact: 'RACE_RESULT' as const, status: 'FINISHED' as const, position: 2 }, 'Your value stays over the feed\'s Place 2 · Finished.'],
    [{ fact: 'RACE_RESULT' as const, status: 'FINISHED' as const, position: 3 }, { fact: 'RACE_RESULT' as const, status: 'DID_NOT_FINISH' as const, position: null }, 'Your value stays over the feed\'s Did not finish.'],
  ])('words a runner\'s race result kept over the feed\'s %o as its place where it has one and how its race ended', async (value, keptAgainst, sentence) => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'RACE_RESULT', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, value, heldFeedValue: keptAgainst, actions: [{ action: 'KEEP_OVERRIDE' as const, keptAgainst }] }),
    });
    openConfirm('KEEP_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent(sentence);
  });

  it.each([
    [true, true],
    [false, false],
  ])('says a removed status correction the feed holds nothing against writes the starting status now, naming it (sync queued: %s)', async (syncQueued, asksFeed) => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'FIELD_ROW_STATUS', kind: 'CORRECTION', where: { subject: 'FIELD_ROW', sportEventId: 'event-1', sportEventParticipantId: 'row-1' }, value: { fact: 'FIELD_ROW_STATUS', status: 'WITHDRAWN' }, actions: [{ action: 'REMOVE_OVERRIDE', removal: 'WRITES_UNSTATED_VALUE' as const, valueBecomes: { fact: 'FIELD_ROW_STATUS' as const, status: 'ACTIVE' as const }, syncQueued, automaticResettle: null }] }),
    });
    openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your correction is closed and Active, the value it started with, is written now.');
    expect(consequence.textContent.includes('The feed is asked for this event too')).toBe(asksFeed);
  });

  it('says a removed cancellation of a game writes Scheduled now and asks the feed for the event too', async () => {
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: 'GAME_STATUS', kind: 'CORRECTION', value: { fact: 'GAME_STATUS', status: 'CANCELLED' }, actions: [{ action: 'REMOVE_OVERRIDE', removal: 'WRITES_UNSTATED_VALUE' as const, valueBecomes: { fact: 'GAME_STATUS' as const, status: 'SCHEDULED' as const }, syncQueued: true, automaticResettle: null }] }),
    });
    openConfirm('REMOVE_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your correction is closed and Scheduled, the value it started with, is written now.');
    expect(consequence).toHaveTextContent('The feed is asked for this event too');
  });

  it.each([
    [{ fact: 'FIELD_ROW_RANKING' as const, ranking: 7 }, { fact: 'FIELD_ROW_RANKING' as const, ranking: 3 }, 'Your value 7 is written back over the feed\'s 3 as a correction'],
    [{ fact: 'FIELD_ROW_SEED' as const, seedNumber: 4 }, { fact: 'FIELD_ROW_SEED' as const, seedNumber: 1 }, 'Your value 4 is written back over the feed\'s 1 as a correction'],
    [{ fact: 'FIELD_ROW_ODDS_TO_WIN' as const, oddsToWin: 25 }, { fact: 'FIELD_ROW_ODDS_TO_WIN' as const, oddsToWin: 40 }, 'Your value 25 is written back over the feed\'s 40 as a correction'],
    [{ fact: 'FIELD_ROW_STATUS' as const, status: 'ACTIVE' as const }, { fact: 'FIELD_ROW_STATUS' as const, status: 'WITHDRAWN' as const }, 'Your value Active is written back over the feed\'s Withdrawn as a correction'],
    [{ fact: 'FIELD_ROW_PLACE' as const, position: 1, displayPosition: '1' }, { fact: 'FIELD_ROW_PLACE' as const, position: 2, displayPosition: 'T2' }, 'Your value 1 is written back over the feed\'s T2 as a correction'],
  // Wording only: the API offers putting a value back for the status alone (ranking, seed and odds
  // are fills, never corrected; a place is a correction too), but every fact's value is worded the same way wherever it shows.
  ])('words an Event Field row\'s %o as itself in a consequence that names it (status is the one put back for real)', async (valueBecomes, replaces, sentence) => {
    const putBack = { action: 'PUT_VALUE_BACK' as const, valueBecomes, replaces, automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({
      data: override({ fact: valueBecomes.fact, where: { subject: 'FIELD_ROW', sportEventId: 'event-1', sportEventParticipantId: 'row-1' }, value: null, status: 'CLOSED', closeReason: 'FEED_STATED', closedValue: valueBecomes, actions: [putBack] }),
    });
    openConfirm('PUT_VALUE_BACK');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent(sentence);
  });

  it('shows a kickoff as a time when a replaced fill is put back with nothing of the feed\'s to replace, and says the slot settles again', async () => {
    const putBack = { action: 'PUT_VALUE_BACK' as const, valueBecomes: KICKOFF, replaces: null, automaticResettle: RESETTLE };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ status: 'CLOSED', closeReason: 'FEED_STATED', closedValue: KICKOFF, actions: [putBack] }) });
    mocks.putBackAdminOverrideValue.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: { subject: 'FIELD_ROW', sportEventId: 'event-1', sportEventParticipantId: 'row-1' }, consequence: putBack, resettleQueued: null } });
    openConfirm('PUT_VALUE_BACK');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent(/Your value .*2026.* is written back as a correction/);
    expect(consequence).not.toHaveTextContent('over the feed\'s');
    expect(consequence).toHaveTextContent('its slot settles again by itself');
    expect(screen.getByTestId(`${TEST_ID}-confirm`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`${TEST_ID}-note`), { target: { value: 'The league moved it back.' } });
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(mocks.putBackAdminOverrideValue).toHaveBeenCalledWith(expect.objectContaining({ body: { note: 'The league moved it back.' } })));
  });

  it.each([
    [Sport.SOCCER, `1 (${String(sportWord(Sport.SOCCER, 'shootout'))} 4)`],
    [Sport.HOCKEY, `1 (${enumLabel('PeriodKind', 'SHOOTOUT')} 4)`],
  ])('shows a side\'s final score with its shoot-out kicks apart, by the sport\'s own word for a shoot-out or the period\'s where it has none (%s), when a replaced fill is put back over the feed\'s', async (sport, shown) => {
    const final = (score: number, shootoutScore: number | null) => ({ fact: 'GAME_SIDE_SCORE' as const, score, shootoutScore });
    const putBack = { action: 'PUT_VALUE_BACK' as const, valueBecomes: final(1, 4), replaces: final(2, null), automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'GAME_SIDE_SCORE', where: { subject: 'GAME_SIDE', sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 }, value: final(2, null), status: 'CLOSED', closeReason: 'FEED_STATED', closedValue: final(1, 4), actions: [putBack] }) });
    openConfirm('PUT_VALUE_BACK', vi.fn(), sport);

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent(shown);
    expect(consequence).toHaveTextContent('2');
  });

  it('says a removed hand-placed tier is calculated again for its row by the automatic tiering, and removes it on Yes', async () => {
    const remove = { action: 'REMOVE_OVERRIDE' as const, removal: 'RECALCULATES' as const, automaticResettle: null };
    const valuation = { subject: 'SLOT_VALUATION' as const, sportEventId: 'event-1', sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1' };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: 'SLOT_VALUATION_TIER', where: valuation, value: { fact: 'SLOT_VALUATION_TIER', tierKey: 'tier-2' }, actions: [remove] }) });
    mocks.removeAdminOverride.mockResolvedValue({ data: { adminOverrideId: 'override-1', where: valuation, consequence: remove, resettleQueued: null } });
    const onClose = openConfirm('REMOVE_OVERRIDE', vi.fn(), Sport.GOLF);

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('Your value is closed, and this row\'s tier is calculated again now by the event\'s automatic tiering.');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows a hand-set tier as its stored value when a replaced one is put back over the calculation\'s', async () => {
    const valueBecomes = { fact: 'SLOT_VALUATION_TIER' as const, tierKey: 'tier-1' };
    const replaces = { fact: 'SLOT_VALUATION_TIER' as const, tierKey: 'tier-3' };
    const putBack = { action: 'PUT_VALUE_BACK' as const, valueBecomes, replaces, automaticResettle: null };
    mocks.getAdminOverride.mockResolvedValue({ data: override({ fact: valueBecomes.fact, where: { subject: 'SLOT_VALUATION', sportEventId: 'event-1', sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1' }, value: valueBecomes, status: 'CLOSED', closeReason: 'FEED_STATED', closedValue: replaces, actions: [putBack] }) });
    openConfirm('PUT_VALUE_BACK', vi.fn(), Sport.GOLF);

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your value tier-1 is written back');
    expect(consequence).toHaveTextContent('over the feed\'s tier-3');
  });

  it.each([
    ['whether a Season\'s schedule is complete', { fact: 'SEASON_SCHEDULE_STATE' as const, scheduleState: 'COMPLETE' as const }, enumLabel('SeasonScheduleState', 'COMPLETE')],
    ['a slot\'s start as a time', { fact: 'SEASON_SLOT_START' as const, startsAt: '2027-04-08T12:40:00.000Z', precision: 'DATE_TIME' as const }, '2027'],
    ['a participant\'s name', { fact: 'PARTICIPANT_NAME' as const, name: 'Ludvig Åberg', firstName: 'Ludvig', lastName: 'Åberg' }, 'Ludvig Åberg'],
    ['a participant\'s nationality', { fact: 'PARTICIPANT_NATIONALITY' as const, nationality: 'SWE' }, 'SWE'],
    ['a participant\'s status', { fact: 'PARTICIPANT_STATUS' as const, status: 'INACTIVE' as const }, enumLabel('ParticipantStatus', 'INACTIVE')],
  ])('names the feed\'s value an entry is kept over in the words of its fact: %s', async (_, keptAgainst, words) => {
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [{ action: 'KEEP_OVERRIDE', keptAgainst }] }) });
    openConfirm('KEEP_OVERRIDE');

    const consequence = await screen.findByTestId(`${TEST_ID}-consequence`);
    expect(consequence).toHaveTextContent('Your value stays over the feed\'s');
    expect(consequence).toHaveTextContent(words);
  });

  it('offers no Yes on an action the entry no longer offers, and says so', async () => {
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [] }) });
    openConfirm('REMOVE_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-not-offered`)).toHaveTextContent(ADMIN_OVERRIDE_WORDS.notOffered);
    expect(screen.getByTestId(`${TEST_ID}-confirm`)).toBeDisabled();
  });

  it('stays open with the reason when the API refuses the action', async () => {
    mocks.getAdminOverride.mockResolvedValue({ data: override({ actions: [{ action: 'REMOVE_OVERRIDE', removal: 'CLEARS_VALUE', contestCount: 1, automaticResettle: null }] }) });
    mocks.removeAdminOverride.mockResolvedValue({ error: { error: { code: 'CHAMPIONSHIP_YEAR_CLOSED', kind: 'CONFLICT', message: 'Closed.' } }, response: { status: 409 } });
    const onClose = openConfirm('REMOVE_OVERRIDE');

    expect(await screen.findByTestId(`${TEST_ID}-consequence`)).toHaveTextContent('1 contest is played on it');
    fireEvent.click(screen.getByTestId(`${TEST_ID}-confirm`));

    expect(await screen.findByText(/That championship year is over/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers no Yes while the entry cannot be read, and says so', async () => {
    mocks.getAdminOverride.mockRejectedValue(new Error('No such entry.'));
    openConfirm('REMOVE_OVERRIDE');

    expect(await screen.findByText(/No such entry\.|We could not load this entry\./)).toBeInTheDocument();
    expect(screen.getByTestId(`${TEST_ID}-confirm`)).toBeDisabled();
    expect(screen.queryByTestId(`${TEST_ID}-consequence`)).not.toBeInTheDocument();
  });
});

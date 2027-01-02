import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlotStatusMoveConsequenceDto, SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { chooseSlotAction, competition, coveredBy, openSlotMenu, phase, renderSeasonSlots, season, slot, type Slot } from './test/season-slot-fixtures';
import { useSportEventQuery } from './use-sport-event';
import { buildLeagueNeedsActionFindingsPath } from './sync-findings-links';

// The Season tab's dated list (#3409): one Season's phases and slots, the event down their side,
// and each slot's menu, all as the API states them.

const { getEventMock, getGamesMock, getSeatsMock, listSeasonsMock, readMovesMock, setStatusMock } = vi.hoisted(() => ({ getEventMock: vi.fn(), getGamesMock: vi.fn(), getSeatsMock: vi.fn(), listSeasonsMock: vi.fn(), readMovesMock: vi.fn(), setStatusMock: vi.fn() }));
bindApiMocks({ getEvent: getEventMock, getSeasonSlotBracketSeats: getSeatsMock, getSeasonSlotGames: getGamesMock, listEventSlotStatusMoves: readMovesMock, listSportLeagueSeasons: listSeasonsMock, setEventSlotStatus: setStatusMock });

const ROW = 'root-admin-league-season-slot';
const LIST = 'root-admin-league-season-slots';

function show(...seasons: SportLeagueSeasonDto[]) {
  listSeasonsMock.mockImplementation(() => ({ data: { seasons } }));
  renderSeasonSlots();
}

/** Something on screen that reads the event a slot is played by. */
function EventReader() {
  return <span>{useSportEventQuery('event-1').data?.id}</span>;
}

const current = (slots: Slot[]) => season('s2026', 2026, { isCurrent: true, phases: [phase('REGULAR', [competition('REGULAR', slots)])] });
const row = (id: string) => screen.findByTestId(`${ROW}-${id}`);
const menuItems = () => screen.getAllByRole('menuitem').map((item) => item.textContent);

beforeEach(() => [getEventMock, getGamesMock, getSeatsMock, listSeasonsMock, readMovesMock, setStatusMock].forEach((mock) => mock.mockReset()));

describe('The Season tab\'s dated list', () => {
  it('lists the current Season\'s phases in order, each with its status, and folds the one that is over until it is opened', async () => {
    show(season('s2026', 2026, {
      isCurrent: true,
      phases: [
        phase('REGULAR', [competition('REGULAR', [slot('week-1')])], { status: 'COMPLETED', isOver: true }),
        phase('POSTSEASON', [competition('PLAYOFFS', [slot('final', { slotKind: 'FINAL', name: 'Super Bowl' })])], { status: 'IN_PROGRESS' }),
      ],
    }));

    expect(await row('final')).toHaveTextContent('Super Bowl');
    expect(screen.getAllByRole('rowheader').map((heading) => heading.textContent)).toEqual(['Regular seasonCompleted', 'PostseasonIn progress']);
    expect(screen.queryByTestId(`${ROW}-week-1`)).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId(`${LIST}-phase-REGULAR-toggle`));
    expect(await row('week-1')).toHaveTextContent('Week 1');
    await userEvent.click(screen.getByTestId(`${LIST}-phase-POSTSEASON-toggle`));
    expect(screen.queryByTestId(`${ROW}-final`)).not.toBeInTheDocument();
  });

  it('keeps a phase open that the API does not call over, whatever its status reads', async () => {
    show(season('s2026', 2026, { isCurrent: true, phases: [phase('REGULAR', [competition('REGULAR', [slot('week-1')])], { status: 'COMPLETED', isOver: false })] }));

    expect(await row('week-1')).toBeInTheDocument();
  });

  it('says so where a phase has no slots, and where the league has no Seasons', async () => {
    show(season('s2026', 2026, { isCurrent: true, phases: [phase('PRESEASON', [])] }));
    expect(await screen.findByText('No slots in this phase.')).toBeInTheDocument();
    expect(screen.queryByText('No Seasons for this league.')).not.toBeInTheDocument();
  });

  it('says the league has no Seasons, with no Season to pick', async () => {
    show();
    expect(await screen.findByText('No Seasons for this league.')).toBeInTheDocument();
    expect(screen.queryByTestId(`${LIST}-season`)).not.toBeInTheDocument();
  });

  it('opens on the current Season, and shows another once it is picked', async () => {
    show(
      season('s2027', 2027, { phases: [phase('REGULAR', [competition('REGULAR', [slot('next')])])] }),
      season('s2026', 2026, { isCurrent: true, phases: [phase('REGULAR', [competition('REGULAR', [slot('now')])])] }),
    );

    expect(await row('now')).toBeInTheDocument();
    expect(screen.queryByTestId(`${ROW}-next`)).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByTestId(`${LIST}-season`), 's2027');
    expect(await row('next')).toBeInTheDocument();
    expect(screen.queryByTestId(`${ROW}-now`)).not.toBeInTheDocument();
  });

  it('folds the finished phases of the Season picked, whatever the one before had open', async () => {
    show(
      season('s2026', 2026, { isCurrent: true, phases: [phase('REGULAR', [competition('REGULAR', [slot('now')])])] }),
      season('s2025', 2025, { phases: [phase('REGULAR', [competition('REGULAR', [slot('before')])], { status: 'COMPLETED', isOver: true })] }),
    );
    expect(await row('now')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByTestId(`${LIST}-season`), 's2025');
    await waitFor(() => expect(screen.queryByTestId(`${ROW}-now`)).not.toBeInTheDocument());
    expect(screen.queryByTestId(`${ROW}-before`)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`${LIST}-phase-REGULAR-toggle`));
    expect(await row('before')).toBeInTheDocument();
  });

  it('opens on the latest Season where the league has no current one', async () => {
    show(season('s2027', 2027, { phases: [phase('REGULAR', [competition('REGULAR', [slot('next')])])] }), season('s2026', 2026));

    expect(await row('next')).toBeInTheDocument();
  });

  it('draws an event once beside the slots it covers, by its id, and each slot of its own event apart', async () => {
    const playoffs = coveredBy('event-playoffs', 'NFL Playoffs', { contestCount: 3, autoReleaseOutcome: 'HELD', status: 'DRAFT' });
    show(season('s2026', 2026, {
      isCurrent: true,
      phases: [
        phase('REGULAR', [competition('REGULAR', [slot('week-1', coveredBy('event-1', 'NFL Playoffs', { contestCount: 1, autoReleaseOutcome: 'RELEASED' })), slot('week-2', coveredBy('event-2', 'NFL Playoffs'))])]),
        phase('POSTSEASON', [competition('PLAYOFFS', [slot('wild-card', playoffs), slot('divisional', playoffs), slot('free')])]),
      ],
    }));

    expect(await screen.findByTestId(`${ROW}-wild-card-event`)).toHaveAttribute('rowspan', '2');
    expect(screen.getByTestId(`${ROW}-wild-card-event`)).toHaveTextContent('NFL PlayoffsDraft3 contests · release held');
    expect(screen.getByTestId(`${ROW}-wild-card-event-link`)).toHaveAttribute('href', '/manage/sports/football/events/event-playoffs');
    expect(screen.queryByTestId(`${ROW}-divisional-event`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${ROW}-week-1-event`)).toHaveAttribute('rowspan', '1');
    expect(screen.getByTestId(`${ROW}-week-1-event`)).toHaveTextContent(/1 contest$/);
    expect(screen.getByTestId(`${ROW}-week-2-event`)).toHaveTextContent('0 contests');
    expect(screen.getByTestId(`${ROW}-free-event`)).toHaveTextContent('No event yet');
  });

  it('spans an event across the two competitions it covers in a run, and names each slot\'s competition where its phase plays several', async () => {
    const weekend = coveredBy('event-weekend', 'Championship weekend');
    show(season('s2026', 2026, {
      isCurrent: true,
      phases: [
        phase('REGULAR', [competition('REGULAR', [slot('week-1')])]),
        phase('POSTSEASON', [competition('CFP', [slot('cfp', weekend)]), competition('BOWLS', [slot('bowl', weekend)])]),
      ],
    }));

    expect(await screen.findByTestId(`${ROW}-cfp-event`)).toHaveAttribute('rowspan', '2');
    expect(await row('cfp')).toHaveTextContent('CFP');
    expect(await row('bowl')).toHaveTextContent('BOWLS');
    expect(await row('week-1')).not.toHaveTextContent('REGULAR');
  });

  it('gives a slot\'s own dates, its window\'s until a game dates it, and says which have none or need theirs', async () => {
    const window = { startsAt: '2026-12-18T18:00:00.000Z', endsAt: '2026-12-21T18:00:00.000Z', status: 'TENTATIVE' as const };
    show(current([
      slot('played', { startsAt: '2026-09-10T18:00:00.000Z', endsAt: '2026-09-14T18:00:00.000Z', window }),
      slot('guessed', { window, needsDates: true }),
      slot('undated'),
    ]));

    expect(await row('played')).toHaveTextContent('Sep 10, 2026 – Sep 14, 2026');
    expect(await row('guessed')).toHaveTextContent('Dec 18, 2026 – Dec 21, 2026Needs dates');
    expect(await row('undated')).toHaveTextContent('No dates yet');
    expect(screen.queryByTestId(`${ROW}-undated-needs-dates`)).not.toBeInTheDocument();
  });

  it('shows each slot\'s status, marks a test slot by its label, and links a slot to its event\'s Slots tab only where an event plays it', async () => {
    show(current([slot('covered', { ...coveredBy('event-1', 'Week 1'), status: 'IN_PROGRESS' }), slot('test', { isTestData: true, label: 'QA A' })]));

    expect(await screen.findByTestId(`${ROW}-covered-status`)).toHaveTextContent('In progress');
    expect(screen.getByTestId(`${ROW}-covered-link`)).toHaveAttribute('href', '/manage/sports/football/events/event-1/slots');
    expect(await row('test')).toHaveTextContent('Week 1 (QA A)');
    expect(screen.queryByTestId(`${ROW}-test-link`)).not.toBeInTheDocument();
  });

  it('counts a slot\'s issues as the API does, linking to the league\'s findings that need an action, and shows none for none', async () => {
    show(current([slot('flagged', { openFindingCount: 2 }), slot('clear')]));

    const issues = await screen.findByTestId(`${ROW}-flagged-issues`);
    expect(issues).toHaveTextContent('2 issues');
    expect(issues).toHaveAttribute('href', buildLeagueNeedsActionFindingsPath('league-1'));
    expect(screen.queryByTestId(`${ROW}-clear-issues`)).not.toBeInTheDocument();
  });

  it('says it could not load the Seasons and offers to try again', async () => {
    listSeasonsMock.mockImplementation(() => ({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'No.' } }, response: { status: 500 } }));
    renderSeasonSlots();

    expect(await screen.findByText(/We could not load the league's Seasons right now\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('A slot\'s actions on the Season tab', () => {
  it('offers the status moves the API sends, in its words, then the dialogs the slot takes', async () => {
    show(current([slot('week', {
      ...coveredBy('event-1', 'Week 1'), allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
      placedByWindow: true, windowRefusal: null, bracketSeatCount: 4, placedByConfirmedGames: true,
    })]));

    await openSlotMenu('week');
    expect(menuItems()).toEqual(['Start', 'Complete', 'Cancel slot', 'Change window', 'Seeds', 'Games']);
  });

  it('draws only the moves the API still allows, and no menu on a slot with nothing to do', async () => {
    show(current([slot('started', { ...coveredBy('event-1', 'Week 1'), status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED'] }), slot('done')]));

    await openSlotMenu('started');
    expect(menuItems()).toEqual(['Complete']);
    expect(screen.queryByTestId(`${ROW}-done-actions`)).not.toBeInTheDocument();
  });

  it('holds Change window with the API\'s reason once the slot has finished', async () => {
    show(current([slot('week', { placedByWindow: true, windowRefusal: 'SEASON_SLOT_WINDOW_LOCKED' })]));

    await chooseSlotAction('week', 'window');
    expect(screen.getByTestId(`${ROW}-week-window`)).toHaveTextContent('It has finished, so its window is locked.');
    expect(screen.queryByTestId('root-admin-season-slot-dialog')).not.toBeInTheDocument();
  });

  it('opens the dialog each action names', async () => {
    getSeatsMock.mockImplementation(() => new Promise(() => undefined));
    getGamesMock.mockImplementation(() => new Promise(() => undefined));
    show(current([slot('week', { placedByWindow: true, windowRefusal: null, bracketSeatCount: 4, placedByConfirmedGames: true })]));

    for (const [action, title] of [['window', 'Week 1: window'], ['seeds', 'Week 1 · Seeds'], ['games', 'Week 1: games']] as const) {
      await chooseSlotAction('week', action);
      expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
  });

  const complete: SlotStatusMoveConsequenceDto = {
    toStatus: 'COMPLETED', resultsFinal: true, matches: 4, matchesNotDecided: 0, settles: { contests: 9, leagues: 6 }, finishes: { contests: 0, leagues: 0 },
    eventMayStillBeMade: false, eventBecomes: null, undoable: false,
  };
  const live = () => current([slot('week', { ...coveredBy('event-1', 'Week 1'), status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] })]);

  it('asks before a move with what the API says it will do, then sets it and reads the Seasons and the event again', async () => {
    readMovesMock.mockImplementation(() => ({ data: { moves: [complete] } }));
    setStatusMock.mockImplementation(() => ({ data: { slot: slot('week') } }));
    getEventMock.mockImplementation(() => ({ data: { event: { id: 'event-1' } } }));
    listSeasonsMock.mockImplementation(() => ({ data: { seasons: [live()] } }));
    renderSeasonSlots(<EventReader />);
    await waitFor(() => expect(getEventMock).toHaveBeenCalledTimes(1));

    await chooseSlotAction('week', 'set-completed');
    const question = await screen.findByRole('dialog', { name: 'Complete Week 1?' });
    expect(await within(question).findByText(/Completing settles 9 contests in 6 leagues\./)).toBeInTheDocument();
    expect(setStatusMock).not.toHaveBeenCalled();
    await userEvent.click(within(question).getByRole('button', { name: 'Complete and settle' }));

    await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1', seasonSlotId: 'week' }, body: { toStatus: 'COMPLETED' } })));
    await waitFor(() => expect(listSeasonsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getEventMock).toHaveBeenCalledTimes(2));
  });

  it('does not take a move the slot no longer allows once the question opens', async () => {
    readMovesMock.mockImplementation(() => ({ data: { moves: [complete] } }));
    show(live());

    await chooseSlotAction('week', 'set-cancelled');
    const question = await screen.findByRole('dialog', { name: 'Cancel Week 1?' });
    expect(await within(question).findByText('The slot can no longer take this status.')).toBeInTheDocument();
    expect(within(question).getByRole('button', { name: 'Cancel slot and settle' })).toBeDisabled();
    await userEvent.click(within(question).getByRole('button', { name: 'Keep the slot' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(setStatusMock).not.toHaveBeenCalled();
  });

  it('says why a refused move was not made', async () => {
    readMovesMock.mockImplementation(() => ({ data: { moves: [complete] } }));
    setStatusMock.mockImplementation(() => ({ error: { error: { code: 'CHAMPIONSHIP_YEAR_CLOSED', kind: 'CONFLICT', message: 'Closed.' } }, response: { status: 409 } }));
    show(live());

    await chooseSlotAction('week', 'set-completed');
    const question = await screen.findByRole('dialog', { name: 'Complete Week 1?' });
    await within(question).findByText(/Completing settles/);
    await userEvent.click(within(question).getByRole('button', { name: 'Complete and settle' }));

    expect(await screen.findByText('That championship year is over: its events and results can no longer be changed.')).toBeInTheDocument();
  });
});

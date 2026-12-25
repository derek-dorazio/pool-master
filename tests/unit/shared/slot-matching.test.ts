import { providerEventGroupOf, earliestStart, gameKickoffOf, seasonSlotEndsBy, slotDatesFromKickoffs, placePlaysByBracket, ProviderSeasonType, seasonPlace, EventGrouping, MatchFormat, SeasonSlotStatus, eventGroupOf, matchProviderSlots, placeSlotsByName, playsOutsideSeason, slotDatesChange, playKeepingTimedStart, timedStartCodes, withTimedStart, SlotKind, SlotWindowStatus, type ProviderPlace, type SyncSeasonSlot, StartPrecision } from '@poolmaster/shared/domain';
import { post, reg, vendor } from '../../support/provider-places';

// The one matcher of a provider's codes and dates to Season slots (league model slices 8 and 13, #2005, #2012).

const slot = (seasonSlotId: string, providerPlace: ProviderPlace | null, dates: Partial<Pick<SyncSeasonSlot, 'startsAt' | 'endsAt' | 'window' | 'status'>> = {}): SyncSeasonSlot => ({
  seasonSlotId, status: dates.status ?? SeasonSlotStatus.SCHEDULED, matchFormat: MatchFormat.HEAD_TO_HEAD, slotDefinitionId: `definition-${seasonSlotId}`, key: seasonSlotId, slotKind: SlotKind.FINAL, slotName: null, providerPlace, linkedCode: null, coveredByTemplate: true, placedByWindow: dates.window !== undefined && dates.window !== null, sportEventId: null, eventGrouping: EventGrouping.ONE_EVENT, competitionGrouping: EventGrouping.ONE_EVENT, testSlot: false, seasonCompetitionId: 'competition', competitionName: null, restOfPhase: false, startsAt: dates.startsAt ?? null, startsAtPrecision: dates.startsAt === undefined ? null : StartPrecision.DATE_TIME, endsAt: dates.endsAt ?? null, endsAtPrecision: dates.endsAt === undefined ? null : StartPrecision.DATE_TIME, datedByGames: false, window: dates.window ?? null, conferenceTeams: null, confirmedGameIds: new Set(), calendarWeek: null,
});
const windowed = (seasonSlotId: string, from: string, to: string, status: SlotWindowStatus = SlotWindowStatus.CONFIRMED) =>
  slot(seasonSlotId, null, { window: { startsAt: new Date(from), endsAt: new Date(to), status } });
const game = (kickoff: string, teams: readonly string[] = ['seed-1', 'seed-2'], gameId?: string) => ({ place: null, startsAt: new Date(kickoff), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(kickoff), endsAtPrecision: StartPrecision.DATE_TIME, teams, ...(gameId !== undefined && { gameIds: [gameId] }) });
const SEEDS = new Set(['seed-1', 'seed-2', 'seed-3', 'seed-4']);
const seeded = () => SEEDS;
/**
 * A REST_OF_PHASE slot as the sync's slot list gives it (#2771): never placed by window, so with no
 * window whatever its row holds (`from` and `to` are the phase's span, which only proposes games to a
 * root admin and is not read here), holding the games confirmed on it (#2349).
 */
const restOf = (seasonSlotId: string, _from: string, _to: string, confirmed: readonly string[] = []) =>
  ({ ...slot(seasonSlotId, null), restOfPhase: true, confirmedGameIds: new Set(confirmed) });
const play = <Place extends ProviderPlace>(place: Place) => ({ place, startsAt: new Date('2027-01-10T18:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-01-11T01:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME });

describe('matchProviderSlots', () => {
  it('matches each play to the slot whose mapping names its season place, and leaves a place no slot maps unmatched', () => {
    const slots = [slot('wild-card', post(1)), slot('divisional', post(2)), slot('golf-name-only', null)];

    const matches = matchProviderSlots([play(post(2)), play(post(4)), play(post(1))], slots);

    expect(matches.matched.map((match) => [match.slot.seasonSlotId, match.play.place, match.fromGames])).toEqual([['divisional', post(2), true], ['wild-card', post(1), true]]);
    expect(matches.unmatched.map((each) => each.place)).toEqual([post(4)]);
  });

  it('matches several games at one mapped place as one match of their slot, holding every game and spanning the first to the last (#2165)', () => {
    const week = seasonPlace(ProviderSeasonType.WHOLE_SEASON, 3);
    const game = (startsAt: string, gameId: string) => ({ place: week, startsAt: new Date(startsAt), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(startsAt), endsAtPrecision: StartPrecision.DATE_TIME, teams: [`${gameId}-home`, `${gameId}-away`], gameIds: [gameId] });
    const late = game('2027-09-19T00:00:00Z', 'late');
    const early = game('2027-09-18T16:00:00Z', 'early');

    const matches = matchProviderSlots([late, early], [slot('week-3', week)]);

    expect(matches.matched.map((match) => [match.slot.seasonSlotId, match.play, match.games])).toEqual([[
      'week-3',
      { place: week, startsAt: early.startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: late.endsAt, endsAtPrecision: StartPrecision.DATE_TIME },
      [late, early],
    ]]);
  });

  it('matches nothing to a slot its provider names by no code, whatever the play\'s code', () => {
    expect(matchProviderSlots([play(vendor('40'))], [slot('masters', null)])).toEqual({ matched: [], unmatched: [play(vendor('40'))], unplaced: [], conflicted: [] });
  });

  it('places a game with no code in the slot whose window holds its kickoff, from inclusive and to exclusive, and its window\'s games between seeds as one play from the first to the last', () => {
    const slots = [
      windowed('quarterfinal', '2026-12-30T10:00:00Z', '2027-01-02T12:00:00Z'),
      windowed('semifinal', '2027-01-14T10:00:00Z', '2027-01-16T12:00:00Z', SlotWindowStatus.TENTATIVE),
      slot('coded', post(1)),
    ];

    const matches = matchProviderSlots([
      game('2027-01-01T21:00:00Z'),
      game('2026-12-30T10:00:00Z'),
      game('2027-01-14T23:00:00Z'),
      game('2027-01-02T12:00:00Z'),
      game('2026-12-27T20:00:00Z'),
    ], slots, seeded);

    expect(matches.matched.map(({ slot: placed, play: placedPlay, fromGames }) => [placed.seasonSlotId, placedPlay.startsAt.toISOString(), placedPlay.endsAt.toISOString(), fromGames])).toEqual([
      ['quarterfinal', '2026-12-30T10:00:00.000Z', '2027-01-01T21:00:00.000Z', true],
      ['semifinal', '2027-01-14T23:00:00.000Z', '2027-01-14T23:00:00.000Z', true],
    ]);
    expect(matches.unplaced.map((each) => each.startsAt.toISOString())).toEqual(['2027-01-02T12:00:00.000Z', '2026-12-27T20:00:00.000Z']);
    expect(matches.unmatched).toEqual([]);
  });

  it('takes a window\'s dates only from games between two seeds: a bowl of unseeded schools, or of one seed, places the event on the slot with the window as its play', () => {
    const firstRound = windowed('first-round', '2026-12-18T10:00:00Z', '2026-12-20T10:00:00Z', SlotWindowStatus.TENTATIVE);
    const bowls = [game('2026-12-19T17:00:00Z', ['other-1', 'other-2']), game('2026-12-19T21:00:00Z', ['seed-1', 'other-3'])];

    expect(matchProviderSlots(bowls, [firstRound], seeded).matched).toEqual([
      { slot: firstRound, play: { place: null, startsAt: new Date('2026-12-18T10:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2026-12-20T10:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME }, fromGames: false, games: [] },
    ]);
    // Before the seeds are placed no game is the event's own.
    expect(matchProviderSlots([game('2026-12-19T17:00:00Z')], [firstRound]).matched.map(({ fromGames }) => fromGames)).toEqual([false]);
    // A game between two seeds in the same window is.
    const placed = matchProviderSlots([...bowls, game('2026-12-19T20:00:00Z', ['seed-3', 'seed-4'])], [firstRound], seeded).matched;
    expect(placed.map(({ play: placed, fromGames }) => [placed.startsAt.toISOString(), placed.endsAt.toISOString(), fromGames]))
      .toEqual([['2026-12-19T20:00:00.000Z', '2026-12-19T20:00:00.000Z', true]]);
  });

  it('ends a slot placed by its date window at the window\'s exclusive end as a time, never as a day, so a matchday ending 10:00 UTC the morning after its last day is not read a day later (#3570)', () => {
    const matchday = windowed('matchday-1', '2026-06-11T10:00:00Z', '2026-06-18T10:00:00Z', SlotWindowStatus.TENTATIVE);

    const placed = matchProviderSlots([game('2026-06-12T19:00:00Z', ['other-1', 'other-2'])], [matchday], seeded).matched.map(({ play }) => play);

    expect(placed).toMatchObject([{ endsAt: new Date('2026-06-18T10:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME }]);
    expect(placed.map((play) => seasonSlotEndsBy(play, 'America/New_York'))).toEqual([new Date('2026-06-18T10:00:00Z')]);
  });

  it('places no game with no code when no slot has a window', () => {
    expect(matchProviderSlots([game('2027-01-01T21:00:00Z')], [slot('coded', post(1))])).toEqual({ matched: [], unmatched: [], unplaced: [game('2027-01-01T21:00:00Z')], conflicted: [] });
  });
});

describe('matchProviderSlots rest of phase: a game with no code is placed only explicitly (#2349)', () => {
  const quarterfinal = windowed('quarterfinal', '2026-12-30T10:00:00Z', '2027-01-02T12:00:00Z');
  const byKickoff = (games: readonly { startsAt: Date }[]) => games.map((each) => each.startsAt.toISOString());

  it('places neither of two games between conference-mates in a title weekend\'s window by its date, a title game and an Army-Navy-style game, until a root admin confirms one on the slot', () => {
    const titleGame = game('2026-12-12T00:00:00Z', ['army', 'tulane'], 'aac-title');
    const rivalryGame = game('2026-12-12T20:00:00Z', ['army', 'navy'], 'army-navy');
    const unconfirmed = restOf('conference-championships', '2026-12-11T10:00:00Z', '2026-12-14T12:00:00Z');

    const before = matchProviderSlots([titleGame, rivalryGame], [unconfirmed]);
    const after = matchProviderSlots([titleGame, rivalryGame], [restOf('conference-championships', '2026-12-11T10:00:00Z', '2026-12-14T12:00:00Z', ['aac-title'])]);

    expect(before.matched).toEqual([]);
    expect(before.unplaced).toEqual([titleGame, rivalryGame]);
    expect(after.matched.map(({ slot: each, games }) => [each.seasonSlotId, byKickoff(games)])).toEqual([['conference-championships', ['2026-12-12T00:00:00.000Z']]]);
    expect(after.unplaced).toEqual([rivalryGame]);
  });

  it('keeps a confirmed game on its slot across syncs wherever the feed dates it, and dates the slot by its confirmed games, from the first to the last', () => {
    const bowls = restOf('bowls', '2026-12-13T10:00:00Z', '2027-01-26T12:00:00Z', ['bowl-1', 'bowl-2']);
    // The feed moved one bowl a month out of the slot's proposing window.
    const moved = game('2027-02-20T17:00:00Z', ['a', 'b'], 'bowl-1');

    const matches = matchProviderSlots([moved, game('2026-12-19T17:00:00Z', ['c', 'd'], 'bowl-2')], [bowls]);

    expect(matches.matched.map(({ slot: each, play: span, fromGames }) => [each.seasonSlotId, span.startsAt.toISOString(), span.endsAt.toISOString(), fromGames]))
      .toEqual([['bowls', '2026-12-19T17:00:00.000Z', '2027-02-20T17:00:00.000Z', true]]);
    expect(matches.conflicted).toEqual([]);
  });

  it('places a confirmed game on its slot with no window and dates the slot from the game, as the sync\'s slot list gives a slot placed by confirmed games (#2771)', () => {
    const bowls = restOf('bowls', '2026-12-13T10:00:00Z', '2027-01-26T12:00:00Z', ['bowl-1']);

    const matches = matchProviderSlots([game('2026-12-19T17:00:00Z', ['c', 'd'], 'bowl-1')], [bowls]);

    expect(bowls).toMatchObject({ placedByWindow: false, window: null });
    expect(matches.matched.map(({ slot: each, play: span, fromGames }) => [each.seasonSlotId, span.startsAt.toISOString(), span.endsAt.toISOString(), fromGames]))
      .toEqual([['bowls', '2026-12-19T17:00:00.000Z', '2026-12-19T17:00:00.000Z', true]]);
    expect(matches.unplaced).toEqual([]);
  });

  it('keeps a confirmed bowl on its slot when its teams are then seated in a playoff slot whose window holds it, and reports it rather than moving it, the playoff slot keeping its event with none of its games', () => {
    const cfpGame = game('2026-12-31T21:00:00Z', ['seed-1', 'seed-4'], 'peach');
    const bowls = restOf('bowls', '2026-12-13T10:00:00Z', '2027-01-26T12:00:00Z', ['peach']);

    const matches = matchProviderSlots([cfpGame], [bowls, quarterfinal], seeded);

    expect(matches.matched.map(({ slot: each, games, fromGames }) => [each.seasonSlotId, games.length, fromGames])).toEqual([['bowls', 1, true], ['quarterfinal', 0, false]]);
    expect(matches.conflicted).toEqual([cfpGame]);
  });

  it('never places a playoff game synced before its seats are set in the bowls, leaving it unplaced, and places it in its playoff slot once both teams are seated', () => {
    const cfpQuarterfinal = game('2026-12-31T21:00:00Z', ['seed-1', 'seed-4'], 'cfp-qf');
    const bowls = restOf('bowls', '2026-12-13T10:00:00Z', '2027-01-26T12:00:00Z');

    const before = matchProviderSlots([cfpQuarterfinal], [bowls, quarterfinal]);
    const after = matchProviderSlots([cfpQuarterfinal], [bowls, quarterfinal], seeded);

    expect(before.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['quarterfinal', 0]]);
    expect(before.unplaced).toEqual([cfpQuarterfinal]);
    expect(after.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['quarterfinal', 1]]);
    expect(after.unplaced).toEqual([]);
  });

  it('leaves a game in a playoff window between unseated teams unplaced rather than giving it to the bowls', () => {
    const bowlInTheQuarterfinalWindow = game('2026-12-31T17:00:00Z', ['other-1', 'other-2'], 'citrus');
    const bowls = restOf('bowls', '2026-12-13T10:00:00Z', '2027-01-26T12:00:00Z');

    const matches = matchProviderSlots([bowlInTheQuarterfinalWindow], [bowls, quarterfinal], seeded);

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['quarterfinal', 0]]);
    expect(matches.unplaced).toEqual([bowlInTheQuarterfinalWindow]);
  });
});

describe('playsOutsideSeason', () => {
  const season = { startsAt: new Date('2026-12-01T05:00:00Z'), endsAt: new Date('2027-02-01T05:00:00Z') };

  it('keeps the plays that start before the Season or end after it, and drops those inside it, its edges included', () => {
    const before = { place: reg(1), startsAt: new Date('2026-11-30T20:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-12-02T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME };
    const after = { place: reg(2), startsAt: new Date('2027-01-31T20:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-02-02T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME };
    const edges = { place: reg(3), startsAt: season.startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: season.endsAt, endsAtPrecision: StartPrecision.DATE_TIME };

    expect(playsOutsideSeason([before, edges, after], season)).toEqual([before, after]);
  });
});

describe('slotDatesChange', () => {
  it('gives the play\'s first and last game starts to a slot with no dates or other dates', () => {
    const { startsAt, endsAt } = play(post(1));
    expect(slotDatesChange(slot('a', post(1)), play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
    expect(slotDatesChange(slot('a', post(1), { startsAt, endsAt: new Date('2027-01-12T01:00:00Z') }), play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('changes nothing on a slot that already has the play\'s dates', () => {
    const { startsAt, endsAt } = play(post(1));
    expect(slotDatesChange(slot('a', post(1), { startsAt, endsAt }), play(post(1)))).toBeNull();
  });

  it('moves a slot whose start was a day only when the same moment arrives with its time, so the slot can start by the clock', () => {
    const { startsAt, endsAt } = play(post(1));
    const dayOnly = { ...slot('a', post(1), { startsAt, endsAt }), startsAtPrecision: StartPrecision.DATE };

    expect(slotDatesChange(dayOnly, play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('moves a slot whose end was a day only when the same moment arrives timed, and one whose timed end the feed now gives as a day only (#3570)', () => {
    const { startsAt, endsAt } = play(post(1));
    const dayOnlyEnd = { ...slot('a', post(1), { startsAt, endsAt }), endsAtPrecision: StartPrecision.DATE };
    const lastDay = { ...play(post(1)), endsAtPrecision: StartPrecision.DATE };

    expect(slotDatesChange(dayOnlyEnd, play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
    expect(slotDatesChange(slot('a', post(1), { startsAt, endsAt }), lastDay)).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE });
    expect(slotDatesChange(dayOnlyEnd, lastDay)).toBeNull();
  });

  it('keeps a COMPLETED slot whose end is a day only when a game of its last day comes timed, and reports one on a later day (#3570)', () => {
    const lastDay = { ...slot('a', post(1), { startsAt: new Date('2027-04-08T00:00:00Z'), endsAt: new Date('2027-04-11T00:00:00Z'), status: SeasonSlotStatus.COMPLETED }), endsAtPrecision: StartPrecision.DATE };
    const onLastDay = { ...play(post(1)), startsAt: new Date('2027-04-09T12:00:00Z'), endsAt: new Date('2027-04-11T22:00:00Z') };

    expect(slotDatesChange(lastDay, onLastDay)).toBeNull();
    expect(slotDatesChange(lastDay, { ...onLastDay, endsAt: new Date('2027-04-12T01:00:00Z') })).toEqual({ kind: 'CHANGED_AFTER_COMPLETED' });
  });

  it('keeps a COMPLETED slot\'s dates when a late game still carries its code, and reports it as changed after completed', () => {
    const completed = slot('week-5', reg(5), { startsAt: new Date('2027-01-08T18:00:00Z'), endsAt: new Date('2027-01-10T01:00:00Z'), status: SeasonSlotStatus.COMPLETED });

    expect(slotDatesChange(completed, play(reg(5)))).toEqual({ kind: 'CHANGED_AFTER_COMPLETED' });
  });

  it('changes nothing and reports nothing for a COMPLETED slot whose games all fall inside its span', () => {
    const completed = slot('week-5', reg(5), { startsAt: new Date('2027-01-10T00:00:00Z'), endsAt: new Date('2027-01-12T00:00:00Z'), status: SeasonSlotStatus.COMPLETED });

    expect(slotDatesChange(completed, play(reg(5)))).toBeNull();
  });

  it('moves a posted start later with the games though it has passed, since the slot\'s lock, not its start, closes its picks (#3078)', () => {
    const { startsAt, endsAt } = play(post(1));
    const started = slot('a', post(1), { startsAt: new Date('2027-01-10T15:00:00Z'), endsAt });

    expect(slotDatesChange(started, play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('moves a posted start earlier', () => {
    const { startsAt, endsAt } = play(post(1));
    const later = slot('a', post(1), { startsAt: new Date('2027-01-10T19:00:00Z'), endsAt });

    expect(slotDatesChange(later, play(post(1)))).toEqual({ kind: 'MOVE', startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt, endsAtPrecision: StartPrecision.DATE_TIME });
  });
});

describe('the first timed start of a slot its provider names by a code (#2781)', () => {
  const NOW = new Date('2027-04-05T12:00:00Z');
  const dayOnly = (seasonSlotId: string, code: string, day: string, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED): SyncSeasonSlot =>
    ({ ...slot(seasonSlotId, vendor(code), { startsAt: new Date(`${day}T00:00:00Z`), endsAt: new Date(`${day}T00:00:00Z`), status }), startsAtPrecision: StartPrecision.DATE });

  it('asks only for the next slots not yet due: a later tournament, one already due today in the league\'s zone, and one under way are not asked for', () => {
    const slots = [
      dayOnly('masters', '40', '2027-04-08'),
      dayOnly('heritage', '41', '2027-04-15'),
      dayOnly('today', '39', '2027-04-05'),
      dayOnly('under-way', '38', '2027-04-04', SeasonSlotStatus.IN_PROGRESS),
    ];

    expect(timedStartCodes(slots, 'America/New_York', NOW)).toEqual(['40']);
  });

  it('asks for a timed next slot until its time comes, then for none, and for a slot linked by its name by the linked code', () => {
    const timed = slot('masters', null, { startsAt: new Date('2027-04-05T12:30:00Z'), endsAt: new Date('2027-04-08T00:00:00Z') });
    const linked = { ...timed, linkedCode: '40' };

    expect(timedStartCodes([linked], 'America/New_York', NOW)).toEqual(['40']);
    expect(timedStartCodes([linked], 'America/New_York', new Date('2027-04-05T12:30:00Z'))).toEqual([]);
    expect(timedStartCodes([timed], 'America/New_York', NOW)).toEqual([]);
  });

  it('gives a day-only play the timed start sent for its code, as DATE_TIME, and leaves a play with no time sent, or already timed, as it came', () => {
    const fed = { place: vendor('40'), startsAt: new Date('2027-04-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-11T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };
    const teeTime = new Date('2027-04-08T11:40:00Z');

    expect(withTimedStart(fed, new Map([['40', teeTime]]))).toEqual({ ...fed, startsAt: teeTime, startsAtPrecision: StartPrecision.DATE_TIME });
    expect(withTimedStart(fed, new Map([['41', teeTime]]))).toBe(fed);
    const timedPlay = { ...fed, startsAtPrecision: StartPrecision.DATE_TIME };
    expect(withTimedStart(timedPlay, new Map([['40', teeTime]]))).toBe(timedPlay);
  });

  it('keeps a one-day play\'s end no earlier than its tee time', () => {
    const oneDay = { place: vendor('40'), startsAt: new Date('2027-04-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-08T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    expect(withTimedStart(oneDay, new Map([['40', new Date('2027-04-08T11:40:00Z')]])).endsAt).toEqual(new Date('2027-04-08T11:40:00Z'));
  });

  it.each([
    ['a league zone west of UTC', 'America/Los_Angeles', '2027-04-08T15:10:00Z'],
    ['a league zone east of UTC', 'Asia/Tokyo', '2027-04-07T22:10:00Z'],
  ])('keeps a stored tee time against a day-only play on its own local day, for %s, so a feed that sends only the day after the tee time changes nothing', (_side, timeZone, teeTime) => {
    const stored = { ...slot('masters', vendor('40'), { startsAt: new Date(teeTime), endsAt: new Date('2027-04-11T00:00:00Z') }), endsAtPrecision: StartPrecision.DATE };
    const dayOnlyPlay = { place: vendor('40'), startsAt: new Date('2027-04-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-11T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    const kept = playKeepingTimedStart(stored, dayOnlyPlay, timeZone);

    expect(kept).toEqual({ ...dayOnlyPlay, startsAt: new Date(teeTime), startsAtPrecision: StartPrecision.DATE_TIME });
    expect(slotDatesChange(stored, kept)).toBeNull();
  });

  it('keeps a tee time on the fed date in the venue\'s zone though it is the day before in the league\'s: an event in Japan for a league on US Eastern', () => {
    // Thursday 07:30 in Tokyo is Wednesday 18:30 in New York; the feed dates the event Thursday.
    const stored = slot('japan', vendor('40'), { startsAt: new Date('2027-04-07T22:30:00Z'), endsAt: new Date('2027-04-11T00:00:00Z') });
    const thursday = { place: vendor('40'), startsAt: new Date('2027-04-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-11T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    expect(playKeepingTimedStart(stored, thursday, 'America/New_York')).toEqual({ ...thursday, startsAt: stored.startsAt, startsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('replaces a morning tee time with a day-only play the next day: no zone\'s next day holds it, so the event moved', () => {
    const stored = slot('masters', vendor('40'), { startsAt: new Date('2027-04-08T08:00:00Z'), endsAt: new Date('2027-04-11T00:00:00Z') });
    const nextDay = { place: vendor('40'), startsAt: new Date('2027-04-09T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-12T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    expect(playKeepingTimedStart(stored, nextDay, 'America/New_York')).toBe(nextDay);
  });

  it('replaces a stored tee time with a day-only play two days on: the event moved, so the slot is missing its time again', () => {
    const stored = slot('masters', vendor('40'), { startsAt: new Date('2027-04-08T11:40:00Z'), endsAt: new Date('2027-04-11T00:00:00Z') });
    const moved = { place: vendor('40'), startsAt: new Date('2027-04-10T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-04-13T00:00:00Z'), endsAtPrecision: StartPrecision.DATE };

    expect(playKeepingTimedStart(stored, moved, 'America/New_York')).toBe(moved);
    expect(slotDatesChange(stored, moved)).toEqual({ kind: 'MOVE', startsAt: moved.startsAt, startsAtPrecision: StartPrecision.DATE, endsAt: moved.endsAt, endsAtPrecision: StartPrecision.DATE });
  });
});

// Name matching for open phases (league model slice 12, #2011).

/** The name a tournament no pattern matches is reported by: its normalized form. */
const normalized = (name: string) => {
  const [placement] = placeSlotsByName([{ name, play: play(vendor('1')) }], [], []);
  return placement.outcome === 'UNMATCHED' ? placement.normalizedName : null;
};

describe('tournament name normalization', () => {
  it('reads case, year and "presented by" variants of one tournament name as the same name', () => {
    const variants = [
      'the Memorial Tournament',
      'The Memorial Tournament presented by Workday',
      'THE 2027 MEMORIAL TOURNAMENT',
      '2026 the Memorial  Tournament Presented By Workday',
    ];

    expect(new Set(variants.map(normalized))).toEqual(new Set(['the memorial tournament']));
  });

  it('keeps the punctuation and numbers that are part of a name, such as U.S. Open and 3M Open', () => {
    expect(['U.S. Open', '3M Open', 'AT&T Pebble Beach Pro-Am'].map(normalized)).toEqual(['u.s. open', '3m open', 'at&t pebble beach pro-am']);
  });
});

describe('placeSlotsByName', () => {
  const tournament = (name: string, code: string) => ({ name, play: play(vendor(code)) });
  const patterns = [
    { slotDefinitionId: 'masters', pattern: 'masters tournament' },
    { slotDefinitionId: 'memorial', pattern: 'the memorial tournament' },
    { slotDefinitionId: 'twin-a', pattern: 'twin championship' },
    { slotDefinitionId: 'twin-b', pattern: 'twin championship' },
  ];

  it('creates the Season slot of the one definition a tournament\'s name matches when the Season has none yet', () => {
    expect(placeSlotsByName([tournament('Masters Tournament 2027', '17')], [], patterns))
      .toEqual([{ outcome: 'CREATE', slotDefinitionId: 'masters', play: play(vendor('17')), name: 'Masters Tournament 2027', normalizedName: 'masters tournament' }]);
  });

  it('links the Season\'s existing unlinked slot of that definition', () => {
    const existing = { ...slot('masters-2027', null), slotDefinitionId: 'masters' };

    expect(placeSlotsByName([tournament('Masters Tournament', '17')], [existing], patterns))
      .toEqual([{ outcome: 'LINK', seasonSlotId: 'masters-2027', play: play(vendor('17')), name: 'Masters Tournament' }]);
  });

  it('places nothing for a name no pattern matches, and reports it by its normalized name', () => {
    expect(placeSlotsByName([tournament('The New Open presented by Someone', '40')], [], patterns))
      .toEqual([{ outcome: 'UNMATCHED', normalizedName: 'the new open', name: 'The New Open presented by Someone' }]);
  });

  it('places nothing for a name the patterns of two definitions match', () => {
    expect(placeSlotsByName([tournament('Twin Championship', '50')], [], patterns))
      .toEqual([{ outcome: 'AMBIGUOUS', normalizedName: 'twin championship', name: 'Twin Championship' }]);
  });

  it('places nothing for a second tournament whose name matches a slot already linked, or already placed in the same slate', () => {
    const linked = { ...slot('memorial-2027', null), slotDefinitionId: 'memorial', linkedCode: '30' };

    expect(placeSlotsByName([tournament('the Memorial Tournament', '31')], [linked], patterns).map((placement) => placement.outcome)).toEqual(['AMBIGUOUS']);
    expect(placeSlotsByName([tournament('Masters Tournament', '17'), tournament('The Masters Tournament', '18')], [], [...patterns, { slotDefinitionId: 'masters', pattern: 'the masters tournament' }])
      .map((placement) => placement.outcome)).toEqual(['CREATE', 'AMBIGUOUS']);
  });
});

describe('matchProviderSlots by a linked tournament code', () => {
  it('matches a tournament by the code its Season slot was linked to, whatever it is called now', () => {
    const linked = { ...slot('masters-2027', null), slotDefinitionId: 'masters', linkedCode: '17' };

    expect(matchProviderSlots([play(vendor('17'))], [linked]).matched.map(({ slot: each }) => each.seasonSlotId)).toEqual(['masters-2027']);
  });
});

describe('matchProviderSlots in a conference\'s competition (#2052)', () => {
  const window = ['2027-03-10T10:00:00Z', '2027-03-16T12:00:00Z'] as const;
  const inConference = (seasonSlotId: string, teams: readonly string[], confirmed: readonly string[]) => ({ ...restOf(seasonSlotId, ...window, confirmed), conferenceTeams: new Set(teams) });
  const acc = inConference('acc-tournament', ['duke', 'unc', 'virginia'], ['acc-1', 'cross']);
  const sec = inConference('sec-tournament', ['auburn', 'florida'], ['sec-1']);

  it('places a confirmed game only in the tournament of the conference both its teams hold, and leaves one confirmed with another conference\'s team unplaced', () => {
    const accGame = game('2027-03-12T23:00:00Z', ['duke', 'unc'], 'acc-1');
    const secGame = game('2027-03-13T01:00:00Z', ['auburn', 'florida'], 'sec-1');
    const crossConference = game('2027-03-13T17:00:00Z', ['duke', 'florida'], 'cross');

    const matches = matchProviderSlots([accGame, secGame, crossConference], [acc, sec]);

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['acc-tournament', 1], ['sec-tournament', 1]]);
    expect(matches.unplaced).toEqual([crossConference]);
  });

  it('leaves a confirmed game whose teams the feed does not name out of a conference\'s competition', () => {
    const unnamed = { place: null, startsAt: new Date('2027-03-12T23:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-03-12T23:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, gameIds: ['acc-1'] };

    expect(matchProviderSlots([unnamed], [acc]).unplaced).toEqual([unnamed]);
  });

  it('refuses a coded game with another conference\'s team, and takes a coded play that names no teams on its code', () => {
    const accFinal = { ...slot('acc-final', vendor('CONF:ACC')), conferenceTeams: new Set(['duke', 'unc']) };
    const visitor = { ...play(vendor('CONF:ACC')), teams: ['duke', 'auburn'] };

    expect(matchProviderSlots([visitor], [accFinal]).unplaced).toEqual([visitor]);
    expect(matchProviderSlots([play(vendor('CONF:ACC'))], [accFinal]).matched.map(({ slot: each }) => each.seasonSlotId)).toEqual(['acc-final']);
  });

  it('leaves out a game in a conference tournament\'s window whose teams hold none of the conferences played here, and keeps unplaced one between a played conference\'s unseated teams (#2155)', () => {
    const accRound = { ...windowed('acc-second-round', '2027-03-11T10:00:00Z', '2027-03-12T10:00:00Z'), conferenceTeams: new Set(['duke', 'unc', 'virginia']) };
    const otherConference = game('2027-03-11T18:00:00Z', ['san-diego-state', 'utah-state']);
    const unseatedAcc = game('2027-03-11T20:00:00Z', ['duke', 'unc']);
    const outsideEveryWindow = game('2027-03-20T18:00:00Z', ['san-diego-state', 'utah-state']);

    const matches = matchProviderSlots([otherConference, unseatedAcc, outsideEveryWindow], [accRound]);

    expect(matches.unplaced).toEqual([unseatedAcc, outsideEveryWindow]);
  });

  it('places any confirmed game in a competition that names no conference', () => {
    const titleGames = restOf('conference-championships', ...window, ['any']);

    expect(matchProviderSlots([game('2027-03-12T23:00:00Z', ['duke', 'auburn'], 'any')], [titleGames]).matched).toHaveLength(1);
  });
});

describe('eventGroupOf', () => {
  it('keys a slot by its own Season slot when its competition makes an event per slot, and by its Season competition when the competition is one event', () => {
    const week = { ...slot('week-1', reg(1)), seasonCompetitionId: 'regular-season' };

    expect(eventGroupOf({ ...week, eventGrouping: EventGrouping.EVENT_PER_SLOT })).toBe('week-1');
    expect(eventGroupOf({ ...week, eventGrouping: EventGrouping.ONE_EVENT })).toBe('regular-season');
  });

  it('groups every test slot one provider event names into one event, keyed by the first by id, and keeps each synced slot in its own group (#3290)', () => {
    const final = { ...slot('final-test', reg(2)), seasonCompetitionId: 'playoffs', testSlot: true };
    const semifinal = { ...slot('semifinal-test', reg(1)), seasonCompetitionId: 'playoffs', testSlot: true };
    const week = { ...slot('week-1', reg(1)), seasonCompetitionId: 'regular-season', eventGrouping: EventGrouping.EVENT_PER_SLOT };
    const groupOf = providerEventGroupOf([final, semifinal, week]);

    expect([groupOf(final), groupOf(semifinal), groupOf(week)]).toEqual(['final-test', 'final-test', 'week-1']);
  });
});

describe('placePlaysByBracket', () => {
  const firstRound = slot('first-round', post(1));
  const semis = slot('semis', post(2));
  const series = (teams: readonly string[]) => game('2027-04-20T23:00:00Z', teams);

  it('gives a game with no code the code of the slot whose match its two teams hold, in either home and away order', () => {
    const holders = [
      { seasonSlotId: 'first-round', teamFeedIds: ['t1', 't8'] as const },
      { seasonSlotId: 'semis', teamFeedIds: ['t1', 't4'] as const },
    ];

    const coded = placePlaysByBracket([series(['t8', 't1']), series(['t4', 't1'])], holders, [firstRound, semis]);

    expect(coded.map((each) => each.place)).toEqual([post(1), post(2)]);
  });

  it('codes a game the feed marks as the postseason with no round by the match its two teams hold, as one with no place (#3214)', () => {
    const holders = [{ seasonSlotId: 'first-round', teamFeedIds: ['t1', 't8'] as const }];

    expect(placePlaysByBracket([{ ...series(['t8', 't1']), place: post() }], holders, [firstRound, semis]).map((each) => each.place)).toEqual([post(1)]);
  });

  it('makes one play of the games coded for one slot, from the first game\'s start to the last\'s, with every game id', () => {
    const holders = [
      { seasonSlotId: 'first-round', teamFeedIds: ['t1', 't8'] as const },
      { seasonSlotId: 'first-round', teamFeedIds: ['t4', 't5'] as const },
    ];
    const one = { place: null, startsAt: new Date('2027-04-18T19:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-04-28T23:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['t1', 't8'], gameIds: ['11', '12'] };
    const other = { place: null, startsAt: new Date('2027-04-19T19:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-05-01T23:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['t5', 't4'], gameIds: ['21'] };

    expect(placePlaysByBracket([one, other], holders, [firstRound, semis])).toEqual([
      { place: post(1), startsAt: new Date('2027-04-18T19:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-05-01T23:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, gameIds: ['11', '12', '21'] },
    ]);
  });

  it('leaves a game no match holds yet without a code, so a later round before its winners advance is never guessed', () => {
    const holders = [{ seasonSlotId: 'first-round', teamFeedIds: ['t1', 't8'] as const }];

    expect(placePlaysByBracket([series(['t1', 't4'])], holders, [firstRound, semis])[0].place).toBeNull();
  });

  it('leaves a game without a code when matches of two slots would both hold its teams', () => {
    const holders = [
      { seasonSlotId: 'first-round', teamFeedIds: ['t1', 't8'] as const },
      { seasonSlotId: 'semis', teamFeedIds: ['t8', 't1'] as const },
    ];

    expect(placePlaysByBracket([series(['t1', 't8'])], holders, [firstRound, semis])[0].place).toBeNull();
  });

  it('keeps a coded play\'s code and a game with no teams as they are, earliest first, and places nothing in a slot with no provider code', () => {
    const holders = [{ seasonSlotId: 'windowed', teamFeedIds: ['t1', 't8'] as const }];
    const coded = { place: post(3), startsAt: new Date('2027-05-01T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-05-01T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['t1', 't8'] };
    const noTeams = { place: null, startsAt: new Date('2027-05-01T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-05-01T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME };

    expect(placePlaysByBracket([coded, noTeams, series(['t1', 't8'])], holders, [slot('windowed', null)])).toEqual([series(['t1', 't8']), coded, noTeams]);
  });
});

describe('matchProviderSlots by calendar week (#2142)', () => {
  const week = (seasonSlotId: string, from: string, to: string, conferenceTeams: ReadonlySet<string> | null = null): SyncSeasonSlot => ({
    ...slot(seasonSlotId, null), calendarWeek: { weekNumber: 1, startsAt: new Date(from), endsAt: new Date(to) }, conferenceTeams, eventGrouping: EventGrouping.EVENT_PER_SLOT,
  });
  const week1 = week('week-1', '2026-11-02T05:00:00Z', '2026-11-09T05:00:00Z');
  const week2 = week('week-2', '2026-11-09T05:00:00Z', '2026-11-16T05:00:00Z');
  const regular = (tipOff: string, teams: readonly string[] = ['duke', 'army']) => ({ ...play(reg()), startsAt: new Date(tipOff), endsAt: new Date(tipOff), teams });

  it('places each regular-season game the feed names no week for in the week holding its start, from inclusive and to exclusive, each week its games as one play', () => {
    const opener = regular('2026-11-03T00:00:00Z');
    const lastOfWeek1 = regular('2026-11-09T04:59:59Z');
    const firstOfWeek2 = regular('2026-11-09T05:00:00Z');

    const matches = matchProviderSlots([opener, lastOfWeek1, firstOfWeek2], [week1, week2]);

    expect(matches.matched.map(({ slot: each, play: span, games }) => [each.seasonSlotId, span.startsAt, span.endsAt, games.length])).toEqual([
      ['week-1', opener.startsAt, lastOfWeek1.startsAt, 2],
      ['week-2', firstOfWeek2.startsAt, firstOfWeek2.startsAt, 1],
    ]);
    expect(matches.unmatched).toEqual([]);
  });

  it('places a game with no place in its week only when no date window holds it, so a conference tournament window wins', () => {
    const tournamentRound = { ...windowed('acc-first-round', '2026-11-04T10:00:00Z', '2026-11-05T10:00:00Z'), conferenceTeams: new Set(['duke', 'unc']) };
    const seatedTournamentGame = game('2026-11-04T20:00:00Z', ['duke', 'unc']);
    const regularGame = game('2026-11-06T20:00:00Z', ['duke', 'army']);

    const matches = matchProviderSlots([seatedTournamentGame, regularGame], [tournamentRound, week1], () => new Set(['duke', 'unc']));

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['acc-first-round', 1], ['week-1', 1]]);
  });

  it('lands an unseated game on a postseason day in no week, because the last week ends before the postseason, and leaves it unplaced', () => {
    const unseated = game('2027-03-18T23:00:00Z', ['seed-x', 'seed-y']);

    const matches = matchProviderSlots([unseated], [week1, week2, windowed('first-four', '2027-03-17T10:00:00Z', '2027-03-19T10:00:00Z')]);

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games.length])).toEqual([['first-four', 0]]);
    expect(matches.unplaced).toEqual([unseated]);
  });

  it('dates no game into a week on a day a date window holds, even when the week reaches into the window and no window seats the game, reporting it instead', () => {
    // A late opener pushes the last week into a conference tournament's days before its field is seated.
    const lateWeek = week('week-18', '2027-03-08T04:00:00Z', '2027-03-15T04:00:00Z');
    const tournamentRound = { ...windowed('acc-first-round', '2027-03-10T10:00:00Z', '2027-03-11T10:00:00Z'), conferenceTeams: new Set(['duke', 'unc']) };
    const unseated = game('2027-03-10T20:00:00Z', ['duke', 'unc']);
    const markedRegular = regular('2027-03-10T22:00:00Z', ['duke', 'unc']);
    const regularGame = regular('2027-03-12T20:00:00Z');

    const matches = matchProviderSlots([unseated, markedRegular, regularGame], [tournamentRound, lateWeek]);

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games])).toEqual([['acc-first-round', []], ['week-18', [regularGame]]]);
    expect(matches.unplaced).toEqual([unseated]);
    expect(matches.unmatched).toEqual([markedRegular]);
  });

  it('places nothing by week in a slot with no week yet, and leaves a regular-season game outside every week unmatched', () => {
    const undated = slot('week-3', null);
    const lateGame = regular('2026-12-01T00:00:00Z');

    const matches = matchProviderSlots([lateGame], [week1, undated]);

    expect(matches.matched).toEqual([]);
    expect(matches.unmatched).toEqual([lateGame]);
  });

  it('places by week only a regular-season place with no week of its own: a feed\'s numbered week goes by its mapping, a postseason game is never dated into a week', () => {
    const numbered = { ...play(reg(5)), startsAt: new Date('2026-11-03T00:00:00Z'), endsAt: new Date('2026-11-03T00:00:00Z') };
    const postseason = { ...play(post()), startsAt: new Date('2026-11-03T00:00:00Z'), endsAt: new Date('2026-11-03T00:00:00Z') };

    const matches = matchProviderSlots([numbered, postseason], [week1]);

    expect({ matched: matches.matched, unmatched: matches.unmatched, unplaced: matches.unplaced }).toEqual({ matched: [], unmatched: [numbered], unplaced: [postseason] });
  });

  it('leaves a postseason game with no round that no match holds yet unplaced, never in the week its start falls in, even with its teams named (#3214)', () => {
    const firstRoundSeries = { ...play(post()), startsAt: new Date('2026-11-08T00:00:00Z'), endsAt: new Date('2026-11-12T00:00:00Z'), teams: ['duke', 'army'] };

    const matches = matchProviderSlots(placePlaysByBracket([firstRoundSeries], [], [slot('first-round', post(1))]), [week1, slot('first-round', post(1))]);

    expect({ matched: matches.matched, unplaced: matches.unplaced }).toEqual({ matched: [], unplaced: [firstRoundSeries] });
  });
});

describe('matchProviderSlots for a feed that numbers its weeks across the season and names no season type (#2165)', () => {
  const week = (place: number, kickoff: string, teams: readonly string[] = ['ohio-state', 'michigan'], gameId?: string) =>
    ({ ...game(kickoff, teams, gameId), place: seasonPlace(ProviderSeasonType.WHOLE_SEASON, place) });

  it('matches a feed week to the slot whose mapping names it', () => {
    const week14 = slot('week-14', seasonPlace(ProviderSeasonType.WHOLE_SEASON, 14));
    const rivalry = week(14, '2025-11-29T17:00:00Z');

    const matches = matchProviderSlots([rivalry], [week14]);

    expect(matches.matched.map(({ slot: each, play: placed }) => [each.seasonSlotId, placed])).toEqual([['week-14', rivalry]]);
    expect(matches.unmatched).toEqual([]);
  });

  it('places a feed week no mapping names as a game with no place: a title game on the slot a root admin confirmed it on, a playoff game in its window once seated, and anything else unplaced, never unmatched', () => {
    const week14 = slot('week-14', seasonPlace(ProviderSeasonType.WHOLE_SEASON, 14));
    const titleWeekend = restOf('conference-championships', '2025-12-05T10:00:00Z', '2025-12-08T12:00:00Z', ['big-ten-title']);
    const quarterfinal = windowed('quarterfinal', '2025-12-31T10:00:00Z', '2026-01-02T12:00:00Z');
    const titleGame = week(15, '2025-12-06T20:00:00Z', ['ohio-state', 'indiana'], 'big-ten-title');
    const playoffGame = week(18, '2025-12-31T21:00:00Z', ['seed-1', 'seed-4'], 'cfp-qf');
    const armyNavy = week(16, '2025-12-13T20:00:00Z', ['army', 'navy'], 'army-navy');

    const matches = matchProviderSlots([titleGame, playoffGame, armyNavy], [week14, titleWeekend, quarterfinal], seeded);

    expect(matches.matched.map(({ slot: each, games }) => [each.seasonSlotId, games])).toEqual([['conference-championships', [titleGame]], ['quarterfinal', [playoffGame]]]);
    expect(matches.unplaced).toEqual([armyNavy]);
    expect(matches.unmatched).toEqual([]);
  });

  it('keeps a season type no mapping names unmatched, as before: an NFL round past the last mapped one and a vendor id with no slot are still reported unmatched', () => {
    const matches = matchProviderSlots([play(post(4)), play(vendor('40'))], [slot('wild-card', post(1)), windowed('anything', '2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z')]);

    expect(matches.unmatched).toEqual([play(post(4)), play(vendor('40'))]);
    expect(matches.unplaced).toEqual([]);
  });
});

describe('a slot\'s dates from its placed Games (#2689)', () => {
  const timed = (at: string) => ({ at: new Date(at), precision: StartPrecision.DATE_TIME });

  it('runs from the earliest kickoff to the latest, passing over a Game with none, and is null when no Game has one', () => {
    expect(slotDatesFromKickoffs([timed('2027-01-11T01:15:00Z'), null, timed('2027-01-10T18:00:00Z')]))
      .toEqual({ startsAt: new Date('2027-01-10T18:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-01-11T01:15:00Z'), endsAtPrecision: StartPrecision.DATE_TIME });
    expect(slotDatesFromKickoffs([null])).toBeNull();
    expect(slotDatesFromKickoffs([])).toBeNull();
  });

  it('dates a slot whose Games all came as days only with a day-only start, so the slot is told to be missing its time', () => {
    const day = { at: new Date('2027-04-09T00:00:00Z'), precision: StartPrecision.DATE };

    expect(slotDatesFromKickoffs([day, null, day])).toEqual({ startsAt: day.at, startsAtPrecision: StartPrecision.DATE, endsAt: day.at, endsAtPrecision: StartPrecision.DATE });
  });

  it('ends at the latest kickoff with its precision: a day-only last Game gives a day-only end, and a timed one wins at the same moment (#3570)', () => {
    const lastDay = { at: new Date('2027-04-12T00:00:00Z'), precision: StartPrecision.DATE };

    expect(slotDatesFromKickoffs([timed('2027-04-09T11:40:00Z'), lastDay])).toMatchObject({ endsAt: lastDay.at, endsAtPrecision: StartPrecision.DATE });
    expect(slotDatesFromKickoffs([lastDay, timed('2027-04-12T00:00:00Z')])).toMatchObject({ endsAt: lastDay.at, endsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('takes the earliest start, and a timed start over a day-only one at the same moment', () => {
    const day = { at: new Date('2027-04-09T00:00:00Z'), precision: StartPrecision.DATE };
    const midnight = { at: new Date('2027-04-09T00:00:00Z'), precision: StartPrecision.DATE_TIME };
    const later = timed('2027-04-09T12:00:00Z');

    expect(earliestStart([later, day])).toEqual(day);
    expect(earliestStart([day, midnight, later])).toEqual(midnight);
    expect(() => earliestStart([])).toThrow();
  });

  it('takes Game 1\'s kickoff from its match, which the game slate keeps current, and a later series game\'s from itself', () => {
    const match = { scheduledDate: new Date('2027-04-20T23:00:00Z') };

    expect(gameKickoffOf({ gameNumber: 1, scheduledDate: new Date('2027-04-19T23:00:00Z') }, match)).toEqual(match.scheduledDate);
    expect(gameKickoffOf({ gameNumber: 2, scheduledDate: new Date('2027-04-22T23:00:00Z') }, match)).toEqual(new Date('2027-04-22T23:00:00Z'));
  });
});


/**
 * The College Football Playoff's own set-up against a played playoff (test code, #3290 slice H,
 * #3291): the committed playoff set is sent to a fresh site as the QA load sends it, its seed tiers
 * and byes are read, and the set is then played to its last document (the pools on the same set
 * are `playoff-pools-knockouts.season.ts`'s). The league's reference rows (its four rounds,
 * the top four seeds' byes, its seed-range tiers and contest setups) are the migrations' own.
 */
import { PrismaClient } from '@prisma/client';
import { getEvent, getEventBracket, listEventParticipants, listEventRounds, releaseEvent } from '@poolmaster/contract/sdk';
import { sendDocumentSet, SendOutcome } from '@poolmaster/test-data-documents';
import { loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { SCHEDULE_AHEAD_MS } from './journey';
import { SeasonRun } from './run';

const SET = 'american-football-2025-cfp/ncaamf';
const PLAYOFF = 'cfp-2025-26';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('loads the played 2025-26 playoff on three tiers by seed, 1-4, 5-8 and 9-12, with the top four seeds on byes, and plays it to the National Championship', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(PLAYOFF);

  // Each round is played in its CFP slot, the National Championship the FINAL.
  expect((await must(listEventRounds({ client: a, path: { eventId } }), 'Read the rounds')).rounds.map((round) => round.slot.slotKind)).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoff');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the playoff')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);

  // The league's seed-range tiers (#2164): four seeds in each, by seed and not by odds. No route
  // counts a tier's teams, so they are read from the run's own database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const tiers = await prisma.sportEventSlotTier.findMany({
      // The field's tiers, which a team roster picks from; the event also holds its players' tier sets.
      where: { slot: { sportEventId: eventId }, setKind: 'FIELD' },
      orderBy: { tierNumber: 'asc' },
      select: { tierNumber: true, _count: { select: { valuations: true } } },
    });
    expect(tiers.map((tier) => [tier.tierNumber, tier._count.valuations])).toEqual([[1, 4], [2, 4], [3, 4]]);
  } finally {
    await prisma.$disconnect();
  }

  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  const nameOf = (rowId: string | null) => field.find((row) => row.id === rowId)?.participant.name ?? null;
  const bracketOf = async () => (await must(getEventBracket({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  // Each top-four seed waits in a quarterfinal for a first-round winner.
  expect((await bracketOf()).filter((match) => match.roundNumber === 2).map((match) => match.sides.map((side) => nameOf(side.sportEventParticipantId)).filter((name) => name !== null)))
    .toEqual([['Indiana Hoosiers'], ['Texas Tech Red Raiders'], ['Georgia Bulldogs'], ['Ohio State Buckeyes']]);

  // Sending the same set again, with nothing new due, loads nothing.
  const again = await sendDocumentSet(committed, { client: a, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  expect(again.filter((row) => row.outcome === SendOutcome.LOADED).map((row) => row.file)).toEqual([]);

  // --- The playoff plays to the National Championship ---------------------------------------------
  await playCommittedSet(a, committed);
  // Every game's scores document states its quarters as ESPN's scoreboard does (#3790), so no finding is left open.
  expect(await openFindingsLeft(a)).toEqual([]);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoff')).event.status).toBe('COMPLETED');
  const final = (await bracketOf()).find((match) => match.roundNumber === 4);
  expect(final?.sides.map((side) => [nameOf(side.sportEventParticipantId), side.outcome, side.score]).sort()).toEqual([['Indiana Hoosiers', 'WON', 27], ['Miami Hurricanes', 'LOST', 21]]);

  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);

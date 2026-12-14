import {
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  getContest,
  getContestOfferingAtSlot,
  listContestOfferings,
  listSportLeagues,
  releaseEvent,
} from '@poolmaster/shared/generated/hey-api';
import { ContestOpening, ContestOpeningReason, ContestType, Sport } from '@poolmaster/shared/domain';
import { ContestOfferingAtSlotResponseSchema, ContestOfferingListResponseSchema } from '@poolmaster/shared/dto';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, createTestEvent } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { standardPricingFor } from './standard-pricing';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';

// A commissioner's offerings (#2020): each of a league's active templates with the Season slots a
// contest made from it would cover now. Create contest sends an offering's template, event and
// starting slot, and the contest it makes covers exactly the offering's slots.

const RUN = `offerings-${Date.now()}`;
const DRIVERS = ['Larson', 'Byron', 'Bell', 'Blaney', 'Elliott', 'Hamlin'];

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

/** A race in the series with the six drivers on its field, released, tiered and priced when asked. */
async function race(client: Client, sportLeagueId: string, driverIds: readonly string[], name: string, startDate: string, release: boolean): Promise<string> {
  const made = await createTestEvent({
    client,
    body: { sportLeagueId, championshipYear: 2099, name: `${name} ${RUN}`, startDate, autoLifecycleEnabled: false },
  });
  expect(made.response?.status).toBe(201);
  const eventId = expectDefined(made.data).event.id;
  created.sportEventIds.add(eventId);
  if (!release) return eventId;
  expect((await addEventParticipants({ client, path: { eventId }, body: { participantIds: [...driverIds] } })).data?.added).toBe(DRIVERS.length);
  const upload = await setFieldRows({
    client,
    path: { eventId },
    body: { rows: DRIVERS.map((driver, index) => ({ playerName: `${driver} ${RUN}`, ranking: index + 1 })) },
  });
  expect(upload.response?.status).toBe(200);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: await tierSetSlotPath(client, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: await tierSetSlotPath(client, eventId), body: await standardPricingFor(client) })).response?.status).toBe(200);
  expect((await releaseEvent({ client, path: { eventId } })).data?.event.status).toBe('SCHEDULED');
  return eventId;
}

describe('SDK Functional: a commissioner\'s offerings', () => {
  it('offers each active template on the league\'s races, open on a released race and not yet on a draft, names each race\'s next slot, and makes a contest covering exactly the offering\'s slots', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Offer Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const series = expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.AUTO_RACING } })).data).sportLeagues;
    const nascar = expectDefined(series.find((league) => league.name === 'NASCAR Cup Series'));
    const driverIds: string[] = [];
    for (const driver of DRIVERS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId: nascar.id, participantType: 'INDIVIDUAL', name: `${driver} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      driverIds.push(id);
    }
    const released = await race(a, nascar.id, driverIds, 'Offer 400', '2099-04-05T19:30:00.000Z', true);
    const draft = await race(a, nascar.id, driverIds, 'Draft 500', '2099-04-12T19:30:00.000Z', false);

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Offer Chief', leagueName: `Offer Row ${RUN}` });
    const c = commissioner.client;
    const listed = await listContestOfferings({ throwOnError: false, client: c, path: { id: league.id } });
    expect(listed.response?.status).toBe(200);
    const { offerings, events } = expectMatchesSchema(ContestOfferingListResponseSchema, listed.data);

    // Each of the series' formats is offered on each race: open on the released one, not yet on the draft.
    const onReleased = offerings.filter((offering) => offering.sportEventId === released);
    const onDraft = offerings.filter((offering) => offering.sportEventId === draft);
    expect(new Set(onReleased.map((offering) => offering.contestType))).toEqual(new Set([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]));
    expect(onReleased.every((offering) => offering.opening === ContestOpening.OPEN && offering.openingReason === null)).toBe(true);
    expect(onDraft.length).toBe(onReleased.length);
    expect(onDraft.every((offering) => offering.opening === ContestOpening.NOT_YET && offering.openingReason === ContestOpeningReason.EVENT_NOT_RELEASED)).toBe(true);
    // Soonest first: the released race's offerings come before the later draft's.
    expect(offerings.findIndex((offering) => offering.sportEventId === draft)).toBeGreaterThan(offerings.findIndex((offering) => offering.sportEventId === released));

    const tiered = expectDefined(onReleased.find((offering) => offering.contestType === ContestType.TIERED));
    expect(tiered.suggestedName).toBe(`${tiered.label} Tiered`);
    // A race of drivers plays no games, so its offerings list no teams.
    expect([...onReleased, ...onDraft].every((offering) => offering.teams.length === 0)).toBe(true);
    // Each race is named once, in the offerings' order, with its one slot still to start next.
    expect(events.map((event) => event.sportEventId).filter((id) => id === released || id === draft)).toEqual([released, draft]);
    expect(events.find((event) => event.sportEventId === released)?.nextSlotName).toBe(tiered.label);
    // A league with no favorites gets every sport, in the sports' display order (#2722).
    const displayOrder = (await getFunctionalPrisma().sport.findMany({ orderBy: { displayOrder: 'asc' }, select: { sport: true } })).map((row) => row.sport);
    expect(expectMatchesSchema(ContestOfferingListResponseSchema, listed.data).sports).toEqual(displayOrder);
    // Start asks for the offering on its slot: none of the league's contests is on it yet.
    const atSlot = (seasonSlotId: string) => getContestOfferingAtSlot({ client: c, path: { id: league.id }, query: { templateId: tiered.templateId, seasonSlotId } });
    const before = await atSlot(tiered.startingSlotId);
    expect(before.response?.status).toBe(200);
    const beforeBody = expectMatchesSchema(ContestOfferingAtSlotResponseSchema, before.data);
    expect(beforeBody).toEqual({ existingContestId: null });
    const made = await createContest({
      throwOnError: false,
      client: c,
      path: { id: league.id },
      body: {
        name: tiered.suggestedName,
        sportEventIds: [tiered.sportEventId],
        contestType: tiered.contestType,
        templateId: tiered.templateId,
        startingSlotId: tiered.startingSlotId,
      },
    });
    expect(made.response?.status).toBe(201);
    const { contest } = expectDefined((await getContest({ client: c, path: { contestId: expectDefined(made.data).contest.id } })).data);
    expect(contest.coveredSlots.map((slot) => slot.seasonSlotId)).toEqual(tiered.seasonSlotIds);
    // The contest names its test slot as the offering did: the slot's own name with its label, never the label alone.
    expect(contest.coveredSlots.map((slot) => slot.name)).toEqual([tiered.label]);
    // Now the league has a contest on exactly the offering's slots, which Start shows as View.
    expect(expectMatchesSchema(ContestOfferingAtSlotResponseSchema, (await atSlot(tiered.startingSlotId)).data).existingContestId).toBe(contest.id);
  });
});

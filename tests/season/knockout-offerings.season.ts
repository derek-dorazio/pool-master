/**
 * A setup is offered on a postseason only where creating it there is taken (test code, #3836): the
 * committed playoff sets are sent to one fresh site as the QA load sends it and released, and a
 * league's offerings on each are checked against Create contest. One postseason states its final
 * only after its semifinals are played (the field read places it), so before play its bracket
 * cannot be picked to the final: its Bracket setups are not open, while its survivor and
 * sweepstakes setups, which pick round by round, open and create. A postseason whose every round
 * is reachable from its seats before play still offers its Bracket setups open, and one creates.
 */
import { createContest, listContestConfigTemplates, listContestOfferings, releaseEvent, type Client } from '@poolmaster/contract/sdk';
import { ContestOpening, ContestStatus, ContestType, type Sport } from '@poolmaster/shared/domain';
import { loadCommittedSet } from './committed-set';
import { must } from './harness';
import { contestFromSetup, seasonCast } from './journey';
import { SeasonRun } from './run';

const LIMIT_MS = 20 * 60 * 1000;
/** A postseason whose final's match is stated only after its semifinals. */
const FINAL_STATED_LATER = 'hockey-2026-pwhl-playoffs/pwhl';
/** A postseason whose seats and play-in links reach every round before play. */
const SEATED_TO_THE_FINAL = 'basketball-2026-nba-playoffs/nba';

let run: SeasonRun | undefined;

beforeAll(async () => {
  run = await SeasonRun.start([], () => ({}));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

function started(): SeasonRun {
  if (run === undefined) throw new Error('The site did not start');
  return run;
}

/** The set's one event, loaded and released, unplayed. */
async function releasedPostseason(folder: string): Promise<{ sportLeagueId: string; sport: Sport; eventId: string }> {
  const a = started().admin;
  const { sportLeagueId, sport, eventIds } = await loadCommittedSet(a, folder);
  expect(eventIds).toHaveLength(1);
  const eventId = eventIds[0] ?? '';
  await must(releaseEvent({ client: a, path: { eventId } }), `Release ${folder}`);
  return { sportLeagueId, sport, eventId };
}

/** The league's offerings on the event, each with its template's key. */
async function offeringsOn(commissioner: Client, leagueId: string, { sportLeagueId, eventId }: { sportLeagueId: string; sport: Sport; eventId: string }) {
  const { templates } = await must(listContestConfigTemplates({ client: commissioner, query: { sportLeagueId } }), 'List the setups');
  const keyOf = new Map(templates.map((template) => [template.id, template.templateKey]));
  const { offerings } = await must(listContestOfferings({ client: commissioner, path: { id: leagueId }, query: { sportEventId: eventId } }), 'List the offerings');
  return offerings.filter((offering) => offering.sportEventId === eventId).map((offering) => ({ ...offering, templateKey: keyOf.get(offering.templateId) ?? '' }));
}

test('offers no open Bracket setup on a postseason whose final is stated only after play while its round-by-round setups open and create, and still offers an open Bracket on one seated to the final', async () => {
  const later = await releasedPostseason(FINAL_STATED_LATER);
  const seated = await releasedPostseason(SEATED_TO_THE_FINAL);
  const league = (await seasonCast(started(), 'knockout-offerings')).at(0);
  if (league === undefined) throw new Error('The cast has no league');
  const c = league.commissioner.client;

  // --- The final stated after play: its Bracket setups wait, and Create contest agrees -------------
  const onLater = await offeringsOn(c, league.leagueId, later);
  const laterBrackets = onLater.filter((offering) => offering.contestType === ContestType.BRACKET);
  expect(laterBrackets.length).toBeGreaterThan(0);
  expect(laterBrackets.map((offering) => offering.opening)).toEqual(laterBrackets.map(() => ContestOpening.NOT_YET));
  const bracket = laterBrackets.at(0);
  const refused = await createContest({
    throwOnError: false, client: c, path: { id: league.leagueId },
    body: { name: 'Bracket Before Play', sportEventIds: [later.eventId], contestType: ContestType.BRACKET, templateId: bracket?.templateId ?? '', startingSlotId: bracket?.startingSlotId },
  });
  expect(refused.response?.status).toBe(422);
  // Its round-by-round setups are open, and each kind creates.
  const roundByRound = onLater.filter((offering) => offering.contestType === ContestType.SURVIVOR || offering.contestType === ContestType.RANDOM_DRAW);
  expect(new Set(roundByRound.map((offering) => offering.contestType))).toEqual(new Set([ContestType.SURVIVOR, ContestType.RANDOM_DRAW]));
  expect(roundByRound.map((offering) => offering.opening)).toEqual(roundByRound.map(() => ContestOpening.OPEN));
  for (const contestType of [ContestType.SURVIVOR, ContestType.RANDOM_DRAW]) {
    const offering = roundByRound.find((each) => each.contestType === contestType);
    const contest = await contestFromSetup(c, league.leagueId, later.sportLeagueId, offering?.templateKey ?? '', [later.eventId], offering?.suggestedName ?? '', { startingSlotId: offering?.startingSlotId });
    expect(contest.status).toBe(ContestStatus.OPEN);
  }

  // --- Seated to the final: its Bracket setups are open, and one creates ------------------------------
  const seatedBrackets = (await offeringsOn(c, league.leagueId, seated)).filter((offering) => offering.contestType === ContestType.BRACKET);
  expect(seatedBrackets.length).toBeGreaterThan(0);
  expect(seatedBrackets.map((offering) => offering.opening)).toEqual(seatedBrackets.map(() => ContestOpening.OPEN));
  const seatedBracket = seatedBrackets.at(0);
  const made = await contestFromSetup(c, league.leagueId, seated.sportLeagueId, seatedBracket?.templateKey ?? '', [seated.eventId], seatedBracket?.suggestedName ?? '', { startingSlotId: seatedBracket?.startingSlotId });
  expect(made.status).toBe(ContestStatus.OPEN);
}, LIMIT_MS);

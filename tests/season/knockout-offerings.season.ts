/**
 * A setup is offered on a postseason only where creating it there is taken (test code, #3836): the
 * committed playoff sets are sent to one fresh site as the QA load sends it and released, and a
 * league's offerings on each are checked against Create contest. One postseason states its final
 * only after its semifinals are played (the field read places it), so before play its bracket
 * cannot be picked to the final: its Bracket setups are not open, while its survivor and
 * sweepstakes setups, which pick round by round, open and create. A postseason whose every round
 * is reachable from its seats before play still offers its Bracket setups open, and one creates.
 */
import { createContest, getCreateContestSetUp, listContestConfigTemplates, releaseEvent, type Client } from '@poolmaster/contract/sdk';
import { ContestOpeningReason, ContestStatus, ContestType, type Sport } from '@poolmaster/shared/domain';
import { setUpStartsOf } from '../support/set-up-starts';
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

/** What the league can set up on the event, as Create contest's Set up is answered. */
async function setUpOn(commissioner: Client, leagueId: string, eventId: string) {
  return must(getCreateContestSetUp({ client: commissioner, path: { id: leagueId }, query: { sportEventId: eventId } }), 'Read what Set up offers');
}

test('offers no open Bracket setup on a postseason whose final is stated only after play while its round-by-round setups open and create, and still offers an open Bracket on one seated to the final', async () => {
  const later = await releasedPostseason(FINAL_STATED_LATER);
  const seated = await releasedPostseason(SEATED_TO_THE_FINAL);
  const league = (await seasonCast(started(), 'knockout-offerings')).at(0);
  if (league === undefined) throw new Error('The cast has no league');
  const c = league.commissioner.client;

  // --- The final stated after play: its Bracket setups wait, and Create contest agrees -------------
  const onLater = await setUpOn(c, league.leagueId, later.eventId);
  const waiting = onLater.contestTypes.find((type) => type.contestType === ContestType.BRACKET);
  expect(waiting).toMatchObject({ setUpRefusal: ContestOpeningReason.BRACKET_NOT_SET, presets: [] });
  const { templates } = await must(listContestConfigTemplates({ client: c, query: { sportLeagueId: later.sportLeagueId } }), 'List the setups');
  const bracket = templates.find((template) => template.contestType === ContestType.BRACKET);
  const refused = await createContest({
    throwOnError: false, client: c, path: { id: league.leagueId },
    body: { name: 'Bracket Before Play', sportEventIds: [later.eventId], contestType: ContestType.BRACKET, templateId: bracket?.id ?? '' },
  });
  expect(refused.response?.status).toBe(422);
  // Its round-by-round setups are open, and each kind creates.
  const roundByRound = setUpStartsOf(onLater).filter((start) => start.contestType === ContestType.SURVIVOR || start.contestType === ContestType.RANDOM_DRAW);
  expect(new Set(roundByRound.map((start) => start.contestType))).toEqual(new Set([ContestType.SURVIVOR, ContestType.RANDOM_DRAW]));
  for (const contestType of [ContestType.SURVIVOR, ContestType.RANDOM_DRAW]) {
    const start = roundByRound.find((each) => each.contestType === contestType);
    const contest = await contestFromSetup(c, league.leagueId, later.sportLeagueId, start?.templateKey ?? '', [later.eventId], start?.suggestedName ?? '', { startingSlotId: start?.startingSlotId });
    expect(contest.status).toBe(ContestStatus.OPEN);
  }

  // --- Seated to the final: its Bracket setups are open, and one creates ------------------------------
  const onSeated = await setUpOn(c, league.leagueId, seated.eventId);
  expect(onSeated.contestTypes.find((type) => type.contestType === ContestType.BRACKET)?.setUpRefusal).toBeNull();
  const seatedBracket = setUpStartsOf(onSeated).find((start) => start.contestType === ContestType.BRACKET);
  const made = await contestFromSetup(c, league.leagueId, seated.sportLeagueId, seatedBracket?.templateKey ?? '', [seated.eventId], seatedBracket?.suggestedName ?? '', { startingSlotId: seatedBracket?.startingSlotId });
  expect(made.status).toBe(ContestStatus.OPEN);
}, LIMIT_MS);

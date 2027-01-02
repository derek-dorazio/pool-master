/**
 * The steps of a season journey (test code), each through the generated SDK. Nothing here names a
 * sport, a league or a contest type: what a step does comes from the model the API returns (the
 * Season's slots and their provider places, the league's contest setups, what a pick screen asks
 * for), and what differs between leagues lives in the fake vendor's world and the row table.
 */
import { acceptInvitation, createContest, createLeague, createLeagueSquad, createSportLeagueSeason, enterContest, getChosenGameChoices, getContest, getGamePicks, getSelectionState, getSportLeagueStructure, listActivity, listContestConfigTemplates, listYearContests, listLeagueSquads, listFindings, listSportLeagues, listSportLeagueSeasons, openContest, registerUser, saveGamePicks, selectContestPick, sendLeagueInvitations, submitContestEntry, submitEventSync, submitGamePicks, setSeasonSlotStatus, setSportLeagueSeasonScheduleState, syncLeagueEvents, updateContestEntry, type ChosenGameChoicesResponse, type Client, type GamePicksResponse, type ListSportLeagueSeasonsResponse, type SelectionStateResponse, type SportLeagueStructureResponse, selectSyncProviders } from '@poolmaster/contract/sdk';
import { ApiErrorKind, ContestStatus, SquadStatus } from '@poolmaster/contract';
import { awaitJobsIdle, awaitMail, moveSeasonToNow, must, sdkClient, signIn, sleep } from './harness';
import type { SeasonRun } from './run';
import { runCurrentSeasonRecompute } from './sweeps';
import { leagueEventsListed } from '../support/league-event-reads';
import { syncFindingsIn } from '../support/findings-rows';

const DAY_MS = 24 * 60 * 60 * 1000;

type SelectionGroup = NonNullable<SelectionStateResponse['selectionGroups']>[number];

export type SeasonSlot = ListSportLeagueSeasonsResponse['seasons'][number]['phases'][number]['competitions'][number]['slots'][number];
type StructureSlot = SportLeagueStructureResponse['phases'][number]['competitions'][number]['slots'][number];
type StructureMapping = StructureSlot['providerMappings'][number];
export type ProviderPlace = NonNullable<StructureMapping['providerSeasonPlace']>;

/** The year the run plays: after every Season the reference data holds, so nothing else is in it. */
export async function championshipYearOfItsOwn(admin: Client): Promise<number> {
  const { sportLeagues } = await must(listSportLeagues({ client: admin }), 'List the sport leagues');
  let latest = 0;
  for (const league of sportLeagues) {
    const { seasons } = await must(listSportLeagueSeasons({ client: admin, path: { sportLeagueId: league.id } }), `List ${league.name}'s Seasons`);
    for (const season of seasons) latest = Math.max(latest, season.championshipYear);
  }
  return latest + 1;
}

export interface SyncedLeague {
  id: string;
  name: string;
  seasonId: string;
  /** Each of the Season's slots the provider league maps, in play order, with how the sync finds its games. */
  slots: Array<{ key: string; name: string | null; definitionId: string; slotKind: StructureSlot['slotKind']; seriesGames: number; matchType: StructureMapping['matchType']; providerValue: string | null; place: ProviderPlace | null }>;
}

/**
 * The root admin turns on the league's sync and adds its Season in the run's year (a league with no
 * feed takes no Season), then the run moves the Season's dates around now (the suite's one write
 * past the API): from two days back, or from `startsDaysAgo` days back where a row plays earlier weeks.
 */
export async function addSyncedSeason(run: SeasonRun, urlSegment: string, providerLeagueCode: string, year: number, { startsDaysAgo = 2 }: { startsDaysAgo?: number } = {}): Promise<SyncedLeague> {
  const providerLeagueId = run.providerLeagueIds.get(providerLeagueCode);
  if (providerLeagueId === undefined) throw new Error(`No provider league ${providerLeagueCode}`);
  return addSeasonSyncedFrom(run, urlSegment, { id: providerLeagueId, code: providerLeagueCode }, year, { startsDaysAgo });
}

/**
 * A root admin states the Season's schedule complete through the API (#2644), as for a league whose
 * feed never says so: a cup over every slot of the Season crowns only once it is.
 */
export async function stateScheduleComplete(run: SeasonRun, league: Pick<SyncedLeague, 'id' | 'name' | 'seasonId'>): Promise<void> {
  await must(setSportLeagueSeasonScheduleState({
    client: run.admin,
    path: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId },
    body: { scheduleState: 'COMPLETE', note: 'The league published its whole schedule.' },
  }), `State ${league.name}'s schedule complete`);
}

/**
 * A root admin completes a Season slot no event plays through the API (#2644): a real slot the
 * import made no event for, such as a week played before the league was synced, which nothing else
 * finishes and which `SLOT_NOT_PLAYED` names once its fed end has passed.
 */
export async function finishSlotNoEventPlays(run: SeasonRun, league: Pick<SyncedLeague, 'id' | 'name' | 'seasonId'>, seasonSlotId: string): Promise<void> {
  await must(setSeasonSlotStatus({
    client: run.admin,
    path: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, seasonSlotId },
    body: { toStatus: 'COMPLETED' },
  }), `Complete ${league.name}'s slot ${seasonSlotId}, which no event plays`);
}

/** As `addSyncedSeason`, from any provider's league: the fake vendor's or one of a provider that takes loaded documents. */
export async function addSeasonSyncedFrom(run: SeasonRun, urlSegment: string, providerLeague: { id: string; code: string }, year: number, { startsDaysAgo = 2, endsDaysAhead = 30 }: { startsDaysAgo?: number; endsDaysAhead?: number } = {}): Promise<SyncedLeague> {
  const { sportLeagues } = await must(listSportLeagues({ client: run.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === urlSegment);
  if (!league) throw new Error(`No sport league at ${urlSegment}`);
  const providerLeagueCode = providerLeague.code;
  await must(selectSyncProviders({ client: run.admin, path: { sportLeagueId: league.id }, body: { providerLeagueId: providerLeague.id } }), `Turn on ${league.name}'s sync`);
  const { sportLeagueSeasonId } = await must(createSportLeagueSeason({
    client: run.admin,
    path: { sportLeagueId: league.id },
    body: { name: `Season suite ${String(year)}`, championshipYear: year, startsAt: `${String(year)}-01-01T00:00:00Z`, endsAt: `${String(year)}-12-31T00:00:00Z`, providerSeasonId: String(year) },
  }), `Add ${league.name}'s ${String(year)} Season`);
  return syncedSeason(run, league, providerLeagueCode, sportLeagueSeasonId, { startsDaysAgo, endsDaysAhead });
}

/**
 * As `addSyncedSeason`, on the reference data's own Season of the championship year: for a vendor
 * whose document names only the editions it serves (the World Cup's `seasons[]`, 2018, 2022 and
 * 2026), whose ids the reference data's Seasons already hold. The Season is moved to now the same way.
 */
export async function syncReferenceSeason(run: SeasonRun, urlSegment: string, providerLeagueCode: string, championshipYear: number, { startsDaysAgo = 2, endsDaysAhead = 30 }: { startsDaysAgo?: number; endsDaysAhead?: number } = {}): Promise<SyncedLeague> {
  const providerLeagueId = run.providerLeagueIds.get(providerLeagueCode);
  if (providerLeagueId === undefined) throw new Error(`No provider league ${providerLeagueCode}`);
  const { sportLeagues } = await must(listSportLeagues({ client: run.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === urlSegment);
  if (!league) throw new Error(`No sport league at ${urlSegment}`);
  await must(selectSyncProviders({ client: run.admin, path: { sportLeagueId: league.id }, body: { providerLeagueId } }), `Turn on ${league.name}'s sync`);
  const { seasons } = await must(listSportLeagueSeasons({ client: run.admin, path: { sportLeagueId: league.id } }), `List ${league.name}'s Seasons`);
  const season = seasons.find((each) => each.championshipYear === championshipYear);
  if (!season) throw new Error(`${league.name} has no ${String(championshipYear)} Season`);
  return syncedSeason(run, league, providerLeagueCode, season.id, { startsDaysAgo, endsDaysAhead });
}

/** A Season about to be synced, moved to now and made the league's current one, with the slots its provider league maps. */
async function syncedSeason(run: SeasonRun, league: { id: string; name: string }, providerLeagueCode: string, sportLeagueSeasonId: string, { startsDaysAgo, endsDaysAhead }: { startsDaysAgo: number; endsDaysAhead: number }): Promise<SyncedLeague> {
  // Two days back by default, so a day-only start a row brings forward to yesterday (stored at
  // 00:00 UTC of that day) is still inside the Season.
  await moveSeasonToNow(sportLeagueSeasonId, new Date(Date.now() - startsDaysAgo * DAY_MS), new Date(Date.now() + endsDaysAhead * DAY_MS));
  // The nightly recompute makes it the league's current Season, whose team list the events sync reads.
  await run.whileStopped(runCurrentSeasonRecompute);

  const structure = await must(getSportLeagueStructure({ client: run.admin, path: { sportLeagueId: league.id } }), `Read ${league.name}'s structure`);
  const slots = structure.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots)).flatMap((slot) => {
    const mapping = slot.providerMappings.find((each) => each.providerLeagueCode === providerLeagueCode);
    return mapping ? [{ key: slot.key, name: slot.name, definitionId: slot.id, slotKind: slot.slotKind, seriesGames: slot.seriesGames, matchType: mapping.matchType, providerValue: mapping.providerValue, place: mapping.providerSeasonPlace }] : [];
  });
  return { id: league.id, name: league.name, seasonId: sportLeagueSeasonId, slots };
}

/** The Season's slots as they stand: dates, status and event. */
export async function seasonSlots(admin: Client, league: SyncedLeague): Promise<SeasonSlot[]> {
  const { seasons } = await must(listSportLeagueSeasons({ client: admin, path: { sportLeagueId: league.id } }), `List ${league.name}'s Seasons`);
  const season = seasons.find((each) => each.id === league.seasonId);
  if (!season) throw new Error(`${league.name}'s Season is gone`);
  return season.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots));
}

/**
 * Sync now: the league's events sync, each new event's field sync, then the automatic release
 * sweep. Answers the league's events.
 */
export async function syncAndRelease(run: SeasonRun, league: SyncedLeague, runReleaseSweep: () => Promise<void>) {
  // A scheduled sync the sync's turning on started may have read the Season before its dates
  // moved: it finishes first, so this run, reading every Season, resolves what it raised.
  await awaitJobsIdle(run.admin, new Date(0));
  let since = new Date();
  await must(syncLeagueEvents({ client: run.admin, path: { sportLeagueId: league.id }, body: {} }), `Sync ${league.name}'s events`);
  await awaitJobsIdle(run.admin, since);
  const events = await leagueEventsListed(run.admin, league.id);
  since = new Date();
  for (const event of events) {
    await must(submitEventSync({ client: run.admin, path: { eventId: event.id }, body: { kinds: ['FIELD'] } }), `Sync ${event.id}'s field`);
  }
  await awaitJobsIdle(run.admin, since);
  since = new Date();
  await run.whileStopped(runReleaseSweep);
  await awaitJobsIdle(run.admin, since);
  return leagueEventsListed(run.admin, league.id);
}

/** Sync every Season of the league now for its events (dates and status), waiting for what follows. */
export async function syncEvents(run: SeasonRun, league: SyncedLeague): Promise<void> {
  const since = new Date();
  await must(syncLeagueEvents({ client: run.admin, path: { sportLeagueId: league.id }, body: {} }), `Sync ${league.name}'s events`);
  await awaitJobsIdle(run.admin, since);
}

/** Sync now for an event's field (and the games and bracket a field load places), waiting for what follows. */
export async function syncField(run: SeasonRun, eventId: string): Promise<void> {
  const since = new Date();
  await must(submitEventSync({ client: run.admin, path: { eventId }, body: { kinds: ['FIELD'] } }), `Sync ${eventId}'s field`);
  await awaitJobsIdle(run.admin, since);
}

/**
 * How far ahead a row schedules the games it sets contests up on: entries and picks close at a
 * game's lock, a few minutes before its start (the league's lock profile), so the games start well
 * past that, with room to set up and pick. Once picked, the vendor brings them forward to now
 * (`kickOffNow`) rather than the run waiting for them.
 */
export const SCHEDULE_AHEAD_MS = 30 * 60 * 1000;

/**
 * Where a root admin's window for a slot from the published schedule starts when the row needs the
 * slot locked by its window: late tomorrow, UTC. A slot dated only by its window locks on the
 * window's first day, at a time of day in the league's own zone (its lock profile), so a window on
 * a day still to come keeps the slot taking entries until its games lock it by their kickoffs; and
 * the scores sync, which reads a day either side of today (UTC), still reads a game kicking off in it.
 */
export function lateTomorrowUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 23));
}

/**
 * The vendor brings games forward to start now, as it would a game moved earlier (`bringForward`
 * moves them and answers the last start), and the sync reads the new starts: the events sync for
 * the slots' dates, and the scores and field syncs of each event named for its Games' kickoffs (a
 * feed may send a game's kickoff with its live scores only). Their locks follow
 * them back past now, so their contests go live. `at` is a start a little ahead (games the feed
 * places by a date window start no earlier than their window). Waits until the last has started.
 */
export async function kickOffNow(run: SeasonRun, league: SyncedLeague, eventIds: readonly string[], bringForward: (to: Date) => Date, at = new Date()): Promise<void> {
  const last = bringForward(at);
  await syncEvents(run, league);
  await syncScores(run, eventIds);
  for (const eventId of eventIds) await syncField(run, eventId);
  await sleep(Math.max(0, last.getTime() + 5_000 - Date.now()));
}

/** Sync now for the events' scores, waiting for what follows them. */
export async function syncScores(run: SeasonRun, eventIds: readonly string[]): Promise<void> {
  const since = new Date();
  for (const eventId of eventIds) await must(submitEventSync({ client: run.admin, path: { eventId }, body: { kinds: ['SCORES'] } }), `Sync ${eventId}'s scores`);
  await awaitJobsIdle(run.admin, since);
}

export async function openFindings(admin: Client) {
  return syncFindingsIn(await must(listFindings({ client: admin }), 'List the findings')).filter((finding) => finding.status === 'OPEN');
}

/**
 * Whether a finding asks the root admin if this Season's schedule is complete (#2644). A row that
 * plays only a Season's postseason or tournament never gets an event for its other slots, so once
 * its own slots have all started, `SEASON_SCHEDULE_NOT_COMPLETE` is raised on the findings check's
 * next run, which comes on the tick's cadence and may or may not have come when the row reads its
 * findings (#3667). The schedule is not complete, so the row leaves the question open either way.
 */
export function asksAboutSchedule(seasonId: string) {
  return (finding: { kind: string; sportLeagueSeason?: { id: string } | null }) => finding.kind === 'SEASON_SCHEDULE_NOT_COMPLETE' && finding.sportLeagueSeason?.id === seasonId;
}

export interface Member {
  key: string;
  email: string;
  client: Client;
  squadId: string;
}

const PASSWORD = 'season-suite-password-1';

async function register(baseUrl: string, key: string, run: string): Promise<{ email: string; username: string }> {
  const username = `${key}-${run}`;
  const email = `${username}@season.test`;
  await must(registerUser({ client: sdkClient(baseUrl), body: { username, email, password: PASSWORD, firstName: key, lastName: 'Season' } }), `Register ${key}`);
  return { email, username };
}

/** How a member picks wherever a contest lets them choose: the better seed or side, or the worse. */
export type Lean = 'BEST' | 'WORST';

/** One of the cast's leagues: its commissioner, who plays too, and its members, each with their team in it. */
export interface CastLeague {
  name: string;
  leagueId: string;
  commissioner: Member;
  /** Every member, the commissioner first. */
  members: Member[];
  /** How each member picks in this league. */
  leans: ReadonlyArray<readonly [Member, Lean]>;
  /**
   * The member who guesses a contest's tiebreaker exactly where a row tests one, breaking the tie
   * between the league's alike pickers; undefined in a league with no tie to break.
   */
  tieBreaker: Member | undefined;
}

/** The cast's four members, by key, and how each picks in each league. */
const CAST: ReadonlyArray<{ league: string; commissioner: string; members: readonly string[]; leans: Readonly<Record<string, Lean>>; tieBreaker?: string }> = [
  // Two members pick alike, so every contest the results decide is tied between them, unless the
  // commissioner's exact tiebreaker guess breaks it.
  { league: 'North', commissioner: 'dana', members: ['eli', 'fran'], leans: { dana: 'BEST', eli: 'BEST', fran: 'WORST' }, tieBreaker: 'dana' },
  // One member picks the better side alone, so they win outright.
  { league: 'South', commissioner: 'gus', members: ['eli', 'fran'], leans: { gus: 'WORST', eli: 'BEST', fran: 'WORST' } },
];

/**
 * The suite's one cast (test code): four members and two leagues, each with its own commissioner
 * who plays too, and two members (eli and fran) in both. Every row sets up its contests in both
 * leagues, so a league holds many contests on one event, two leagues hold contests on the same
 * event, and one member's teams are in many contests at once. Each commissioner registers and makes
 * their league; the others are invited by email, open the invitation the email carries, join and
 * have a team. In North two members pick alike (a tie); in South one wins alone.
 */
export async function seasonCast(run: SeasonRun, label: string): Promise<readonly CastLeague[]> {
  const tag = Date.now().toString(36);
  const people = new Map<string, { email: string; client: Client; userId: string }>();
  for (const key of new Set(CAST.flatMap((league) => [league.commissioner, ...league.members]))) {
    const account = await register(run.baseUrl, key, tag);
    people.set(key, { email: account.email, ...await signIn(run.baseUrl, account.username, PASSWORD) });
  }
  const person = (key: string) => {
    const found = people.get(key);
    if (!found) throw new Error(`${key} is not in the cast`);
    return found;
  };
  const leagues: CastLeague[] = [];
  for (const [index, spec] of CAST.entries()) {
    const name = `${label} ${spec.league}`;
    const commissioner = person(spec.commissioner);
    const leagueCode = `SEASON${tag.toUpperCase()}${String(index)}`.slice(0, 16);
    const { league } = await must(createLeague({ client: commissioner.client, body: { name, leagueCode } }), `Create ${name}`);
    const sent = await must(sendLeagueInvitations({ client: commissioner.client, path: { id: league.id }, body: { emails: spec.members.map((key) => person(key).email) } }), `Invite ${name}'s members`);
    await awaitJobsIdle(run.admin, new Date(Date.now() - 60_000));
    const members: Member[] = [{ key: spec.commissioner, email: commissioner.email, client: commissioner.client, squadId: await teamIn(commissioner, league.id, spec.commissioner) }];
    for (const key of spec.members) {
      const { email, client } = person(key);
      const invitation = sent.sent.find((each) => each.email?.toLowerCase() === email);
      if (!invitation) throw new Error(`No invitation to ${name} went to ${email}`);
      const emailed = await awaitMail(run.mail, email, (mail) => mail.text.includes(invitation.inviteCode));
      if (!emailed) throw new Error(`${email} has no email carrying their invitation to ${name}`);
      await must(acceptInvitation({ client, body: { inviteCode: invitation.inviteCode } }), `${key} joins ${name}`);
      members.push({ key, email, client, squadId: await teamIn(person(key), league.id, key) });
    }
    leagues.push({ name, leagueId: league.id, commissioner: members[0], members, leans: members.map((member) => [member, spec.leans[member.key]] as const), tieBreaker: members.find((member) => member.key === spec.tieBreaker) });
  }
  return leagues;
}

/**
 * One more member for a cast league (test code), for a row whose scenario needs more members than
 * the cast's three: registered, invited by email, joined through the invitation the email carries,
 * and given a team, as the cast's own members are.
 */
export async function joinCastLeague(run: SeasonRun, league: CastLeague, key: string): Promise<Member> {
  const account = await register(run.baseUrl, key, Date.now().toString(36));
  const person = { email: account.email, ...await signIn(run.baseUrl, account.username, PASSWORD) };
  const sent = await must(sendLeagueInvitations({ client: league.commissioner.client, path: { id: league.leagueId }, body: { emails: [person.email] } }), `Invite ${key} to ${league.name}`);
  const invitation = sent.sent.find((each) => each.email?.toLowerCase() === person.email);
  if (!invitation) throw new Error(`No invitation to ${league.name} went to ${person.email}`);
  const emailed = await awaitMail(run.mail, person.email, (mail) => mail.text.includes(invitation.inviteCode));
  if (!emailed) throw new Error(`${person.email} has no email carrying their invitation to ${league.name}`);
  await must(acceptInvitation({ client: person.client, body: { inviteCode: invitation.inviteCode } }), `${key} joins ${league.name}`);
  const member: Member = { key, email: person.email, client: person.client, squadId: await teamIn(person, league.leagueId, key) };
  league.members.push(member);
  return member;
}

/** A member's active team in a league, made if they have none yet. */
async function teamIn(person: { client: Client; userId: string }, leagueId: string, key: string): Promise<string> {
  const own = async () => (await must(listLeagueSquads({ client: person.client, path: { id: leagueId } }), 'List the teams')).squads
    .find((squad) => squad.status === SquadStatus.ACTIVE && squad.members.some((member) => member.userId === person.userId));
  let squad = await own();
  if (!squad) {
    await must(createLeagueSquad({ client: person.client, path: { id: leagueId }, body: { name: `Team ${key}` } }), `${key} makes a team`);
    squad = await own();
  }
  if (!squad) throw new Error(`${key} has no team`);
  return squad.id;
}

/** The keys of a league's members who pick a lean: the winners of a contest the results decide, sorted. */
export function keysLeaning(league: CastLeague, lean: Lean): string[] {
  return league.leans.flatMap(([member, each]) => (each === lean ? [member.key] : [])).sort();
}

/**
 * A league's settled results for the year once every named contest is among them (or the wait is
 * up), and each contest's winners by member key, sorted.
 */
export async function settledWinners(league: CastLeague, year: number, contestIds: readonly string[], waitMs: number): Promise<(contestId: string) => string[] | undefined> {
  const read = async () => (await must(listYearContests({ client: league.commissioner.client, path: { id: league.leagueId }, query: { year } }), `List ${league.name}'s results`)).contests;
  const by = Date.now() + waitMs;
  let results = await read();
  while (!contestIds.every((id) => results.some((each) => each.contestId === id)) && Date.now() < by) {
    await sleep(5_000);
    results = await read();
  }
  // A winner who is none of the league's members is kept by team id, so the assertion that follows names it.
  return (contestId) => results.find((each) => each.contestId === contestId)?.winners
    .map((winner) => league.members.find((member) => member.squadId === winner.squadId)?.key ?? winner.squadId).sort();
}

/** The slots a contest covers, in play order, as any member reads them. */
export async function coveredSlots(client: Client, contestId: string) {
  return (await must(getContest({ client, path: { contestId } }), 'Read the contest')).contest.coveredSlots;
}

/** The entry slot of a contest's one covered slot: what a roster entry is submitted on. */
export async function entrySlotOf(client: Client, contestId: string): Promise<string> {
  const [slot] = await coveredSlots(client, contestId);
  return slot.entrySlotId;
}

/**
 * The commissioner makes a contest from the league's setup `templateKey` on the events, and opens
 * it: a squares contest on `squaresGameId`, and one starting at a later Season slot than the
 * events' first at `startingSlotId`.
 */
export async function contestFromSetup(commissioner: Client, leagueId: string, sportLeagueId: string, templateKey: string, sportEventIds: string[], name: string, { squaresGameId, startingSlotId, confirmedSameFormatContestIds }: { squaresGameId?: string; startingSlotId?: string; confirmedSameFormatContestIds?: string[] } = {}) {
  const { templates } = await must(listContestConfigTemplates({ client: commissioner, query: { sportLeagueId } }), 'List the contest setups');
  const template = templates.find((each) => each.templateKey === templateKey);
  if (!template) throw new Error(`The league offers no setup ${templateKey}`);
  const { contest } = await must(createContest({ client: commissioner, path: { id: leagueId }, body: { name, sportEventIds, contestType: template.contestType, templateId: template.id, ...(squaresGameId === undefined ? {} : { sportEventRoundMatchGameId: squaresGameId }), ...(startingSlotId === undefined ? {} : { startingSlotId }), ...(confirmedSameFormatContestIds === undefined ? {} : { confirmedSameFormatContestIds }) } }), `Create ${name}`);
  const opened = await must(openContest({ client: commissioner, path: { id: leagueId, contestId: contest.id } }), `Open ${name}`);
  return opened.contest;
}

/**
 * The Games a league can play a contest of one setup on (#4655), for a setup played on one game:
 * what Create contest's picker lists, and the Game it starts on. Throws when it can start on none.
 */
export async function chosenGames(commissioner: Client, leagueId: string, sportLeagueId: string, templateKey: string, sportEventId: string): Promise<{ defaultGameId: string; games: ChosenGameChoicesResponse['games'] }> {
  const { templates } = await must(listContestConfigTemplates({ client: commissioner, query: { sportLeagueId } }), 'List the contest setups');
  const template = templates.find((each) => each.templateKey === templateKey);
  if (!template) throw new Error(`The league offers no setup ${templateKey}`);
  const { defaultSportEventRoundMatchGameId, games } = await must(getChosenGameChoices({ client: commissioner, path: { id: leagueId }, query: { sportEventId, templateId: template.id } }), `List the games ${templateKey} can be played on`);
  if (defaultSportEventRoundMatchGameId === null) throw new Error(`The event offers no game for ${templateKey}`);
  return { defaultGameId: defaultSportEventRoundMatchGameId, games };
}

/**
 * Which side a member backs in every game: the home side, or the away side. At a neutral site,
 * where neither plays at home, the feed's home team is still side 2 and its away team side 1.
 */
export type Backing = 'HOME' | 'AWAY';

/** The side number a synced game gives the feed's home or away team. */
const SIDE_OF_BACKING: Readonly<Record<Backing, number>> = { AWAY: 1, HOME: 2 };

/**
 * A member's picks for one covered slot, made the way the pick screen allows: one game at a time,
 * backing the same side each time, until the screen takes no more (a refusal) or every game it
 * offers is picked; then the screen's own asks (confidence values, a tiebreaker) are answered, and the entry
 * is submitted when `submit` is set and the screen lets it. The tiebreaker is answered with
 * `tiebreakerGuess` when given, else with the lowest guess the contest takes.
 */
export async function pickSlot(member: Member, contestId: string, entryId: string, contestSeasonSlotId: string, backing: Backing, submit: boolean, tiebreakerGuess?: number): Promise<GamePicksResponse> {
  const path = { contestId, entryId, contestSeasonSlotId };
  let state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  const picks: Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string; confidence?: number }> = [];
  // A ranked pick'em's screen offers only the games of its slate (#2165); every other pool's slate is every game.
  for (const game of state.games.filter((each) => each.inSlate)) {
    const side = (game.sides.find((each) => each.homeAway === backing) ?? game.sides.find((each) => each.homeAway === 'NONE' && each.sideNumber === SIDE_OF_BACKING[backing]))?.team;
    if (!side) continue;
    const next = [...picks, { sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: side.sportEventParticipantId }];
    const withConfidence = state.confidenceValues.length === 0 ? next : next.map((pick, index) => ({ ...pick, confidence: state.confidenceValues[state.confidenceValues.length - 1 - index] }));
    const saved = await saveGamePicks({ throwOnError: false, client: member.client, path, body: { picks: withConfidence, ...(state.tiebreaker ? { tiebreakerValue: tiebreakerGuess ?? state.tiebreaker.min } : {}) } });
    if (saved.data === undefined) {
      // The screen takes no more: the slot takes one pick, or what is stored refuses this one.
      if (picks.length > 0 && (saved.error.error.code === 'PREDICTION_ONE_PICK_REQUIRED' || saved.error.error.kind === ApiErrorKind.CONFLICT)) break;
      throw new Error(`${member.key}'s pick was refused (${String(saved.response?.status)}): ${JSON.stringify(saved.error)}`);
    }
    picks.push(next[next.length - 1]);
    state = saved.data;
  }
  if (submit && state.submitRefusal === null) {
    await must(submitGamePicks({ body: {}, client: member.client, path }), `${member.key} submits`);
    state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  }
  return state;
}

/** The refusal that means "not this team" to `pickBySeed`: a survivor's team used in another round. */
const PICK_REFUSALS_TO_SKIP: ReadonlySet<string> = new Set(['PREDICTION_TEAM_ALREADY_USED']);

/**
 * A member's picks for one covered slot by seed, made the way the pick screen allows: the open game
 * whose two sides are known (or predicted by the member's earlier picks, as a bracket's later rounds
 * are) is picked for the leaned-to seed, then the next, until the screen says the entry can be
 * submitted or no game is left: a survivor week takes one pick, a bracket or pick'em week every game.
 * A pick the screen refuses for a team already used moves on to the next game. Stopping where the
 * screen does, rather than trying every game until one is accepted, keeps a member under the app's
 * request limit, as a real member is (#3330). Then the entry is submitted where the screen lets it.
 * A tiebreaker the screen asks for is answered with `tiebreakerGuess` when given, else with the
 * lowest guess the contest takes.
 */
export async function pickBySeed(member: Member, contestId: string, entryId: string, contestSeasonSlotId: string, lean: Lean, tiebreakerGuess?: number): Promise<GamePicksResponse> {
  const path = { contestId, entryId, contestSeasonSlotId };
  let state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  const picks: Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string | null; fedSeasonSeatId: string | null }> = [];
  const tried = new Set<string>();
  const rank = (seed: number | null) => (seed ?? Number.MAX_SAFE_INTEGER) * (lean === 'BEST' ? 1 : -1);
  // What a side offers: its team (or the team the entry's picks put there), or the play-in-fed seat
  // the entry's picks put there, picked as that seat.
  const choiceOf = (side: GamePicksResponse['games'][number]['sides'][number]) => {
    const team = side.team ?? side.predictedTeam;
    if (team !== null) return { seedNumber: team.seedNumber, sportEventParticipantId: team.sportEventParticipantId, fedSeasonSeatId: null };
    const seat = side.predictedFedSeat;
    return seat === null ? null : { seedNumber: seat.seedNumber, sportEventParticipantId: null, fedSeasonSeatId: seat.seasonSeatId };
  };
  while (state.submitRefusal !== null) {
    const game = state.games.find((each) => !each.locked && !tried.has(each.sportEventRoundMatchId) && each.sides.length === 2 && each.sides.every((side) => choiceOf(side) !== null));
    if (!game) break;
    tried.add(game.sportEventRoundMatchId);
    const [choice] = game.sides.flatMap((side) => { const offered = choiceOf(side); return offered === null ? [] : [offered]; }).sort((left, right) => rank(left.seedNumber) - rank(right.seedNumber));
    const next = [...picks, { sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: choice.sportEventParticipantId, fedSeasonSeatId: choice.fedSeasonSeatId }];
    const saved = await saveGamePicks({ throwOnError: false, client: member.client, path, body: { picks: next, ...(state.tiebreaker ? { tiebreakerValue: tiebreakerGuess ?? state.tiebreaker.min } : {}) } });
    if (saved.data === undefined) {
      if (PICK_REFUSALS_TO_SKIP.has((saved.error as { error?: { code?: string } } | undefined)?.error?.code ?? '')) continue;
      throw new Error(`${member.key}'s pick was refused (${String(saved.response?.status)}): ${JSON.stringify(saved.error)}`);
    }
    picks.push(next[next.length - 1]);
    state = saved.data;
  }
  if (state.submitRefusal === null) {
    await must(submitGamePicks({ body: {}, client: member.client, path }), `${member.key} submits`);
    state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  }
  return state;
}

export async function enter(member: Member, contestId: string): Promise<string> {
  return (await must(enterContest({ client: member.client, path: { contestId } }), `${member.key} enters`)).entry.id;
}

/**
 * A member's roster for a contest picked as a roster (tiers, a budget): in each group, the missing
 * picks from the end of the field's order the member leans to; on a budget, the same, keeping room
 * under the cap for the cheapest rest. Where the contest has a tiebreaker, the entry guesses
 * `tiebreakerGuess`, else the lowest guess it takes. Then the entry is submitted on its entry slot.
 * Answers the contest's tiebreaker, null when it has none.
 */
export async function pickRoster(member: Member, contestId: string, entryId: string, entrySlotId: string, lean: Lean, tiebreakerGuess?: number): Promise<SelectionStateResponse['tiebreaker']> {
  const state = await must(getSelectionState({ client: member.client, path: { contestId }, query: { entryId } }), `${member.key} reads the pick room`);
  type Row = SelectionGroup['participants'][number];
  const orderOf = (row: Row): number => {
    if (row.orderIndex === null || row.orderIndex === undefined) throw new Error(`${row.participantId} has no place in the field's order`);
    return row.orderIndex;
  };
  const byLean = (rows: readonly Row[]): Row[] => [...rows].sort((left, right) => (orderOf(left) - orderOf(right)) * (lean === 'BEST' ? 1 : -1));
  const open = (rows: readonly Row[]) => rows.filter((row) => row.isAvailable && row.isSelected !== true);
  const groups = state.selectionGroups ?? [];
  const budget = state.lineupSummary;
  let chosen: Row[];
  if (budget === undefined || budget === null) {
    chosen = groups.flatMap((group) => byLean(open(group.participants)).slice(0, group.picksFromGroup - group.participants.filter((row) => row.isSelected === true).length));
  } else {
    const pool = groups.flatMap((group) => open(group.participants));
    const prices = pool.map((row) => row.price ?? 0).sort((left, right) => left - right);
    chosen = [];
    let remaining = budget.remaining;
    for (const row of byLean(pool)) {
      const left = budget.openSlots - chosen.length - 1;
      if (left < 0) break;
      // An approximation on purpose: the cheapest rows may include this one, which is enough to stay under the cap here.
      const cheapestRest = prices.filter((_, index) => index < left).reduce((sum, price) => sum + price, 0);
      if ((row.price ?? 0) + cheapestRest > remaining) continue;
      chosen.push(row);
      remaining -= row.price ?? 0;
    }
  }
  for (const row of chosen) {
    await must(selectContestPick({ client: member.client, path: { contestId, entryId, sportEventParticipantId: row.sportEventParticipantId } }), `${member.key} picks`);
  }
  if (state.tiebreaker) await must(updateContestEntry({ client: member.client, path: { contestId, entryId }, body: { tiebreakerValue: tiebreakerGuess ?? state.tiebreaker.min } }), `${member.key} guesses the tiebreaker`);
  await must(submitContestEntry({ body: {}, client: member.client, path: { contestId, entryId, contestSeasonSlotId: entrySlotId } }), `${member.key} submits`);
  return state.tiebreaker;
}

/**
 * Waits until a finding the sync tick's own findings check raises is open (#3778). The row waits
 * for the finding rather than for a CHECK_PROVIDER_FINDINGS job row: a check that opens and
 * resolves nothing leaves no row (#1865), so once the raising run has gone by, often before the
 * row starts waiting, no later run shows on Activity at all.
 */
export async function awaitOpenFinding(admin: Client, matches: (finding: Awaited<ReturnType<typeof openFindings>>[number]) => boolean, what: string, timeoutMs = 240_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if ((await openFindings(admin)).some(matches)) return;
    if (Date.now() - started > timeoutMs) throw new Error(`No open finding ${what} after ${String(timeoutMs / 1000)} s`);
    await sleep(1_000);
  }
}

/**
 * Waits for a job of the type to finish after `since`, as the sync tick queues it on its own. Not
 * for a job type whose run that changes nothing leaves no row (#1865), such as the findings check:
 * wait for what that run does instead (`awaitOpenFinding`).
 */
export async function awaitJob(admin: Client, type: string, since: Date, timeoutMs = 240_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const { jobs } = await must(listActivity({ client: admin, query: { from: since.toISOString(), view: 'ALL' } }), 'Read Activity');
    if (jobs.some((job) => job.type === type && job.status === 'SUCCEEDED')) return;
    if (Date.now() - started > timeoutMs) throw new Error(`No ${type} job finished since ${since.toISOString()}`);
    await sleep(1_000);
  }
}

/**
 * Whether a survivor is over once its first slot is played (#4625): in a league with one member
 * leaning BEST every other member goes out there, so one entry is left and the contest ends on that
 * slot. Waits for the settle that ends it, and checks it lists no slot after.
 */
export async function survivorEndedOnFirstSlot(league: CastLeague, contestId: string): Promise<boolean> {
  if (keysLeaning(league, 'BEST').length > 1) return false;
  await awaitContestStatus(league.commissioner.client, contestId, ContestStatus.COMPLETED);
  expect(await coveredSlots(league.commissioner.client, contestId)).toHaveLength(1);
  return true;
}

/**
 * Waits until a contest reads `status` (#3887). A finished slot's settle fans out one job per
 * contest, which has no sport league scope, so the sender's wait for the league's jobs does not
 * cover it: a check of a settled contest waits for the contest itself.
 */
export async function awaitContestStatus(client: Client, contestId: string, status: ContestStatus, timeoutMs = 240_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const { contest } = await must(getContest({ client, path: { contestId } }), 'Read the contest');
    if (contest.status === status) return;
    if (Date.now() - started > timeoutMs) throw new Error(`Contest ${contestId} is ${contest.status}, not ${status}, after ${String(timeoutMs)} ms`);
    await sleep(1_000);
  }
}

/** Waits until a contest's pick room offers players to pick: its tier set is built once its slot is due and the box scores before it are in. */
export async function awaitPickRoom(member: Member, contestId: string, entryId: string, timeoutMs = 240_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const state = await must(getSelectionState({ client: member.client, path: { contestId }, query: { entryId } }), `${member.key} reads the pick room`);
    if ((state.selectionGroups ?? []).some((group) => group.participants.length > 0)) return;
    if (Date.now() - started > timeoutMs) throw new Error(`Contest ${contestId} offers no players to pick`);
    await sleep(2_000);
  }
}

/**
 * The steps of a season journey (test code), each through the generated SDK. Nothing here names a
 * sport, a league or a contest type: what a step does comes from the model the API returns (the
 * Season's slots and their provider places, the league's contest setups, what a pick screen asks
 * for), and what differs between leagues lives in the fake vendor's world and the row table.
 */
import {
  getContest,
  acceptInvitation,
  createContest,
  createLeague,
  createLeagueSquad,
  createSportLeagueSeason,
  enterContest,
  getGamePicks,
  getSelectionState,
  getSportLeagueStructure,
  listContestConfigTemplates,
  listEvents,
  listLeagueSquads,
  listProviderSyncFindings,
  listSportLeagueSeasons,
  listSportLeagues,
  openContest,
  registerUser,
  saveGamePicks,
  selectContestPick,
  sendLeagueInvitations,
  submitEventSync,
  submitContestEntry,
  submitGamePicks,
  syncLeagueEvents,
  updateSportLeague,
} from '@poolmaster/shared/generated/hey-api';
import type { GamePicksResponse, SelectionStateResponse, ListSportLeagueSeasonsResponse, SportLeagueStructureResponse } from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { awaitJobsIdle, awaitMail, moveSeasonToNow, must, sdkClient, signIn } from './harness';
import type { SeasonRun } from './run';
import { runCurrentSeasonRecompute } from './sweeps';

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
 * past the API).
 */
export async function addSyncedSeason(run: SeasonRun, urlSegment: string, providerLeagueCode: string, year: number): Promise<SyncedLeague> {
  const { sportLeagues } = await must(listSportLeagues({ client: run.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === urlSegment);
  if (!league) throw new Error(`No sport league at ${urlSegment}`);
  const providerLeagueId = run.providerLeagueIds.get(providerLeagueCode);
  if (providerLeagueId === undefined) throw new Error(`No provider league ${providerLeagueCode}`);
  await must(updateSportLeague({ client: run.admin, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: providerLeagueId } }), `Turn on ${league.name}'s sync`);
  const { sportLeagueSeasonId } = await must(createSportLeagueSeason({
    client: run.admin,
    path: { sportLeagueId: league.id },
    body: { name: `Season suite ${String(year)}`, championshipYear: year, startsAt: `${String(year)}-01-01T00:00:00Z`, endsAt: `${String(year)}-12-31T00:00:00Z`, providerSeasonId: String(year) },
  }), `Add ${league.name}'s ${String(year)} Season`);
  await moveSeasonToNow(sportLeagueSeasonId, new Date(Date.now() - DAY_MS), new Date(Date.now() + 30 * DAY_MS));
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
  const { events } = await must(listEvents({ client: run.admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s events`);
  since = new Date();
  for (const event of events) {
    await must(submitEventSync({ client: run.admin, path: { eventId: event.id }, body: { kinds: ['FIELD'] } }), `Sync ${event.id}'s field`);
  }
  await awaitJobsIdle(run.admin, since);
  since = new Date();
  await run.whileStopped(runReleaseSweep);
  await awaitJobsIdle(run.admin, since);
  return (await must(listEvents({ client: run.admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s events`)).events;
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

/** Sync now for the events' scores, waiting for what follows them. */
export async function syncScores(run: SeasonRun, eventIds: readonly string[]): Promise<void> {
  const since = new Date();
  for (const eventId of eventIds) await must(submitEventSync({ client: run.admin, path: { eventId }, body: { kinds: ['SCORES'] } }), `Sync ${eventId}'s scores`);
  await awaitJobsIdle(run.admin, since);
}

export async function openFindings(admin: Client) {
  return (await must(listProviderSyncFindings({ client: admin }), 'List the sync findings')).findings.filter((finding) => finding.status === 'OPEN');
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

/**
 * A commissioner registers and makes a league; the members are invited by email, each opens the
 * invitation the email carries, joins and has a team.
 */
export async function leagueWithMembers(run: SeasonRun, name: string, memberKeys: readonly string[]): Promise<{ leagueId: string; commissioner: Client; members: Member[] }> {
  const tag = Date.now().toString(36);
  const commissionerAccount = await register(run.baseUrl, 'commissioner', tag);
  const commissioner = (await signIn(run.baseUrl, commissionerAccount.username, PASSWORD)).client;
  const leagueCode = `SEASON${tag.toUpperCase()}`.slice(0, 16);
  const { league } = await must(createLeague({ client: commissioner, body: { name, leagueCode } }), `Create ${name}`);
  const accounts = [];
  for (const key of memberKeys) accounts.push({ key, ...await register(run.baseUrl, key, tag) });
  const sent = await must(sendLeagueInvitations({ client: commissioner, path: { id: league.id }, body: { emails: accounts.map((account) => account.email) } }), 'Invite the members');
  await awaitJobsIdle(run.admin, new Date(Date.now() - 60_000));

  const members: Member[] = [];
  for (const account of accounts) {
    const invitation = sent.sent.find((each) => each.email?.toLowerCase() === account.email);
    if (!invitation) throw new Error(`No invitation went to ${account.email}`);
    const emailed = await awaitMail(run.mail, account.email, (mail) => mail.text.includes(invitation.inviteCode));
    if (!emailed) throw new Error(`${account.email} has no email carrying their invitation`);
    const { client, userId } = await signIn(run.baseUrl, account.username, PASSWORD);
    await must(acceptInvitation({ client, body: { inviteCode: invitation.inviteCode } }), `${account.key} joins`);
    let squads = (await must(listLeagueSquads({ client, path: { id: league.id } }), 'List the teams')).squads;
    let own = squads.find((squad) => squad.isActive && squad.members.some((member) => member.userId === userId));
    if (!own) {
      await must(createLeagueSquad({ client, path: { id: league.id }, body: { name: `Team ${account.key}` } }), `${account.key} makes a team`);
      squads = (await must(listLeagueSquads({ client, path: { id: league.id } }), 'List the teams')).squads;
      own = squads.find((squad) => squad.isActive && squad.members.some((member) => member.userId === userId));
    }
    if (!own) throw new Error(`${account.key} has no team`);
    members.push({ key: account.key, email: account.email, client, squadId: own.id });
  }
  return { leagueId: league.id, commissioner, members };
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

/** The commissioner makes a contest from the league's setup `templateKey` on the events, and opens it. */
export async function contestFromSetup(commissioner: Client, leagueId: string, sportLeagueId: string, templateKey: string, sportEventIds: string[], name: string, squaresGameId?: string) {
  const { templates } = await must(listContestConfigTemplates({ client: commissioner, query: { sportLeagueId, active: true } }), 'List the contest setups');
  const template = templates.find((each) => each.templateKey === templateKey);
  if (!template) throw new Error(`The league offers no setup ${templateKey}`);
  const { contest } = await must(createContest({ client: commissioner, path: { id: leagueId }, body: { name, sportEventIds, contestType: template.contestType, templateId: template.id, ...(squaresGameId === undefined ? {} : { sportEventRoundMatchGameId: squaresGameId }) } }), `Create ${name}`);
  const opened = await must(openContest({ client: commissioner, path: { id: leagueId, contestId: contest.id } }), `Open ${name}`);
  return opened.contest;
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
 * backing the same side each time, until the screen takes no more (a refusal) or every game is
 * picked; then the screen's own asks (confidence values, a tiebreaker) are answered, and the entry
 * is submitted when `submit` is set and the screen lets it.
 */
export async function pickSlot(member: Member, contestId: string, entryId: string, contestSeasonSlotId: string, backing: Backing, submit: boolean): Promise<GamePicksResponse> {
  const path = { contestId, entryId, contestSeasonSlotId };
  let state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  const picks: Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string; confidence?: number }> = [];
  for (const game of state.games) {
    const side = (game.sides.find((each) => each.homeAway === backing) ?? game.sides.find((each) => each.homeAway === 'NONE' && each.sideNumber === SIDE_OF_BACKING[backing]))?.team;
    if (!side) continue;
    const next = [...picks, { sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: side.sportEventParticipantId }];
    const withConfidence = state.confidenceValues.length === 0 ? next : next.map((pick, index) => ({ ...pick, confidence: state.confidenceValues[state.confidenceValues.length - 1 - index] }));
    const saved = await saveGamePicks({ client: member.client, path, body: { picks: withConfidence, ...(state.tiebreaker ? { tiebreakerValue: state.tiebreaker.min } : {}) } });
    if (saved.data === undefined) {
      if (saved.response?.status === 409 && picks.length > 0) break;
      throw new Error(`${member.key}'s pick was refused (${String(saved.response?.status)}): ${JSON.stringify(saved.error)}`);
    }
    picks.push(next[next.length - 1]);
    state = saved.data;
  }
  if (submit && state.canSubmit) {
    await must(submitGamePicks({ client: member.client, path }), `${member.key} submits`);
    state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  }
  return state;
}

/** The refusals that mean "not this game" to `pickBySeed`: a survivor's second pick in a round, and a team used in another round. */
const PICK_REFUSALS_TO_SKIP: ReadonlySet<string> = new Set(['PREDICTION_ONE_PICK_REQUIRED', 'PREDICTION_TEAM_ALREADY_USED']);

/** Which end of the seeds a member picks: the better seed of every game, or the worse. */
export type SeedLean = 'BEST' | 'WORST';

/**
 * A member's picks for one covered slot by seed, made the way the pick screen allows: the open game
 * whose two sides are known (or predicted by the member's earlier picks, as a bracket's later rounds
 * are) is picked for the leaned-to seed, then the next, until no game is left; a pick the screen
 * refuses (a survivor's second pick in a slot, or a team already used) moves on to the next game.
 * Then the entry is submitted where the screen lets it.
 */
export async function pickBySeed(member: Member, contestId: string, entryId: string, contestSeasonSlotId: string, lean: SeedLean): Promise<GamePicksResponse> {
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
  for (;;) {
    const game = state.games.find((each) => !each.locked && !tried.has(each.sportEventRoundMatchId) && each.sides.length === 2 && each.sides.every((side) => choiceOf(side) !== null));
    if (!game) break;
    tried.add(game.sportEventRoundMatchId);
    const [choice] = game.sides.flatMap((side) => { const offered = choiceOf(side); return offered === null ? [] : [offered]; }).sort((left, right) => rank(left.seedNumber) - rank(right.seedNumber));
    const next = [...picks, { sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: choice.sportEventParticipantId, fedSeasonSeatId: choice.fedSeasonSeatId }];
    const saved = await saveGamePicks({ client: member.client, path, body: { picks: next, ...(state.tiebreaker ? { tiebreakerValue: state.tiebreaker.min } : {}) } });
    if (saved.data === undefined) {
      if (PICK_REFUSALS_TO_SKIP.has((saved.error as { error?: { code?: string } } | undefined)?.error?.code ?? '')) continue;
      throw new Error(`${member.key}'s pick was refused (${String(saved.response?.status)}): ${JSON.stringify(saved.error)}`);
    }
    picks.push(next[next.length - 1]);
    state = saved.data;
  }
  if (state.canSubmit) {
    await must(submitGamePicks({ client: member.client, path }), `${member.key} submits`);
    state = await must(getGamePicks({ client: member.client, path }), `${member.key} reads their picks`);
  }
  return state;
}

export async function enter(member: Member, contestId: string): Promise<string> {
  return (await must(enterContest({ client: member.client, path: { contestId } }), `${member.key} enters`)).entry.id;
}

/** Which end of the field a member leans to: the best by the field's order, or the worst. */
export type RosterLean = 'BEST' | 'WORST';

/**
 * A member's roster for a contest picked as a roster (tiers, a budget): in each group, the missing
 * picks from the end of the field's order the member leans to; on a budget, the same, keeping room
 * under the cap for the cheapest rest. Then the entry is submitted on its entry slot.
 */
export async function pickRoster(member: Member, contestId: string, entryId: string, entrySlotId: string, lean: RosterLean): Promise<void> {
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
  await must(submitContestEntry({ client: member.client, path: { contestId, entryId, contestSeasonSlotId: entrySlotId } }), `${member.key} submits`);
}

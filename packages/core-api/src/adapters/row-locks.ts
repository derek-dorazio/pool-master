/**
 * Every row lock and transaction advisory lock the app takes (#3154): `SELECT … FOR UPDATE`,
 * `FOR NO KEY UPDATE` and `pg_advisory_xact_lock`, which Prisma has no API for. One method per
 * table and strength, so an adapter names what it locks and never writes SQL: an adapter's own
 * client has no raw statements (`core/repository-client.ts`), and this is one of the few holders
 * of the full client.
 *
 * It takes no transaction argument. The composition root builds it with the app's unit-of-work
 * client, which sends a raw statement to the transaction of the unit of work that is open
 * (`core/unit-of-work.ts`), so a lock joins the caller's transaction and lasts until it ends. With
 * no unit of work open a lock would be released the moment it was taken, so taking one throws.
 *
 * `FOR NO KEY UPDATE`, where a lock below takes it, leaves rows that reference the locked one free
 * to be written: a new row pointing at it takes only a key-share lock, which this does not block.
 * `FOR UPDATE` conflicts with that key-share lock, for a caller that must see or stop new child rows.
 *
 * A unit of work remembers the sport event rows it has locked, and at what strength (#3731): a
 * second request for one it holds as strongly sends no statement, and a stronger one is taken. The
 * memory lives with the unit, so a new unit starts with none, and a savepoint rolled back to forgets
 * what was taken inside it, as Postgres releases those locks (`mayFailOnConstraint`, the one
 * savepoint a unit opens). The lock order (`rules/architecture-rules.md` §5: provider, sport
 * league, Season, sport event, participant, league, team, contest, cup, then Season competition
 * and Season phase) is the callers', who still make every call their proof needs (*What shares a
 * transaction*); one part of it is asserted at run time: a unit that has taken a Season
 * competition or phase takes no other lock of this class after it (#3888).
 * The locks that answer a row's columns (a league's or a team's status) are not remembered: a
 * skipped one could not answer what the row holds now.
 */
import type { Guarded } from '../core/unit-of-work';
import type { Prisma, PrismaClient } from '@prisma/client';
import { UserStatus, type LeaguePlan, type LeagueStatus, type SquadStatus } from '@poolmaster/shared/domain';
import { inUnitOfWork, rememberRowLocks, rememberStatusLocks, RowLockStrength, rowLocksNotHeld, statusLocksTaken } from '../core/unit-of-work';

/** The sport events' table, as the unit of work remembers its row locks by (#3731). */
const SPORT_EVENTS = 'sport_events';

export class RowLocks {
  constructor(private readonly client: Pick<PrismaClient, '$queryRaw' | '$executeRaw'> & Guarded) {}

  /** The client inside the open unit of work; a lock taken with none open would not be held. */
  private held(): Pick<PrismaClient, '$queryRaw' | '$executeRaw'> {
    if (!inUnitOfWork()) throw new Error('A row lock was taken outside a unit of work, where it is released at once. Take it inside the transaction it protects.');
    // Season competitions and phases are last in the lock order (#3888): nothing locks after them.
    if (statusLocksTaken()) throw new Error('A row lock was taken after the unit took a Season competition or phase, which are last in the lock order (architecture-rules.md §5). Ask for their refresh with refreshStatusesAtClose, the closing step of its unit.');
    return this.client;
  }

  /** The client for the last locks of a unit, a Season competition's or phase's: after them `held` refuses any other. */
  private tail(): Pick<PrismaClient, '$queryRaw' | '$executeRaw'> {
    if (!inUnitOfWork()) throw new Error('A row lock was taken outside a unit of work, where it is released at once. Take it inside the transaction it protects.');
    rememberStatusLocks();
    return this.client;
  }

  /**
   * The contest's row (#644). Recording a random draw and creating or deleting an entry each take
   * it first, so they run one after the other and the second sees what the first committed: a
   * draw sees the entry that came in ahead of it, and an entry write sees the draw that closed
   * the contest.
   */
  async contest(contestId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "contests" WHERE id = ${contestId}::uuid FOR UPDATE`;
  }

  /**
   * Several contests' rows (#646), always in id order, so two writers that lock an overlapping
   * set of contests cannot each hold one the other is waiting for.
   */
  async contests(contestIds: Iterable<string>): Promise<void> {
    for (const contestId of [...new Set(contestIds)].sort()) {
      await this.contest(contestId);
    }
  }

  /**
   * The rows of the contests under `contestIds` in one statement, in id order (#1195), for a
   * caller locking a whole batch. The caller re-reads under the locks whatever it decided on
   * before them: a writer it waited for has committed by then.
   */
  async contestsAtOnce(contestIds: readonly string[]): Promise<void> {
    if (contestIds.length === 0) return;
    await this.held().$queryRaw`SELECT id FROM "contests" WHERE id = ANY(${[...contestIds]}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  /**
   * One entry's row (#1259). A roster pick change takes it before it reads the entry's picks, so
   * two changes to one entry run one after the other and the second decides on what the first
   * wrote: a full roster is never overfilled, and a repeated pick of one golfer finds the first
   * instead of tripping the one-pick-per-golfer index.
   */
  async contestEntry(entryId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "contest_entries" WHERE id = ${entryId}::uuid FOR UPDATE`;
  }

  /**
   * The member's row, `FOR NO KEY UPDATE` (#1264). A refresh-token rotation and a reuse revoke
   * each take it first, so they run one after the other: a revoke sees the token a rotation ahead
   * of it inserted, and a rotation behind a revoke finds its token revoked. An account delete
   * takes it before deleting the tokens, the same order, so it cannot deadlock with a refresh.
   */
  async member(userId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "users" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
  }

  /**
   * The account's row, `FOR UPDATE`, taken by its delete (#3561). Unlike the member's lock it
   * conflicts with the key-share lock an insert that names the account takes through its foreign
   * key, so a join or a seat for the account and its delete take turns: the delete counts a row
   * inserted first, and an insert behind the delete finds the account gone. It also waits for and
   * blocks the member's lock, so it keeps that lock's order with a refresh. Answers false when
   * the account is gone. An account deleting itself takes it as its route's first lock, ahead of
   * the key share every other write route takes on its actor (`actor`, #3580): a key share first
   * would let a join behind the delete share the row and insert before the delete could lock it.
   */
  async memberForDelete(userId: string): Promise<boolean> {
    const rows = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "users" WHERE id = ${userId}::uuid FOR UPDATE`;
    return rows.length === 1;
  }

  /**
   * The signed-in actor's row, `FOR KEY SHARE`, the first lock of each write route's unit of work
   * (#3580). Answers false when the account is gone, so a write from a deleted account's live
   * access token is refused before it writes. It waits behind a delete in flight, which holds the
   * row `FOR UPDATE` (`memberForDelete`), and then finds the row gone; every other lock on a user
   * row is weaker than `FOR UPDATE` and leaves it free (`rules/architecture-rules.md` §5).
   */
  async actor(userId: string): Promise<boolean> {
    const rows = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "users" WHERE id = ${userId}::uuid FOR KEY SHARE`;
    return rows.length === 1;
  }

  /**
   * The active root admins' rows, `FOR NO KEY UPDATE`, in id order; answers their ids (#2474).
   * Every write that can take a root admin out of ACTIVE or out of the role takes it first, so
   * two such writes never deadlock and the second waits for the first to commit. Postgres then
   * re-checks the WHERE against the committed rows, so the second writer sees the root admins as
   * they stand after the first.
   */
  async activeRootAdmins(): Promise<string[]> {
    const rows = await this.held().$queryRaw<{ id: string }[]>`
    SELECT id FROM "users"
    WHERE is_root_admin = true AND status = ${UserStatus.ACTIVE}::"UserStatus"
    ORDER BY id
    FOR NO KEY UPDATE`;
    return rows.map((row) => row.id);
  }

  /**
   * The league's row, `FOR UPDATE`: a plan change, a contest counted against its plan's cap, a
   * contest's expansion (#3571), or the league's delete. Answers the league's status as the lock
   * read it, or null when there is no such league, so each decides on what a status move that ran
   * first committed (#3024, #3571).
   */
  async league(leagueId: string): Promise<LeagueStatus | null> {
    const [row] = await this.held().$queryRaw<{ status: LeagueStatus }[]>`SELECT status FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`;
    return row?.status ?? null;
  }

  /**
   * The team's row, `FOR NO KEY UPDATE` (#3024, #3552); answers the team's status as the lock read
   * it, or null when there is no such team. Every write to a team's seats or its status takes it
   * first, in the adapter that writes, so a seat begun and the team's last seat ending take turns,
   * and the second decides on what the first committed: an active seat is only ever on an active
   * team. It changes no key of the team, so it does not wait for the key-share locks a new entry or
   * a settlement holds on the team (#3532, #3547), and they do not wait for it. Taken after the
   * league's row and before any contest's (`architecture-rules.md` §5).
   */
  async squadForSeats(squadId: string): Promise<SquadStatus | null> {
    const [row] = await this.held().$queryRaw<{ status: SquadStatus }[]>`SELECT status FROM "squads" WHERE id = ${squadId}::uuid FOR NO KEY UPDATE`;
    return row?.status ?? null;
  }

  /**
   * The team's row, `FOR UPDATE` (#3024, #3552): a team's delete. It conflicts with the key-share
   * locks a new entry or a settlement holds on the team, so the delete waits for them and they for
   * it, and no child row names the team once it holds; it conflicts with `squadForSeats` too.
   * Answers the team's status as the lock read it, or null when there is no such team. Taken after
   * the league's row and before any contest's (`architecture-rules.md` §5).
   */
  async squadForDelete(squadId: string): Promise<SquadStatus | null> {
    const [row] = await this.held().$queryRaw<{ status: SquadStatus }[]>`SELECT status FROM "squads" WHERE id = ${squadId}::uuid FOR UPDATE`;
    return row?.status ?? null;
  }

  /**
   * The team's row, `FOR KEY SHARE` (#3532): the lock a new contest entry's foreign key to the team
   * takes anyway, taken up front so an entry holds the team before its contest, the one order
   * (`architecture-rules.md` §5). A team's delete holds the row `FOR UPDATE` and then its
   * contests', so the entry waits for it rather than holding a contest the delete needs. Many
   * entries of one team share it. False when there is no such team: a delete it waited for
   * committed first.
   */
  async squadForEntry(squadId: string): Promise<boolean> {
    const rows = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR KEY SHARE`;
    return rows.length > 0;
  }

  /**
   * The league's row, then the given teams' rows in id order in one statement, all `FOR KEY SHARE`
   * (#3547, #3556, #3572): the locks the rows a unit will insert take on the league and the teams
   * they name, taken up front in the one order (`architecture-rules.md` §5), before its contest's,
   * cup's or any later lock: a settlement's finishes, a cup's crowned standings. A league's delete
   * holds the league `FOR UPDATE` and then its teams, and a team's delete holds the team, so either
   * the unit waits for the delete or the delete for the unit, never each for the other. A key share
   * conflicts with nothing but `FOR UPDATE`, so the unit waits for no other writer of those rows.
   * Answers whether the league is there (false when a delete took it first), and which of the
   * given teams are gone: deleted before, or by a delete this waited for (#3592).
   */
  async leagueAndTeams(leagueId: string, squadIds: readonly string[]): Promise<LeagueAndTeamsHeld> {
    const league = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR KEY SHARE`;
    if (league.length === 0) return { league: false };
    const asked = [...new Set(squadIds)];
    if (asked.length === 0) return { league: true, goneSquadIds: [] };
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "squads" WHERE id = ANY(${asked}::uuid[]) ORDER BY id FOR KEY SHARE`;
    const present = new Set(locked.map((row) => row.id));
    return { league: true, goneSquadIds: asked.filter((id) => !present.has(id)) };
  }

  /** The league's row, `FOR NO KEY UPDATE`: a join or a membership change. */
  async leagueForMembership(leagueId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR NO KEY UPDATE`;
  }

  /**
   * The rows, in id order, of the leagues on `plan` whose plan renews after `after` and before
   * `before`; answers their ids. The lock re-checks each row's date once it is free.
   */
  async leaguesRenewingBetween(plan: LeaguePlan, after: Date, before: Date): Promise<string[]> {
    const rows = await this.held().$queryRaw<{ id: string }[]>`
        SELECT id FROM "leagues"
        WHERE "plan_renews_at" > ${after} AND "plan_renews_at" < ${before}
          AND "plan" = ${plan}::"PrismaLeaguePlan"
        ORDER BY id
        FOR UPDATE`;
    return rows.map((row) => row.id);
  }

  /**
   * The rows, in id order, of the leagues on a paid plan that renewed at or before `now`; answers
   * each with its plan. The lock re-checks each row, so one extended meanwhile is left out. The
   * same predicate as `PrismaLeagueRepository.hasEndedPlans`, which the sweep reads to queue the move.
   */
  async leaguesWithEndedPlans(now: Date): Promise<Array<{ id: string; plan: LeaguePlan }>> {
    return this.held().$queryRaw<Array<{ id: string; plan: LeaguePlan }>>`
        SELECT id, plan FROM "leagues"
        WHERE "plan_renews_at" <= ${now} AND plan <> 'FREE'
        ORDER BY id
        FOR UPDATE`;
  }

  /** The sport league's row, `FOR UPDATE`; false when there is no such sport league. */
  async sportLeague(sportLeagueId: string): Promise<boolean> {
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_leagues" WHERE id = ${sportLeagueId}::uuid FOR UPDATE`;
    return locked.length > 0;
  }

  /**
   * The sport event's row, `FOR NO KEY UPDATE` (#3501): the lock of an override subject whose
   * feed writer works one event at a time (a Game, a Game side, a field row). A root admin's
   * override action and the feed's write step of that event each take it first, so they never
   * interleave: the feed reads its standing overrides under it, in the transaction that writes.
   * `NO KEY` leaves new rows under the event (a Game, a field row) free to be inserted meanwhile.
   * False when there is no such event.
   *
   * The unit of work remembers it (#3731): an entry takes it before its reads, and the writer it
   * calls takes it again for its own proof, which costs no second statement. The answer of a lock
   * the unit holds is true: no other writer can delete a row the unit holds `FOR NO KEY UPDATE`.
   */
  async sportEvent(sportEventId: string): Promise<boolean> {
    // With no unit open none is held, so the lock below refuses as ever.
    if (rowLocksNotHeld(SPORT_EVENTS, [sportEventId], RowLockStrength.NO_KEY_UPDATE).length === 0) return true;
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR NO KEY UPDATE`;
    if (locked.length > 0) rememberRowLocks(SPORT_EVENTS, [sportEventId], RowLockStrength.NO_KEY_UPDATE);
    return locked.length > 0;
  }


  /**
   * Several sport events' rows in one statement, in id order, `FOR NO KEY UPDATE` as `sportEvent`
   * takes one (#3555): a unit that writes many events' values at once, such as the slot
   * tiebreaker refresh, takes them all before it reads, as `contestsAtOnce` takes contests. The
   * events the unit already holds are skipped, and the rest locked in id order (#3731).
   */
  async sportEventsAtOnce(sportEventIds: readonly string[]): Promise<void> {
    const toLock = rowLocksNotHeld(SPORT_EVENTS, [...new Set(sportEventIds)], RowLockStrength.NO_KEY_UPDATE);
    if (toLock.length === 0) return;
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_events" WHERE id = ANY(${toLock}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    rememberRowLocks(SPORT_EVENTS, locked.map((row) => row.id), RowLockStrength.NO_KEY_UPDATE);
  }

  /**
   * The Season's row, `FOR NO KEY UPDATE` (#2644): the lock of an override subject whose feed
   * writer writes a Season's own facts (whether its schedule is complete). A root admin's entry or
   * override action on such a fact and the feed's write of it each take it first, so they never
   * interleave. Taken after the sport league's row and before any event's (`architecture-rules.md`
   * §5). `NO KEY` leaves new rows under the Season (a slot, an event) free to be inserted meanwhile.
   * False when there is no such Season.
   */
  async sportLeagueSeason(sportLeagueSeasonId: string): Promise<boolean> {
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_league_seasons" WHERE id = ${sportLeagueSeasonId}::uuid FOR NO KEY UPDATE`;
    return locked.length > 0;
  }

  /**
   * Season competitions' rows in one statement, in id order, `FOR NO KEY UPDATE` (#3888): taken by a
   * unit that moved real slots of each, before it reads their slots, so two units finishing slots
   * of one competition take turns and the second reads the first's slot. Last in the lock order,
   * with `seasonPhases` after them (`architecture-rules.md` §5): the status refresh is the
   * closing step of its unit (#4068), so no other lock comes after them; `held` refuses one that does.
   */
  async seasonCompetitions(seasonCompetitionIds: readonly string[]): Promise<void> {
    if (seasonCompetitionIds.length === 0) return;
    await this.tail().$queryRaw`SELECT id FROM "sport_league_season_competitions" WHERE id = ANY(${[...new Set(seasonCompetitionIds)]}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  }

  /**
   * Season phases' rows in one statement, in id order, `FOR NO KEY UPDATE` (#3888): taken by a unit
   * that moved a competition of each, before it reads their competitions, so two competitions of
   * one phase finishing at once take turns and the second reads the first's move. Last in the lock
   * order, after the competitions (`architecture-rules.md` §5).
   */
  async seasonPhases(seasonPhaseIds: readonly string[]): Promise<void> {
    if (seasonPhaseIds.length === 0) return;
    await this.tail().$queryRaw`SELECT id FROM "sport_league_season_phases" WHERE id = ANY(${[...new Set(seasonPhaseIds)]}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  }

  /**
   * Several Seasons' rows in one statement, in id order, `FOR NO KEY UPDATE` as `sportLeagueSeason`
   * takes one (#3555): the scope lock of many Seasons at once.
   */
  async sportLeagueSeasonsAtOnce(sportLeagueSeasonIds: readonly string[]): Promise<void> {
    if (sportLeagueSeasonIds.length === 0) return;
    await this.held().$queryRaw`SELECT id FROM "sport_league_seasons" WHERE id = ANY(${[...sportLeagueSeasonIds]}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  }

  /**
   * The sport league's row, `FOR NO KEY UPDATE`: an edit of the profiles its Clutch Card offer reads
   * (#3520). It waits for a player-pick contest being created (`sportLeagueForClutchCardCreate`),
   * and leaves events, cups and other rows pointing at the league free to be written. Taken before
   * any Season, event, league, team or contest row (`architecture-rules.md` §5).
   */
  async sportLeagueForProfileEdit(sportLeagueId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${sportLeagueId}::uuid FOR NO KEY UPDATE`;
  }

  /**
   * The sport league's row, `FOR SHARE`: a player-pick contest being created reads the league's
   * Clutch Card offer under it (#3520), so a profile edit waits until the contest is in. Two creates
   * share it. Taken before the league's row the contest's plan cap locks (`architecture-rules.md` §5).
   */
  async sportLeagueForClutchCardCreate(sportLeagueId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${sportLeagueId}::uuid FOR SHARE`;
  }

  /**
   * The sport leagues' rows in id order, `FOR NO KEY UPDATE`, in one statement: turning a
   * provider's player stats off holds every league whose box scores sync reads it, as a profile
   * edit holds one (`sportLeagueForProfileEdit`, #3536). Taken after the provider's row and before
   * any Season, event, league, team or contest row (`architecture-rules.md` §5).
   */
  async sportLeaguesForProfileEdit(sportLeagueIds: readonly string[]): Promise<void> {
    if (sportLeagueIds.length === 0) return;
    await this.held().$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ANY(${[...sportLeagueIds]}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  }

  /**
   * The provider's row, `FOR NO KEY UPDATE`: turning its player stats off (#3536). It waits for a
   * sync change reading the flag (`providerOfLeagueForStatsRead`). Taken before any sport league row
   * (`architecture-rules.md` §5).
   */
  async providerForStatsEdit(providerId: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "providers" WHERE id = ${providerId}::uuid FOR NO KEY UPDATE`;
  }

  /**
   * The row of the provider league's provider, `FOR SHARE`: a sync change moving the box scores
   * sync reads its player stats under it (#3536), so turning them off waits. Taken before the sport
   * league's row (`architecture-rules.md` §5).
   */
  async providerOfLeagueForStatsRead(providerLeagueId: string): Promise<void> {
    await this.held().$queryRaw`SELECT p.id FROM "providers" p JOIN "provider_leagues" pl ON pl.provider_id = p.id WHERE pl.id = ${providerLeagueId}::uuid FOR SHARE OF p`;
  }

  /**
   * The participants' rows, `FOR NO KEY UPDATE`, in id order, in one statement (#3285): the lock
   * of an override of a participant's own fact (its name, nationality or status). A root admin's
   * entry or action on such a fact takes its one participant; each feed writer of participants (an
   * event's field, a Season's teams, a league's roster) takes every existing participant it is
   * about to write, in the unit of work that writes, so the two never interleave and two writers
   * of overlapping participants cannot each hold one the other waits for. `NO KEY` leaves rows that
   * name a participant (a field row, a roster row) free to be inserted meanwhile. Taken after the
   * sport event's row and before any league's, team's or contest's (`architecture-rules.md` §5).
   * Answers the ids it locked: a participant that is gone is not among them.
   */
  async participantsForOverrides(participantIds: readonly string[]): Promise<string[]> {
    if (participantIds.length === 0) return [];
    const rows = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_league_participants" WHERE id = ANY(${[...new Set(participantIds)]}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    return rows.map((row) => row.id);
  }

  /** The participant's row, `FOR UPDATE`; false when there is no such participant. */
  async participant(participantId: string): Promise<boolean> {
    const locked = await this.held().$queryRaw<{ id: string }[]>`SELECT id FROM "sport_league_participants" WHERE id = ${participantId}::uuid FOR UPDATE`;
    return locked.length > 0;
  }

  /** The row of the platform runtime config under `configKey`, when there is one. */
  async platformRuntimeConfig(configKey: string): Promise<void> {
    await this.held().$queryRaw`SELECT id FROM "platform_runtime_configs" WHERE "config_key" = ${configKey} FOR UPDATE`;
  }

  /**
   * The Season's roster rows of `participantIds`, in id order (#3302), as an unsent statement:
   * the caller puts it first in its batch transaction (`$transaction([...])`), so it runs in that
   * transaction. The roster sync and the player rating job each write many of one Season's rows;
   * each takes the rows' locks first, in one statement, so two writers of overlapping rows wait
   * for each other instead of each holding a row the other needs.
   */
  seasonRosterRowsOfPlayers(sportLeagueSeasonId: string, participantIds: readonly string[]): Prisma.PrismaPromise<unknown> {
    return this.client.$queryRaw`SELECT id FROM "sport_league_season_team_roster_players" WHERE sport_league_season_id = ${sportLeagueSeasonId}::uuid AND participant_id = ANY(${[...participantIds]}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  /** The roster rows `rosterRowIds`, in id order (#3302), as an unsent statement for the caller's batch transaction. */
  rosterRows(rosterRowIds: readonly string[]): Prisma.PrismaPromise<unknown> {
    return this.client.$queryRaw`SELECT id FROM "sport_league_season_team_roster_players" WHERE id = ANY(${[...rosterRowIds]}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  /**
   * A transaction advisory lock per Game, in id order, for a rewrite of the Games' player stat
   * lines. Not the Games' row locks: the score sync updates an event's Games in the feed's order,
   * and a row lock taken here in another order would deadlock with it. A hash collision only
   * makes two unrelated writes wait for each other.
   */
  async gamePlayerStatsOf(gameIds: readonly string[]): Promise<void> {
    await this.held().$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(id::text, 0)) FROM unnest(${[...gameIds].sort()}::uuid[]) AS id ORDER BY id`;
  }
}
/** `RowLocks.leagueAndTeams`'s answer: whether the league is there and, when it is, the asked-for teams that are not. */
export type LeagueAndTeamsHeld = { league: false } | { league: true; goneSquadIds: readonly string[] };


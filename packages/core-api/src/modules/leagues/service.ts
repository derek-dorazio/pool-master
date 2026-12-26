/**
 * LeagueService — league creation, retrieval, and lifecycle management.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ChampionshipProfileRepository,
  ContestRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  PointsProfileRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  League,
  LeagueMembership,
  PointsProfilePlace,
} from '@poolmaster/shared/domain';
import { isActiveLeague, customPointsProblem, LeagueIconKey, LeagueRole, PlanFeature } from '@poolmaster/shared/domain';
import { PlanFeatureNotIncludedError } from '../plans/plan-feature-error';
import { ensureDefaultSquadForLeagueMember } from '../squads/default-squad';
import { RESERVED_LEAGUE_CODES } from '../email';
import type { ApiErrorCode } from '@poolmaster/contract';
import { forgetAllReads } from '../../core/request-read-memo';
import type { LeagueMembershipCache } from '../../core/league-membership-cache';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';

/** A league's active member and active contest counts, as the league DTO carries them. */
export interface LeagueActivityCounts {
  memberCount: number;
  activeContestCount: number;
}

/** A league with the viewer's own membership in it, null when they have none. */
export interface LeagueForViewer {
  league: League;
  membership: LeagueMembership | null;
}

export interface CreateLeagueInput {
  createdBy: string;
  name: string;
  leagueCode: string;
  description?: string;
}

export interface UpdateLeagueDetailsInput {
  name: string;
  description?: string;
  iconKey: LeagueIconKey;
}

export interface UpdateLeagueCupSettingsInput {
  cupName: string;
  /** A profile the league can pick, or null with `customPoints`. */
  platformPointsProfileId: string | null;
  /** The league's own points by place, or null with a picked profile. */
  customPoints: PointsProfilePlace[] | null;
  platformChampionshipProfileId: string;
  hallOfLameVisible: boolean;
}

/**
 * A league in the caller's list, with its counts and the VIEWER's membership in it (#202).
 *
 * `membership` is null only when the viewer's membership in a listed league was not among
 * their memberships read beside it, which a concurrent removal can cause. The counts are
 * always real: one operation computes them once.
 */
export interface LeagueListRow {
  league: League;
  membership: LeagueMembership | null;
  memberCount: number;
  activeContestCount: number;
}

/** What `listLeagues` reads: the caller's own leagues. */
export interface LeagueListQuery {
  userId: string;
}

/**
 * Everything LeagueService reads and writes (#211). It replaced a six-parameter positional
 * constructor, where a dependency added mid-list silently shifted every argument after it.
 */
export interface LeagueServiceDeps {
  now: Clock;
  /** The task's league membership cache, which a league delete forgets. */
  membershipCache: LeagueMembershipCache;
  leagues: LeagueRepository;
  memberships: LeagueMembershipRepository;
  /** A new league's first team and its owner's seat, written with the league and its commissioner (#2405). */
  squads: SquadRepository;
  squadMemberships: SquadMembershipRepository;
  users: UserRepository;
  pointsProfiles: Pick<PointsProfileRepository, 'findForLeague' | 'deleteUnlessUsed' | 'findOrCreateForLeague'>;
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findByIds'>;
  contests: Pick<ContestRepository, 'countActiveByLeagues'>;
  logger?: FastifyBaseLogger;
}

/** Owns leagues: creation, reads and lifecycle. */
export class LeagueService {
  private readonly logger?: FastifyBaseLogger;

  constructor(private readonly deps: LeagueServiceDeps) {
    this.logger = deps.logger;
  }

  /** Creates a new league and adds the creator as a commissioner. */
  async createLeague(input: CreateLeagueInput): Promise<{ league: League; membership: LeagueMembership }> {
    this.logger?.debug({
      action: 'league.create.enter',
      data: {
        createdBy: input.createdBy,
        leagueCode: input.leagueCode,
        hasDescription: Boolean(input.description?.trim()),
      },
    }, 'Creating league');
    if (RESERVED_LEAGUE_CODES.has(input.leagueCode.toUpperCase())) {
      this.logger?.warn({
        action: 'league.create.reservedCode',
        data: { createdBy: input.createdBy, leagueCode: input.leagueCode },
      }, 'Rejected a league code that is an email role address');
      throw new LeagueCodeReservedError(input.leagueCode);
    }
    const existingLeague = await this.deps.leagues.findByCode(input.leagueCode);
    if (existingLeague) {
      this.logger?.warn({
        action: 'league.create.conflict',
        data: {
          createdBy: input.createdBy,
          leagueCode: input.leagueCode,
          existingLeagueId: existingLeague.id,
        },
      }, 'Rejected duplicate league code');
      throw new LeagueCodeConflictError(input.leagueCode);
    }
    // #202 — `input.createdBy` is not written to the League. It is the userId that
    // becomes the first COMMISSIONER membership below, which is the authoritative
    // record of who runs the league (§12).
    const creator = await this.deps.users.findById(input.createdBy);
    // One moment for every row the create writes (rules/architecture-rules.md §5 *One clock*).
    const now = this.deps.now();
    // The league, its commissioner and their team are one unit of work (#2405), the request's: a
    // creator whose team cannot be made leaves no league behind.
    const league = await this.deps.leagues.create({
      leagueCode: input.leagueCode,
      name: input.name,
      description: input.description?.trim() || undefined,
      iconKey: LeagueIconKey.TROPHY,
      // The championship's name until the commissioner renames it (#863).
      cupName: `${input.name} Cup`,
    }).catch((error: unknown) => {
      // A create sent at the same moment passed the check above too and took the code first (#2869).
      if (takenKeyOf(error) === UniqueKey.LEAGUE_CODE) throw new LeagueCodeConflictError(input.leagueCode);
      throw error;
    });
    const membership = await this.deps.memberships.create({
      leagueId: league.id,
      userId: input.createdBy,
      role: LeagueRole.COMMISSIONER,
      joinedAt: now,
    });
    await ensureDefaultSquadForLeagueMember({
      now,
      leagueId: league.id,
      userId: input.createdBy,
      squadRepo: this.deps.squads,
      squadMembershipRepo: this.deps.squadMemberships,
      owner: creator,
      logger: this.logger,
    });

    this.logger?.info({
      action: 'league.create.success',
      data: {
        leagueId: league.id,
        membershipId: membership.id,
        createdBy: input.createdBy,
      },
    }, 'Created league with commissioner membership');

    return { league, membership };
  }

  /**
   * The league a code in a web address names, in any letter case, for the route's access check.
   * Null when there is none.
   * Don't use for: showing the league. Use `getLeagueByCodeForViewer`.
   */
  async findByCode(leagueCode: string): Promise<League | null> {
    return this.deps.leagues.findByCode(leagueCode.toUpperCase());
  }

  /**
   * The caller's own leagues (access rule A2), with their counts and memberships (#202). A
   * root admin reads every league through `CustomerService.listLeagues` (#1896).
   */
  async listLeagues(options: LeagueListQuery): Promise<LeagueListRow[]> {
    const { userId } = options;
    this.logger?.debug({ action: 'league.list.enter', data: { userId } }, 'Listing leagues');

    const [leagues, viewerMemberships] = await Promise.all([
      this.deps.leagues.findByUser(userId),
      this.deps.memberships.findByUser(userId),
    ]);

    const membershipByLeagueId = new Map(
      viewerMemberships.map((membership) => [membership.leagueId, membership]),
    );
    const counts = await this.countLeagueActivity(leagues.map((league) => league.id));

    const rows = leagues.map((league) => ({
      league,
      membership: membershipByLeagueId.get(league.id) ?? null,
      memberCount: counts.memberCounts.get(league.id) ?? 0,
      activeContestCount: counts.activeContestCounts.get(league.id) ?? 0,
    }));

    this.logger?.info({
      action: 'league.list.success',
      data: { userId, leagueCount: rows.length },
    }, 'Listed leagues');
    return rows;
  }

  /** `countLeagueActivity` for one league, as the league DTO carries it. */
  async countActivityFor(leagueId: string): Promise<LeagueActivityCounts> {
    const counts = await this.countLeagueActivity([leagueId]);
    // A league with no active contest is absent from its map, which means zero.
    return {
      memberCount: counts.memberCounts.get(leagueId) ?? 0,
      activeContestCount: counts.activeContestCounts.get(leagueId) ?? 0,
    };
  }

  /**
   * Active member and active contest counts for a set of leagues.
   *
   * Public because the single-league reads need it too: they used to send
   * `activeContestCount: 0` unconditionally, which is a value invented by the mapper's
   * default rather than read from the data.
   *
   * Two reads, not one per league.
   */
  async countLeagueActivity(leagueIds: string[]): Promise<{
    memberCounts: Map<string, number>;
    activeContestCounts: Map<string, number>;
  }> {
    if (!leagueIds.length) {
      return { memberCounts: new Map(), activeContestCounts: new Map() };
    }

    const [memberCounts, activeContestCounts] = await Promise.all([
      this.deps.memberships.countActiveByLeagues(leagueIds),
      this.deps.contests.countActiveByLeagues(leagueIds),
    ]);
    return { memberCounts, activeContestCounts };
  }

  /**
   * Closes an active league: it becomes read-only and stays, and `activateLeague` brings it back.
   * Refused when it is already inactive.
   */
  async inactivateLeague(leagueId: string): Promise<League> {
    this.logger?.debug({
      action: 'league.inactivate.enter',
      data: { leagueId },
    }, 'Inactivating league');
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'league.inactivate.notFound',
        data: { leagueId },
      }, 'Cannot inactivate missing league');
      throw new LeagueNotFoundError(leagueId);
    }

    if (!isActiveLeague(league)) {
      this.logger?.warn({
        action: 'league.inactivate.alreadyInactive',
        data: { leagueId },
      }, 'League already inactive');
      throw new LeagueOperationError(
        'League is already inactive',
        'LEAGUE_ALREADY_INACTIVE',
      );
    }

    // Another inactivation can win between the read and the move (#3024): it answers the same.
    const updatedLeague = await this.deps.leagues.inactivate(leagueId) ?? await this.lostMove(leagueId, 'league.inactivate.alreadyInactive', new LeagueOperationError(
      'League is already inactive',
      'LEAGUE_ALREADY_INACTIVE',
    ));
    this.logger?.info({
      action: 'league.inactivate.success',
      data: { leagueId },
    }, 'Inactivated league');
    return updatedLeague;
  }

  /**
   * Brings an inactive league back into use, with everything it held. Refused when it is already
   * active.
   */
  async activateLeague(leagueId: string): Promise<League> {
    this.logger?.debug({
      action: 'league.activate.enter',
      data: { leagueId },
    }, 'Activating league');
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'league.activate.notFound',
        data: { leagueId },
      }, 'Cannot activate missing league');
      throw new LeagueNotFoundError(leagueId);
    }

    if (isActiveLeague(league)) {
      this.logger?.warn({
        action: 'league.activate.alreadyActive',
        data: { leagueId },
      }, 'League already active');
      throw new LeagueOperationError(
        'League is already active',
        'LEAGUE_ALREADY_ACTIVE',
      );
    }

    const updatedLeague = await this.deps.leagues.activate(leagueId) ?? await this.lostMove(leagueId, 'league.activate.alreadyActive', new LeagueOperationError(
      'League is already active',
      'LEAGUE_ALREADY_ACTIVE',
    ));
    this.logger?.info({
      action: 'league.activate.success',
      data: { leagueId },
    }, 'Activated league');
    return updatedLeague;
  }

  /**
   * A commissioner's one save of an active league's name, description and icon, replaced together:
   * a description left out is cleared.
   */
  async updateLeagueDetails(leagueId: string, updates: UpdateLeagueDetailsInput): Promise<League> {
    this.logger?.debug({
      action: 'league.updateDetails.enter',
      data: {
        leagueId,
        hasDescription: updates.description !== undefined,
        iconKey: updates.iconKey,
      },
    }, 'Updating league details');
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'league.updateDetails.notFound',
        data: { leagueId },
      }, 'Cannot update details for missing league');
      throw new LeagueNotFoundError(leagueId);
    }

    if (!isActiveLeague(league)) {
      this.logger?.warn({
        action: 'league.updateDetails.readOnlyInactive',
        data: { leagueId },
      }, 'Rejected detail update for inactive league');
      throw new LeagueOperationError(
        'Inactive leagues are read-only outside lifecycle actions',
        'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
      );
    }

    // The details PUT replaces name, description and icon in one write, so a save never lands
    // half-applied. An omitted or blank description clears it, as the request contract
    // documents. `undefined` here would mean "leave it", so clearing is `null`.
    const updatedLeague = await this.deps.leagues.replaceDetails(leagueId, {
      name: updates.name,
      description: updates.description?.trim() || null,
      iconKey: updates.iconKey,
    });
    this.logger?.info({
      action: 'league.updateDetails.success',
      data: { leagueId },
    }, 'Updated league details');
    return updatedLeague;
  }

  /**
   * Saves the championship settings (#841, #863, #873, #2035): its name, points profile,
   * championship profile and whether the record book shows its Hall of Lame, replaced together.
   * The points are a profile the league can pick or its own custom points, which become the
   * league's own profile; an own profile it no longer names, and nothing froze, is removed. Open
   * cups and the open year score on read, so they follow at once; a crowned cup and a closed year
   * keep the profiles they froze. `features` are the league's plan features: switching the Hall
   * of Lame belongs to the record book, so without RECORD_BOOK it must stay as it is.
   */
  async updateCupSettings(
    leagueId: string,
    updates: UpdateLeagueCupSettingsInput,
    features: ReadonlySet<PlanFeature>,
  ): Promise<League> {
    this.logger?.debug({
      action: 'league.updateCupSettings.enter',
      data: {
        leagueId,
        platformPointsProfileId: updates.platformPointsProfileId,
        customPlaces: updates.customPoints?.length ?? null,
        platformChampionshipProfileId: updates.platformChampionshipProfileId,
      },
    }, 'Updating league cup settings');
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      this.logger?.warn({ action: 'league.updateCupSettings.notFound', data: { leagueId } }, 'Cannot update cup settings for missing league');
      throw new LeagueNotFoundError(leagueId);
    }
    if (!isActiveLeague(league)) {
      this.logger?.warn({ action: 'league.updateCupSettings.readOnlyInactive', data: { leagueId } }, 'Rejected cup settings update for inactive league');
      throw new LeagueOperationError(
        'Inactive leagues are read-only outside lifecycle actions',
        'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
      );
    }
    if (updates.hallOfLameVisible !== league.hallOfLameVisible && !features.has(PlanFeature.RECORD_BOOK)) {
      this.logger?.warn({ action: 'league.updateCupSettings.hallOfLameNotInPlan', data: { leagueId } }, 'Rejected a Hall of Lame switch the league\'s plan lacks');
      throw new PlanFeatureNotIncludedError(PlanFeature.RECORD_BOOK);
    }
    const [championshipProfiles, picked] = await Promise.all([
      this.deps.championshipProfiles.findByIds([updates.platformChampionshipProfileId]),
      this.pickedPointsProfile(leagueId, updates),
    ]);
    if (championshipProfiles.length === 0) {
      this.logger?.warn({
        action: 'league.updateCupSettings.championshipProfileNotFound',
        data: { leagueId, platformChampionshipProfileId: updates.platformChampionshipProfileId },
      }, 'Rejected cup settings naming no championship profile');
      throw new LeagueOperationError('That championship profile does not exist.', 'CHAMPIONSHIP_PROFILE_NOT_FOUND', 422);
    }

    // Custom points become the league's own profile in the unit of work that points the league at
    // it (#2035), so a failed league write leaves no profile behind.
    const updatedLeague = await this.deps.leagues.replaceCupSettings(leagueId, {
      cupName: updates.cupName.trim(),
      platformPointsProfileId: 'customPoints' in picked
        ? (await this.deps.pointsProfiles.findOrCreateForLeague(leagueId, picked.customPoints)).id
        : picked.platformPointsProfileId,
      platformChampionshipProfileId: updates.platformChampionshipProfileId,
      hallOfLameVisible: updates.hallOfLameVisible,
    });
    const pointsProfileId = updatedLeague.platformPointsProfileId;
    // The league's own profile it just stopped naming: gone unless a crowned cup or closed year froze
    // it. After the league write, which no longer names it; a delete a foreign key refuses undoes only itself.
    if (league.platformPointsProfileId !== pointsProfileId) {
      const stillNamedBy = await this.deps.pointsProfiles.deleteUnlessUsed(league.platformPointsProfileId);
      this.logger?.debug({
        action: 'league.updateCupSettings.previousProfile',
        data: { leagueId, previousProfileId: league.platformPointsProfileId, stillNamedBy },
      }, 'Settled the points profile the league stopped naming');
    }
    this.logger?.info({
      action: 'league.updateCupSettings.success',
      data: {
        leagueId,
        platformPointsProfileId: pointsProfileId,
        platformChampionshipProfileId: updates.platformChampionshipProfileId,
        hallOfLameVisible: updates.hallOfLameVisible,
      },
    }, 'Updated league cup settings');
    return updatedLeague;
  }

  /** The points profile the settings name, checked: a profile the league can pick, or custom points that are a points table. */
  private async pickedPointsProfile(
    leagueId: string,
    updates: UpdateLeagueCupSettingsInput,
  ): Promise<{ platformPointsProfileId: string } | { customPoints: PointsProfilePlace[] }> {
    const { platformPointsProfileId, customPoints } = updates;
    if (customPoints !== null && platformPointsProfileId === null) {
      const problem = customPointsProblem(customPoints);
      if (problem !== null) {
        this.logger?.warn({ action: 'league.updateCupSettings.customPointsInvalid', data: { leagueId, customPlaces: customPoints.length } }, 'Rejected custom points that are not a points table');
        throw new LeagueOperationError(problem, 'CUP_CUSTOM_POINTS_INVALID');
      }
      return { customPoints };
    }
    if (platformPointsProfileId !== null && customPoints === null) {
      const pickable = await this.deps.pointsProfiles.findForLeague(leagueId);
      if (!pickable.some((profile) => profile.id === platformPointsProfileId)) {
        this.logger?.warn({ action: 'league.updateCupSettings.pointsProfileNotAllowed', data: { leagueId, platformPointsProfileId } }, 'Rejected a points profile the league cannot pick');
        throw new LeagueOperationError('That points profile is not one this league can pick.', 'POINTS_PROFILE_NOT_ALLOWED', 422);
      }
      return { platformPointsProfileId };
    }
    this.logger?.warn({ action: 'league.updateCupSettings.customPointsInvalid', data: { leagueId } }, 'Rejected cup settings naming both or neither of a profile and custom points');
    throw new LeagueOperationError('Pick a points profile or give custom points, not both.', 'CUP_CUSTOM_POINTS_INVALID');
  }

  /**
   * Permanently deletes a league and everything in it, keeping its members' accounts. Refused
   * unless it is already inactive and the caller typed its exact code.
   */
  async deleteInactiveLeague(
    leagueId: string,
    confirmationLeagueCode: string,
  ): Promise<void> {
    this.logger?.debug({
      action: 'league.delete.enter',
      data: { leagueId, confirmationLeagueCode },
    }, 'Deleting inactive league');
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'league.delete.notFound',
        data: { leagueId },
      }, 'Cannot delete missing league');
      throw new LeagueNotFoundError(leagueId);
    }

    if (isActiveLeague(league)) {
      this.logger?.warn({
        action: 'league.delete.requiresInactive',
        data: { leagueId },
      }, 'Rejected delete for active league');
      throw new LeagueOperationError(
        'League must be inactive before it can be permanently deleted',
        'LEAGUE_DELETE_REQUIRES_INACTIVE',
      );
    }

    if (league.leagueCode !== confirmationLeagueCode) {
      this.logger?.warn({
        action: 'league.delete.confirmationMismatch',
        data: { leagueId, confirmationLeagueCode },
      }, 'Rejected league delete due to confirmation mismatch');
      throw new LeagueOperationError(
        'League code confirmation must match exactly before permanent delete',
        'LEAGUE_DELETE_CONFIRMATION_MISMATCH',
      );
    }

    this.logger?.info({
      action: 'league.delete.transaction.start',
      data: { leagueId },
    }, 'Deleting league-owned records');
    // Nothing read while the delete runs is kept, and this task forgets the league's members (#1438).
    // The delete reads the status again behind the league's row lock (#3024): an activation that
    // committed since the read above leaves the league standing.
    const deleted = await this.deps.membershipCache.writing(() => this.deps.leagues.deleteLeagueCascade(leagueId));
    if (!deleted) {
      // Activated meanwhile, or deleted by another request that held the row first: 404 for that.
      await this.lostMove(leagueId, 'league.delete.requiresInactive', new LeagueOperationError(
        'League must be inactive before it can be permanently deleted',
        'LEAGUE_DELETE_REQUIRES_INACTIVE',
      ));
    }
    this.deps.membershipCache.forgetLeague(leagueId);
    // The league and everything in it are gone: a later read in this request must not find them.
    forgetAllReads();
    this.logger?.info({
      action: 'league.delete.success',
      data: { leagueId },
    }, 'Deleted inactive league');
  }

  /**
   * The league and the viewer's own membership in it, of any status, for the league-context read.
   * One row for the viewer rather than the whole member list (#1219). Null for an unknown league.
   * Don't use for: a league named by its code. Use `getLeagueByCodeForViewer`.
   */
  async getLeagueForViewer(leagueId: string, userId: string): Promise<LeagueForViewer | null> {
    return this.withViewerMembership(await this.deps.leagues.findById(leagueId), userId);
  }

  /**
   * The league a web address names, with the viewer's own membership in it, for opening
   * `/league/<code>`. Null for an unknown code.
   * Don't use for: a league known by id. Use `getLeagueForViewer`.
   */
  async getLeagueByCodeForViewer(leagueCode: string, userId: string): Promise<LeagueForViewer | null> {
    return this.withViewerMembership(await this.findByCode(leagueCode), userId);
  }

  /**
   * A status move, or a delete, that found the league no longer in the status it starts from
   * (#3024): another move won since the first read, so the answer is that move's own refusal, or
   * 404 when the league has been deleted meanwhile.
   */
  private async lostMove(leagueId: string, action: string, refusal: LeagueOperationError): Promise<never> {
    if (!await this.deps.leagues.findById(leagueId)) throw new LeagueNotFoundError(leagueId);
    this.logger?.warn({ action, data: { leagueId } }, refusal.message);
    throw refusal;
  }

  private async withViewerMembership(league: League | null, userId: string): Promise<LeagueForViewer | null> {
    if (!league) {
      return null;
    }
    const membership = await this.deps.memberships.findByLeagueAndUser(league.id, userId);
    return { league, membership };
  }
}

export class LeagueNotFoundError extends Error {
  readonly code: ApiErrorCode = 'LEAGUE_NOT_FOUND';
  readonly statusCode = 404;

  constructor(leagueId: string) {
    super(`League not found: ${leagueId}`);
    this.name = 'LeagueNotFoundError';
  }
}

export class LeagueCodeConflictError extends Error {
  code: ApiErrorCode = 'LEAGUE_CODE_CONFLICT';
  statusCode = 409;

  constructor(leagueCode: string) {
    super(`League code is already in use: ${leagueCode}`);
    this.name = 'LeagueCodeConflictError';
  }
}

/** The league's email comes from `<code>@…`, so a code can't be a role address such as ADMIN (#844). */
export class LeagueCodeReservedError extends Error {
  code: ApiErrorCode = 'LEAGUE_CODE_RESERVED';
  statusCode = 400;

  constructor(leagueCode: string) {
    super(`League code ${leagueCode} is reserved. Choose another code.`);
    this.name = 'LeagueCodeReservedError';
  }
}

export class LeagueOperationError extends Error {
  statusCode = 400;
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode, statusCode = 400) {
    super(reason);
    this.name = 'LeagueOperationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

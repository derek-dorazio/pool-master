import type { SquadMembershipRepository, SquadRepository } from '@poolmaster/shared/db';
import type { Squad, SquadMembership, User } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import { SquadMembershipStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { createUnderDefaultSquadName, namingSquad } from './squad-name';
import { seatOwner } from './owner-membership';
import type { ApiErrorCode } from '@poolmaster/contract';

interface EnsureDefaultSquadForLeagueMemberInput {
  /** The moment of the write, from the caller's clock. */
  now: Date;
  leagueId: string;
  userId: string;
  squadRepo: SquadRepository;
  squadMembershipRepo: SquadMembershipRepository;
  /**
   * The member, read by the caller before its transaction (#2405): a read inside one is never
   * remembered for the request, so the caller's own read of them is shared instead. Null when
   * the account is gone.
   */
  owner: Pick<User, 'firstName' | 'lastName'> | null;
  /**
   * The name and icon the member chose on joining (#3131), trimmed and non-blank, given to a team
   * made here; a chosen name another team holds is refused with SQUAD_NAME_TAKEN. A team reused
   * or reactivated keeps its own, and the caller edits it.
   */
  chosen?: { name?: string; iconKey?: TeamIconKey };
  logger?: FastifyBaseLogger;
}

export async function ensureDefaultSquadForLeagueMember(
  input: EnsureDefaultSquadForLeagueMemberInput,
): Promise<Squad> {
  input.logger?.debug({
    action: 'squad.ensureDefault.enter',
    data: { leagueId: input.leagueId, userId: input.userId },
  }, 'Ensuring default squad for league member');
  const existingMembership = await input.squadMembershipRepo.findByLeagueAndUser(
    input.leagueId,
    input.userId,
  );

  if (existingMembership?.status === SquadMembershipStatus.ACTIVE) {
    const existingSquad = await input.squadRepo.findById(existingMembership.squadId);
    if (!existingSquad) {
      input.logger?.error({
        action: 'squad.ensureDefault.orphanedMembership',
        data: { leagueId: input.leagueId, userId: input.userId, squadId: existingMembership.squadId },
      }, 'Active squad membership points to missing squad');
      // The membership's squad id is a foreign key: a missing squad is a broken row (a 500).
      throw new Error(`Squad membership ${existingMembership.id} names squad ${existingMembership.squadId}, which does not exist.`);
    }
    input.logger?.info({
      action: 'squad.ensureDefault.reusedActive',
      data: { leagueId: input.leagueId, userId: input.userId, squadId: existingSquad.id },
    }, 'Reused existing active squad membership');
    return existingSquad;
  }

  const user = input.owner;

  if (!user?.firstName || !user.lastName) {
    input.logger?.warn({
      action: 'squad.ensureDefault.userNameMissing',
      data: { leagueId: input.leagueId, userId: input.userId },
    }, 'Cannot provision default squad without owner name');
    throw new DefaultSquadProvisioningError(
      'Unable to resolve the member name',
      'SQUAD_OWNER_RESOLUTION_FAILED',
    );
  }

  const existingSquad = existingMembership
    ? await input.squadRepo.findById(existingMembership.squadId)
    : null;

  if (existingMembership && existingSquad) {
    // Their seat on their old team again, and the team brought back with them when it is inactive
    // behind its row lock (#3024).
    await reseated(seatOn(input, existingSquad.id, existingMembership), existingMembership.id);

    const reloadedSquad = await input.squadRepo.findById(existingSquad.id);
    if (!reloadedSquad) {
      input.logger?.error({
        action: 'squad.ensureDefault.reloadFailed',
        data: { leagueId: input.leagueId, userId: input.userId, squadId: existingSquad.id },
      }, 'Failed to reload reactivated squad');
      // Read back right after its own update, and a squad is deleted only once inactive with no owner: a 500.
      throw new Error(`Squad ${existingSquad.id} vanished while it was being reactivated.`);
    }
    input.logger?.info({
      action: 'squad.ensureDefault.reactivated',
      data: { leagueId: input.leagueId, userId: input.userId, squadId: reloadedSquad.id },
    }, 'Reactivated historical squad membership');
    return reloadedSquad;
  }

  const chosenName = input.chosen?.name;
  const createNamed = (name: string) => input.squadRepo.create({
    leagueId: input.leagueId,
    createdBy: input.userId,
    name,
    iconKey: input.chosen?.iconKey ?? TeamIconKey.CAPTAIN_SMILE_FIELD,
  });
  const createdSquad = chosenName !== undefined
    // The member's own choice: a name another team holds is theirs to resolve, so the league's
    // team name key refuses it and namingSquad answers SQUAD_NAME_TAKEN (#3131, #3151).
    ? await namingSquad(chosenName, () => createNamed(chosenName))
    // #202: named after the owner, made unique in the league. This runs on league creation and on
    // member join, so a taken name moves to the next one instead of blocking the join (#3158).
    : await createUnderDefaultSquadName(user, createNamed);

  if (existingMembership) {
    await reseated(seatOn(input, createdSquad.id, existingMembership), existingMembership.id);
    input.logger?.info({
      action: 'squad.ensureDefault.reassignedHistoricalMembership',
      data: { leagueId: input.leagueId, userId: input.userId, squadId: createdSquad.id },
    }, 'Created default squad and reassigned historical membership');
    return createdSquad;
  }

  await seatOn(input, createdSquad.id, null);

  input.logger?.info({
    action: 'squad.ensureDefault.created',
    data: { leagueId: input.leagueId, userId: input.userId, squadId: createdSquad.id },
  }, 'Created default squad and active ownership membership');
  return createdSquad;
}

export class DefaultSquadProvisioningError extends Error {
  code: ApiErrorCode;

  constructor(message: string, code: ApiErrorCode) {
    super(message);
    this.name = 'DefaultSquadProvisioningError';
    this.code = code;
  }
}

/** Seats the member on `squadId` through the one seat writer, bringing an inactive team back with them. */
function seatOn(input: EnsureDefaultSquadForLeagueMemberInput, squadId: string, existingSeat: SquadMembership | null): Promise<SquadMembership | null> {
  return seatOwner({
    leagueId: input.leagueId,
    squadId,
    userId: input.userId,
    now: input.now,
    existingSeat,
    ifTeamInactive: 'ACTIVATE',
    squadRepo: input.squadRepo,
    squadMembershipRepo: input.squadMembershipRepo,
  });
}

/**
 * The member's INACTIVE squad membership, seated again. A join holds the league's row lock and read
 * it INACTIVE behind that lock, so nothing else can have moved it: losing is a broken invariant (a 500).
 */
async function reseated(write: Promise<SquadMembership | null>, membershipId: string): Promise<SquadMembership> {
  const seated = await write;
  if (!seated) throw new Error(`Squad membership ${membershipId} was read INACTIVE behind the league lock but is no longer INACTIVE.`);
  return seated;
}

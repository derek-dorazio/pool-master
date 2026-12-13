import type { SquadMembershipRepository, SquadRepository } from '@poolmaster/shared/db';
import type { Squad, SquadMembership, User } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import { SquadMembershipStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { assertSquadNameAvailable, namingSquad, resolveAvailableDefaultSquadName } from './squad-name';
import type { ApiErrorCode } from '@poolmaster/shared/dto';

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
    if (!existingSquad.isActive) {
      await input.squadRepo.activate(existingSquad.id);
    }

    await reseated(input.squadMembershipRepo.reactivate(existingMembership.id, input.now), existingMembership.id);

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
  if (chosenName !== undefined) {
    // The member's own choice: a collision is theirs to resolve, so it refuses (#3131).
    await assertSquadNameAvailable(input.squadRepo, input.leagueId, chosenName);
  }
  const createdSquad = await namingSquad(chosenName, async () => input.squadRepo.create({
    leagueId: input.leagueId,
    createdBy: input.userId,
    // #202 — the default is disambiguated against the league. This runs on league creation and
    // on member join, so a collision with a name nobody chose would block joining outright.
    name: chosenName ?? await resolveAvailableDefaultSquadName(
      input.squadRepo,
      input.leagueId,
      user.firstName,
      user.lastName,
    ),
    iconKey: input.chosen?.iconKey ?? TeamIconKey.CAPTAIN_SMILE_FIELD,
    isActive: true,
  }));

  if (existingMembership) {
    await reseated(input.squadMembershipRepo.reseat(existingMembership.id, createdSquad.id, input.now), existingMembership.id);
    input.logger?.info({
      action: 'squad.ensureDefault.reassignedHistoricalMembership',
      data: { leagueId: input.leagueId, userId: input.userId, squadId: createdSquad.id },
    }, 'Created default squad and reassigned historical membership');
    return createdSquad;
  }

  await input.squadMembershipRepo.create({
    squadId: createdSquad.id,
    leagueId: input.leagueId,
    userId: input.userId,
    status: SquadMembershipStatus.ACTIVE,
    joinedAt: input.now,
  });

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

/**
 * The member's INACTIVE squad membership, seated again. A join holds the league's row lock and read
 * it INACTIVE behind that lock, so nothing else can have moved it: losing is a broken invariant (a 500).
 */
async function reseated(write: Promise<SquadMembership | null>, membershipId: string): Promise<SquadMembership> {
  const seated = await write;
  if (!seated) throw new Error(`Squad membership ${membershipId} was read INACTIVE behind the league lock but is no longer INACTIVE.`);
  return seated;
}

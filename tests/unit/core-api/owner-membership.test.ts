import { SquadStatus } from '@poolmaster/shared/domain';
import { seatOwner } from '../../../packages/core-api/src/modules/squads/owner-membership';
import { fakeSquadMembershipRepo, fakeSquadRepo } from '../../support/repo-fakes';

const SEAT = { id: 'seat-1', squadId: 'squad-1', leagueId: 'league-1', userId: 'user-1', status: 'ACTIVE', joinedAt: new Date('2026-12-01'), createdAt: new Date('2026-12-01'), updatedAt: new Date('2026-12-01') };

function seating(squadStatus: SquadStatus, ifTeamInactive: 'ACTIVATE' | 'REFUSE') {
  const squadRepo = fakeSquadRepo();
  const squadMembershipRepo = fakeSquadMembershipRepo({ create: jest.fn().mockResolvedValue({ seat: SEAT, squadStatus }) });
  const seat = seatOwner({
    leagueId: 'league-1', squadId: 'squad-1', userId: 'user-1', now: new Date('2026-12-01'),
    existingSeat: null, ifTeamInactive, squadRepo, squadMembershipRepo,
  });
  return { seat, squadRepo };
}

describe('seating an owner (#3024)', () => {
  it('refuses a seat on a team its lock read inactive with 400 SQUAD_INACTIVE, bringing nothing back, when told to refuse', async () => {
    const { seat, squadRepo } = seating(SquadStatus.INACTIVE, 'REFUSE');

    await expect(seat).rejects.toMatchObject({ code: 'SQUAD_INACTIVE', statusCode: 400 });
    expect(squadRepo.activate).not.toHaveBeenCalled();
  });

  it('brings a team its lock read inactive back with the owner seated on it, when told to activate', async () => {
    const { seat, squadRepo } = seating(SquadStatus.INACTIVE, 'ACTIVATE');

    await expect(seat).resolves.toEqual(SEAT);
    expect(squadRepo.activate).toHaveBeenCalledWith('squad-1');
  });

  it('brings no team back when its seat move lost to another request, answering no seat', async () => {
    const squadRepo = fakeSquadRepo();
    const squadMembershipRepo = fakeSquadMembershipRepo({ reactivate: jest.fn().mockResolvedValue({ seat: null, squadStatus: SquadStatus.INACTIVE }) });

    await expect(seatOwner({
      leagueId: 'league-1', squadId: 'squad-1', userId: 'user-1', now: new Date('2026-12-01'),
      existingSeat: { ...SEAT, status: 'INACTIVE' }, ifTeamInactive: 'ACTIVATE', squadRepo, squadMembershipRepo,
    })).resolves.toBeNull();
    expect(squadRepo.activate).not.toHaveBeenCalled();
  });

  it('writes nothing more for a team its lock read active', async () => {
    const { seat, squadRepo } = seating(SquadStatus.ACTIVE, 'REFUSE');

    await expect(seat).resolves.toEqual(SEAT);
    expect(squadRepo.activate).not.toHaveBeenCalled();
  });
});

/**
 * Cup crowning (#2036): the CROWN_DUE_CUPS job crowns each open cup a final contest or a finished
 * slot touches once it is due, collecting CUP_CROWNED's follow-ups into the crowning write, and the
 * FLAG_CROWNED_CUP_CORRECTION job raises a finding for a Re-settle a crowned cup counts.
 */
import { BackgroundJobType, CupStatus, ProviderSyncFindingKind, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import { CupCrowningService, type CupCrowningServiceDeps } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import type { CupCrowning } from '../../../packages/core-api/src/modules/cups/service';
import type { DomainEvent } from '../../../packages/core-api/src/modules/domain-events/domain-event';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function cup(id: string, status: CupStatus = CupStatus.OPEN): Cup {
  return {
    id, leagueId: `league-${id}`, seasonYear: 2026, sportLeagueId: 'pga', cupDefinitionId: 'pga-season', status,
    crownedAt: status === CupStatus.CROWNED ? NOW : null, crownedPointsProfileId: null, createdAt: NOW,
  };
}

const CROWNING: CupCrowning = {
  pointsProfileId: 'standard',
  standings: [{ cupId: 'any', squadId: 'eagles', position: 1, displayPosition: '1', points: 1000, wins: 1, podiums: 1, contestsCounted: 1, trophy: null }],
};

const FOLLOW_UP = { type: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR } as unknown as BackgroundJobRequest;

/** A crowning service whose cups are `counting` (by contest) and `covering` (by slot), due when listed in `due`. */
function build({ counting = [], covering = [], due = [], lostRace = [] }: { counting?: Cup[]; covering?: Cup[]; due?: string[]; lostRace?: string[] }) {
  const crowned: Array<{ cupId: string; crownedAt: Date; pointsProfileId: string; jobs: readonly BackgroundJobRequest[] }> = [];
  const collected: DomainEvent[] = [];
  const queued: string[] = [];
  const raised: unknown[] = [];
  const deps: CupCrowningServiceDeps = {
    cups: {
      crown: async (cupId, crowning, jobs) => {
        if (lostRace.includes(cupId)) return null;
        crowned.push({ cupId, crownedAt: crowning.crownedAt, pointsProfileId: crowning.pointsProfileId, jobs });
        return cup(cupId, CupStatus.CROWNED);
      },
    },
    standings: {
      crowningOf: async (of) => (due.includes(of.id) ? CROWNING : null),
      cupsCountingContest: async () => counting,
      openCupsCoveringSlot: async () => covering,
    },
    domainEvents: {
      collect: async (event) => {
        collected.push(event);
        return { jobs: [FOLLOW_UP], queued: () => { queued.push('cupId' in event ? event.cupId : ''); } };
      },
    },
    findings: { raise: async (findings) => { raised.push(...findings); return { raisedCount: findings.length } as never; } },
    now: () => NOW,
  };
  return { service: new CupCrowningService(deps), crowned, collected, queued, raised };
}

describe('crowning the cups a final contest counts (#2036)', () => {
  it('crowns each open cup counting the contest that is due, with its CUP_CROWNED follow-ups in the same write, and leaves one not yet due or already crowned', async () => {
    const { service, crowned, collected, queued } = build({
      counting: [cup('due'), cup('waiting'), cup('crowned', CupStatus.CROWNED)],
      due: ['due', 'crowned'],
    });

    const result = await service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' });

    expect(result).toEqual({ changedCount: 1 });
    expect(crowned).toEqual([{ cupId: 'due', crownedAt: NOW, pointsProfileId: 'standard', jobs: [FOLLOW_UP] }]);
    expect(collected).toEqual([{ type: 'CUP_CROWNED', cupId: 'due', leagueId: 'league-due', championshipYear: 2026 }]);
    expect(queued).toEqual(['due']);
  });

  it('counts nothing and wakes no follow-up when another run crowned the cup first', async () => {
    const { service, crowned, queued } = build({ counting: [cup('raced')], due: ['raced'], lostRace: ['raced'] });

    await expect(service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' })).resolves.toEqual({ changedCount: 0 });
    expect(crowned).toEqual([]);
    expect(queued).toEqual([]);
  });
});

describe('crowning the cups a finished slot covers (#2036)', () => {
  it('crowns each due open cup of every league covering the slot', async () => {
    const { service, crowned } = build({ covering: [cup('ours'), cup('theirs'), cup('early')], due: ['ours', 'theirs'] });

    const result = await service.crownDueCups({ of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: 'pga', seasonSlotId: 'slot-tour-championship' });

    expect(result).toEqual({ changedCount: 2 });
    expect(crowned.map((row) => row.cupId)).toEqual(['ours', 'theirs']);
  });
});

describe('a Re-settle of a contest a crowned cup counts (#2036)', () => {
  it('raises one CUP_CHANGED_AFTER_CROWNING finding on the re-settled slot for the crowned cups, and crowns nothing', async () => {
    const { service, crowned, raised } = build({ counting: [cup('open'), cup('first', CupStatus.CROWNED), cup('second', CupStatus.CROWNED)] });

    const result = await service.flagCrownedCupCorrection({ contestId: 'masters', seasonSlotId: 'slot-masters' });

    expect(result).toEqual({ changedCount: 2 });
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, sportLeagueId: 'pga', seasonSlotId: 'slot-masters' })]);
    expect(crowned).toEqual([]);
  });

  it('raises nothing when no crowned cup counts the contest', async () => {
    const { service, raised } = build({ counting: [cup('open')] });

    await expect(service.flagCrownedCupCorrection({ contestId: 'masters', seasonSlotId: 'slot-masters' })).resolves.toEqual({ changedCount: 0 });
    expect(raised).toEqual([]);
  });
});

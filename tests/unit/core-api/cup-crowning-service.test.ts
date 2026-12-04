/**
 * Cup crowning (#2036): the CROWN_DUE_CUPS job crowns each open cup a final contest or a finished
 * slot touches once it is due, collecting CUP_CROWNED's follow-ups into the crowning write, and the
 * FLAG_CROWNED_CUP_CORRECTION job raises a finding for a Re-settle a crowned cup counts. A cup whose
 * slots have finished but whose contest has not raises CUP_WAITING_ON_CONTEST after a grace period.
 */
import { BackgroundJobType, CupStatus, ProviderSyncFindingKind, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import { CupCrowningService, type CupCrowningServiceDeps } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { CUP_CROWNING_GRACE_MS, CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import type { CupCrowning, CupCrowningHold } from '../../../packages/core-api/src/modules/cups/service';
import type { DomainEvent } from '../../../packages/core-api/src/modules/domain-events/domain-event';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function cup(id: string, status: CupStatus = CupStatus.OPEN): Cup {
  return {
    id, leagueId: `league-${id}`, championshipYear: 2026, sportLeagueId: 'pga', cupDefinitionId: 'pga-season', status,
    crownedAt: status === CupStatus.CROWNED ? NOW : null, crownedPointsProfileId: null, createdAt: NOW,
  };
}

const CROWNING: CupCrowning = {
  pointsProfileId: 'standard',
  standings: [{ cupId: 'any', squadId: 'eagles', position: 1, displayPosition: '1', points: 1000, wins: 1, podiums: 1, contestsCounted: 1, trophy: null }],
};

const FOLLOW_UP = { type: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR } as unknown as BackgroundJobRequest;

/**
 * A crowning service whose cups are `counting` (by contest) and `covering` (by slot), due when
 * listed in `due`, and held by a contest when named in `held`. `missing` cups count the contest
 * only once `ensureCups` has made them.
 */
function build({ counting = [], covering = [], due = [], lostRace = [], held = {}, missing = [], now = NOW }: {
  counting?: Cup[]; covering?: Cup[]; due?: string[]; lostRace?: string[]; held?: Record<string, CupCrowningHold>; missing?: Cup[]; now?: Date;
}) {
  const ensured: string[] = [];
  const resolved: string[] = [];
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
      ensureCups: async (contestId) => { ensured.push(contestId); },
      crowningOf: async (of) => (due.includes(of.id) ? CROWNING : null),
      crowningHoldOf: async (of) => held[of.id] ?? null,
      cupsCountingContest: async () => [...counting, ...(ensured.length > 0 ? missing : [])],
      openCupsCoveringSlot: async () => covering,
    },
    domainEvents: {
      collect: async (event) => {
        collected.push(event);
        return { jobs: [FOLLOW_UP], queued: () => { queued.push('cupId' in event ? event.cupId : ''); } };
      },
    },
    findings: {
      raise: async (findings) => { raised.push(...findings); },
      resolveOfCup: async ({ cupId }) => { resolved.push(cupId); return 1; },
    },
    now: () => now,
  };
  return { service: new CupCrowningService(deps), crowned, collected, queued, raised, ensured, resolved };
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

  it('makes the cups the contest counts in before reading them, so a cup its create missed still crowns', async () => {
    const { service, crowned, ensured } = build({ missing: [cup('missed')], due: ['missed'] });

    await expect(service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' })).resolves.toEqual({ changedCount: 1 });
    expect(ensured).toEqual(['masters']);
    expect(crowned.map((row) => row.cupId)).toEqual(['missed']);
  });

  it('resolves the cup\'s waiting-on-a-contest finding when it crowns', async () => {
    const { service, resolved } = build({ counting: [cup('due')], due: ['due'] });

    await service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' });

    expect(resolved).toEqual(['due']);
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

describe('a cup whose slots have all finished but whose contest has not (#2036)', () => {
  const LAST_SLOT_ENDS = new Date('2026-11-30T00:00:00.000Z');
  const hold: CupCrowningHold = { contestIds: ['stuck'], lastSlotEndsAt: LAST_SLOT_ENDS };
  const SLOT_RUN = { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: 'pga', seasonSlotId: 'slot-tour-championship' } as const;

  it('waits until the grace period after the last slot ends, raising nothing yet', async () => {
    const now = new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS - 1);
    const { service, raised } = build({ covering: [cup('held')], held: { held: hold }, now });

    const answer = await service.crownDueCups(SLOT_RUN);

    expect(answer).toBeInstanceOf(RunAgainLater);
    expect((answer as RunAgainLater).at).toEqual(new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS));
    expect(raised).toEqual([]);
  });

  it('raises one CUP_WAITING_ON_CONTEST finding naming the cup once the grace period has passed, and stops', async () => {
    const now = new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS);
    const { service, raised } = build({ covering: [cup('held')], held: { held: hold }, now });

    await expect(service.crownDueCups(SLOT_RUN)).resolves.toEqual({ changedCount: 0 });
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, sportLeagueId: 'pga', cupId: 'held' })]);
  });

  it('raises at once when the last slot\'s end is unknown', async () => {
    const { service, raised } = build({ covering: [cup('held')], held: { held: { contestIds: ['stuck'], lastSlotEndsAt: null } } });

    await expect(service.crownDueCups(SLOT_RUN)).resolves.toEqual({ changedCount: 0 });
    expect(raised).toHaveLength(1);
  });

  it('raises nothing and does not wait for a cup still waiting on a slot', async () => {
    const { service, raised } = build({ covering: [cup('early')] });

    await expect(service.crownDueCups(SLOT_RUN)).resolves.toEqual({ changedCount: 0 });
    expect(raised).toEqual([]);
  });
});

describe('a Re-settle of a contest a crowned cup counts (#2036)', () => {
  it('raises a CUP_CHANGED_AFTER_CROWNING finding on the re-settled slot for each crowned cup, naming the cup, and crowns nothing', async () => {
    const { service, crowned, raised } = build({ counting: [cup('open'), cup('first', CupStatus.CROWNED), cup('second', CupStatus.CROWNED)] });

    const result = await service.flagCrownedCupCorrection({ contestId: 'masters', seasonSlotId: 'slot-masters' });

    expect(result).toEqual({ changedCount: 2 });
    expect(raised).toEqual([
      expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, sportLeagueId: 'pga', seasonSlotId: 'slot-masters', cupId: 'first' }),
      expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, sportLeagueId: 'pga', seasonSlotId: 'slot-masters', cupId: 'second' }),
    ]);
    expect(crowned).toEqual([]);
  });

  it('raises nothing when no crowned cup counts the contest', async () => {
    const { service, raised } = build({ counting: [cup('open')] });

    await expect(service.flagCrownedCupCorrection({ contestId: 'masters', seasonSlotId: 'slot-masters' })).resolves.toEqual({ changedCount: 0 });
    expect(raised).toEqual([]);
  });
});

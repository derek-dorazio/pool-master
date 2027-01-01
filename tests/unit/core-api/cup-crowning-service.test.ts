/**
 * Cup crowning (#2036): the CROWN_DUE_CUPS job crowns each open cup a final contest or a finished
 * slot touches once it is due, and the
 * FLAG_CROWNED_CUP_CORRECTION job raises a finding for a Re-settle a crowned cup counts. A cup whose
 * slots have finished but whose contest has not raises CUP_WAITING_ON_CONTEST after a grace period.
 */
import { JobStartedAs, BackgroundJobType, CUP_CROWNING_GRACE_MS, CupStatus, JobTrigger, ProviderSyncFindingKind, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import { CupCrowningService, type CupCrowningServiceDeps } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { DISCARD_BACKGROUND_JOB, RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import type { CupCrowning, CupCrowningHold } from '../../../packages/core-api/src/modules/cups/open-cup-reader';
import { endOfAnswer } from '../../support/job-answers';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function cup(id: string, status: CupStatus = CupStatus.OPEN): Cup {
  return {
    id, leagueId: `league-${id}`, sportLeagueId: 'pga', sportLeagueSeasonId: 'pga-2026', cupDefinitionId: 'pga-season', status,
    crownedAt: status === CupStatus.CROWNED ? NOW : null, createdAt: NOW,
  };
}

const CROWNING: CupCrowning = {
  pointsProfileId: 'standard',
  championshipYear: 2026,
  sportLeagueName: 'PGA Tour',
  contests: [],
  standings: [{ cupId: 'any', squadId: 'eagles', position: 1, displayPosition: '1', points: 1000, wins: 1, podiums: 1, contestsCounted: 1, trophy: null }],
};


/**
 * A crowning service whose cups are `counting` (by contest), `covering` (by slot) and `ofSeason`
 * (the open all-slots cups of a Season whose schedule was stated complete), due when
 * listed in `due`, and held by a contest when named in `held`. `missing` cups count the contest
 * only once `ensureCups` has made them. `stored` cups are the ones a cup's own run finds by id;
 * `queued` collects what a slot's run puts on the queue, one insert per entry.
 */
function build({ counting = [], covering = [], ofSeason = [], stored = [], due = [], lostRace = [], outOfDate = {}, held = {}, missing = [], now = NOW }: {
  counting?: Cup[]; covering?: Cup[]; ofSeason?: Cup[]; stored?: Cup[]; due?: string[]; lostRace?: string[]; outOfDate?: Record<string, number>; held?: Record<string, CupCrowningHold>; missing?: Cup[]; now?: Date;
}) {
  const worked: string[] = [];
  const queued: Array<readonly BackgroundJobRequest[]> = [];
  const ensured: string[] = [];
  const resolved: string[] = [];
  const crowned: Array<{ cupId: string; crownedAt: Date; pointsProfileId: string }> = [];
  const raised: unknown[] = [];
  const deps: CupCrowningServiceDeps = {
    cups: {
      crown: async (cupId, crowning) => {
        if (lostRace.includes(cupId)) return { status: 'notCrowned' };
        // A cup listed in `outOfDate` finds a team of its standings deleted that many times.
        const left = outOfDate[cupId] ?? 0;
        if (left > 0) { outOfDate[cupId] = left - 1; return { status: 'standingsOutOfDate' }; }
        crowned.push({ cupId, crownedAt: crowning.crownedAt, pointsProfileId: crowning.pointsProfileId });
        return { status: 'crowned', cup: cup(cupId, CupStatus.CROWNED) };
      },
      findById: async (cupId) => stored.find((row) => row.id === cupId) ?? null,
    },
    standings: {
      ensureCups: async (contestId) => { ensured.push(contestId); },
      crowningOf: async (of) => { worked.push(of.id); return due.includes(of.id) ? CROWNING : null; },
      crowningHoldOf: async (of) => held[of.id] ?? null,
      cupsCountingContest: async () => [...counting, ...(ensured.length > 0 ? missing : [])],
      openCupsCoveringSlot: async () => covering,
      openAllSlotsCupsOfSeason: async () => ofSeason,
    },
    findings: {
      raise: async (findings) => { raised.push(...findings); },
      resolveOfCup: async ({ cupId }) => { resolved.push(cupId); return 1; },
    },
    jobs: { request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP }) },
    now: () => now,
  };
  const service = new CupCrowningService(deps);
  /** The job as the runner ends it: the jobs it answers are queued in one insert, and its end is told how many were written. */
  const crownDueCups = async (payload: Parameters<CupCrowningService['crownDueCups']>[0]) => endOfAnswer(
    await service.crownDueCups(payload),
    async (requests) => { queued.push(requests); return requests.length; },
  );
  return { service: { crownDueCups, flagCrownedCupCorrection: service.flagCrownedCupCorrection.bind(service) }, crowned, raised, ensured, resolved, queued, worked };
}

describe('crowning the cups a final contest counts (#2036)', () => {
  it('crowns each open cup counting the contest that is due, and leaves one not yet due or already crowned', async () => {
    const { service, crowned } = build({
      counting: [cup('due'), cup('waiting'), cup('crowned', CupStatus.CROWNED)],
      due: ['due', 'crowned'],
    });

    const result = await service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' });

    expect(result).toEqual({ changedCount: 1 });
    expect(crowned).toEqual([{ cupId: 'due', crownedAt: NOW, pointsProfileId: 'standard' }]);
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

  it('counts nothing when another run crowned the cup first', async () => {
    const { service, crowned } = build({ counting: [cup('raced')], due: ['raced'], lostRace: ['raced'] });

    await expect(service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' })).resolves.toEqual({ changedCount: 0 });
    expect(crowned).toEqual([]);
  });

  it('works the standings out again and crowns the cup, when a team they named was deleted before the crowning took its teams (#3592)', async () => {
    const { service, crowned, worked } = build({ counting: [cup('shrunk')], due: ['shrunk'], outOfDate: { shrunk: 1 } });

    await expect(service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' })).resolves.toEqual({ changedCount: 1 });
    expect(worked).toEqual(['shrunk', 'shrunk']);
    expect(crowned.map((row) => row.cupId)).toEqual(['shrunk']);
  });

  it('crowns nothing after two passes when both find a team of the standings deleted, leaving the cup to its next run (#3592)', async () => {
    const { service, crowned, worked } = build({ counting: [cup('churning')], due: ['churning'], outOfDate: { churning: 99 } });

    await expect(service.crownDueCups({ of: CrownDueCupsOf.CONTEST, contestId: 'masters' })).resolves.toEqual({ changedCount: 0 });
    expect(worked).toEqual(['churning', 'churning']);
    expect(crowned).toEqual([]);
  });
});

describe('crowning the cups a finished slot covers (#2036)', () => {
  const SLOT_RUN = { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: 'pga', seasonSlotId: 'slot-tour-championship' } as const;

  it('crowns no cup itself and queues one crowning run per open cup covering the slot, deduped per cup, in one insert', async () => {
    const { service, crowned, queued } = build({ covering: [cup('ours'), cup('theirs')], due: ['ours', 'theirs'] });

    await expect(service.crownDueCups(SLOT_RUN)).resolves.toEqual({ changedCount: 2 });
    expect(crowned).toEqual([]);
    expect(queued).toEqual([[
      { type: BackgroundJobType.CROWN_DUE_CUPS, payload: { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'ours' }, dedupeKey: 'CROWN_DUE_CUPS:CUP:ours', start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP },
      { type: BackgroundJobType.CROWN_DUE_CUPS, payload: { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'theirs' }, dedupeKey: 'CROWN_DUE_CUPS:CUP:theirs', start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP },
    ]]);
  });

  it('queues nothing, and leaves no job row, when no open cup covers the slot', async () => {
    const { service, queued } = build({});

    await expect(service.crownDueCups(SLOT_RUN)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(queued).toEqual([]);
  });
});

describe('crowning the all-slots cups of a Season stated complete (#2644)', () => {
  const SEASON_RUN = { of: CrownDueCupsOf.SEASON, sportLeagueId: 'pga', sportLeagueSeasonId: 'season-2026' } as const;

  it('crowns no cup itself and queues one crowning run per open all-slots cup of the Season, deduped per cup, in one insert', async () => {
    const { service, crowned, queued } = build({ ofSeason: [cup('ours'), cup('theirs')], due: ['ours', 'theirs'] });

    await expect(service.crownDueCups(SEASON_RUN)).resolves.toEqual({ changedCount: 2 });
    expect(crowned).toEqual([]);
    expect(queued).toEqual([[
      { type: BackgroundJobType.CROWN_DUE_CUPS, payload: { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'ours' }, dedupeKey: 'CROWN_DUE_CUPS:CUP:ours', start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP },
      { type: BackgroundJobType.CROWN_DUE_CUPS, payload: { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'theirs' }, dedupeKey: 'CROWN_DUE_CUPS:CUP:theirs', start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP },
    ]]);
  });

  it('queues nothing, and leaves no job row, when the Season has no open all-slots cup', async () => {
    const { service, queued } = build({});

    await expect(service.crownDueCups(SEASON_RUN)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(queued).toEqual([]);
  });
});

describe('one cup\'s crowning run (#2915)', () => {
  const run = (cupId: string) => ({ of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId }) as const;

  it('crowns its cup when it is due', async () => {
    const { service, crowned } = build({ stored: [cup('ours')], due: ['ours'] });

    await expect(service.crownDueCups(run('ours'))).resolves.toEqual({ changedCount: 1 });
    expect(crowned.map((row) => row.cupId)).toEqual(['ours']);
  });

  it('crowns nothing, and leaves no job row, when its cup is gone or already crowned', async () => {
    const { service, crowned } = build({ stored: [cup('crowned', CupStatus.CROWNED)], due: ['crowned', 'gone'] });

    await expect(service.crownDueCups(run('crowned'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expect(service.crownDueCups(run('gone'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(crowned).toEqual([]);
  });
});

describe('a cup whose slots have all finished but whose contest has not (#2036)', () => {
  const LAST_SLOT_ENDS = new Date('2026-11-30T00:00:00.000Z');
  const hold: CupCrowningHold = { contestIds: ['stuck'], lastSlotEndsAt: LAST_SLOT_ENDS };
  const CUP_RUN = { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'held' } as const;

  it('waits until the grace period after the last slot ends, raising nothing yet', async () => {
    const now = new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS - 1);
    const { service, raised } = build({ stored: [cup('held')], held: { held: hold }, now });

    const answer = await service.crownDueCups(CUP_RUN);

    expect(answer).toBeInstanceOf(RunAgainLater);
    expect((answer as RunAgainLater).at).toEqual(new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS));
    expect(raised).toEqual([]);
  });

  it('raises one CUP_WAITING_ON_CONTEST finding naming the cup once the grace period has passed, and stops', async () => {
    const now = new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS);
    const { service, raised } = build({ stored: [cup('held')], held: { held: hold }, now });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toEqual({ changedCount: 0 });
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, sportLeagueId: 'pga', cupId: 'held' })]);
  });

  it('raises at once when the last slot\'s end is unknown', async () => {
    const { service, raised } = build({ stored: [cup('held')], held: { held: { contestIds: ['stuck'], lastSlotEndsAt: null } } });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toEqual({ changedCount: 0 });
    expect(raised).toHaveLength(1);
  });

  it('raises nothing, does not wait, and leaves no job row for a cup still waiting on a slot', async () => {
    const { service, raised } = build({ stored: [cup('early')] });

    await expect(service.crownDueCups({ ...CUP_RUN, cupId: 'early' })).resolves.toBe(DISCARD_BACKGROUND_JOB);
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

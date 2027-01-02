/**
 * Cup crowning (#2036, #4542): the CROWN_DUE_CUPS job of a contest, a slot or a Season queues one
 * run per cup it reaches. A cup's own run crowns it once it is due, raises CUP_WAITING_ON_CONTEST
 * after a grace period when its slots have finished but a contest has not, and raises
 * CUP_CHANGED_AFTER_CROWNING for a crowned cup that would crown differently now.
 */
import { JobStartedAs, BackgroundJobType, CUP_CROWNING_GRACE_MS, CupStatus, JobTrigger, ProviderSyncFindingKind, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import { CupCrowningService, type CupCrowningServiceDeps } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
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
 * `queued` collects what a run puts on the queue, one insert per entry. `differing`
 * are the contests that would crown a crowned cup differently now, and `flagged` the cups with an
 * open CUP_CHANGED_AFTER_CROWNING.
 */
function build({ counting = [], covering = [], ofSeason = [], stored = [], due = [], lostRace = [], outOfDate = {}, held = {}, missing = [], differing = [], flagged = [], now = NOW }: {
  counting?: Cup[]; covering?: Cup[]; ofSeason?: Cup[]; stored?: Cup[]; due?: string[]; lostRace?: string[]; outOfDate?: Record<string, number>; held?: Record<string, CupCrowningHold>; missing?: Cup[]; differing?: string[]; flagged?: string[]; now?: Date;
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
      contestsCrowningDifferently: async () => differing,
      cupsCountingContest: async () => [...counting, ...(ensured.length > 0 ? missing : [])],
      openCupsCoveringSlot: async () => covering,
      openAllSlotsCupsOfSeason: async () => ofSeason,
    },
    findings: {
      raise: async (findings) => { raised.push(...findings); },
      resolveOfCup: async ({ kind, cupId }) => {
        if (kind === ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING && !flagged.includes(cupId)) return 0;
        resolved.push(cupId);
        return 1;
      },
    },
    jobs: { request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, runAt: options.runAt, start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP }) },
    now: () => now,
  };
  const service = new CupCrowningService(deps);
  /** The job as the runner ends it: the jobs it answers are queued in one insert, and its end is told how many were written. */
  const crownDueCups = async (payload: Parameters<CupCrowningService['crownDueCups']>[0]) => endOfAnswer(
    await service.crownDueCups(payload),
    async (requests) => { queued.push(requests); return requests.length; },
  );
  return { service: { crownDueCups }, crowned, raised, ensured, resolved, queued, worked };
}

describe('the run of a contest gone final or corrected (#2036, #4542)', () => {
  const CONTEST_RUN = { of: CrownDueCupsOf.CONTEST, contestId: 'masters' } as const;

  it('crowns and flags no cup itself and queues one run per cup counting the contest, open or crowned, deduped per cup, in one insert', async () => {
    const { service, crowned, raised, queued } = build({ counting: [cup('due'), cup('crowned', CupStatus.CROWNED)], due: ['due'] });

    await expect(service.crownDueCups(CONTEST_RUN)).resolves.toEqual({ changedCount: 2 });
    expect([crowned, raised]).toEqual([[], []]);
    expect(queued.map((requests) => requests.map((request) => [request.type, request.payload, request.dedupeKey]))).toEqual([[
      [BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'due' }, 'CROWN_DUE_CUPS:CUP:due'],
      [BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'crowned' }, 'CROWN_DUE_CUPS:CUP:crowned'],
    ]]);
  });

  it('makes the cups the contest counts in before reading them, so a cup its create missed gets its run', async () => {
    const { service, ensured, queued } = build({ missing: [cup('missed')] });

    await expect(service.crownDueCups(CONTEST_RUN)).resolves.toEqual({ changedCount: 1 });
    expect(ensured).toEqual(['masters']);
    expect(queued.flat().map((request) => request.dedupeKey)).toEqual(['CROWN_DUE_CUPS:CUP:missed']);
  });

  it('queues nothing, and leaves no job row, when no cup counts the contest', async () => {
    const { service, queued } = build({});

    await expect(service.crownDueCups(CONTEST_RUN)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(queued).toEqual([]);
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

  it('resolves the cup\'s waiting-on-a-contest finding when it crowns', async () => {
    const { service, resolved } = build({ stored: [cup('due')], due: ['due'] });

    await service.crownDueCups(run('due'));

    expect(resolved).toEqual(['due']);
  });

  it('leaves no job row when another run crowned the cup first', async () => {
    const { service, crowned } = build({ stored: [cup('raced')], due: ['raced'], lostRace: ['raced'] });

    await expect(service.crownDueCups(run('raced'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(crowned).toEqual([]);
  });

  it('checks the cup another run crowned first, raising its finding when a correction came between', async () => {
    const { service, crowned, raised } = build({ stored: [cup('raced')], due: ['raced'], lostRace: ['raced'], differing: ['masters'] });

    await expect(service.crownDueCups(run('raced'))).resolves.toEqual({ changedCount: 1 });
    expect(crowned).toEqual([]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, cupId: 'raced' })]);
  });

  it('works the standings out again and crowns the cup, when a team they named was deleted before the crowning took its teams (#3592)', async () => {
    const { service, crowned, worked } = build({ stored: [cup('shrunk')], due: ['shrunk'], outOfDate: { shrunk: 1 } });

    await expect(service.crownDueCups(run('shrunk'))).resolves.toEqual({ changedCount: 1 });
    expect(worked).toEqual(['shrunk', 'shrunk']);
    expect(crowned.map((row) => row.cupId)).toEqual(['shrunk']);
  });

  it('crowns nothing after two passes when both find a team of the standings deleted, leaving the cup to its next run (#3592)', async () => {
    const { service, crowned, worked } = build({ stored: [cup('churning')], due: ['churning'], outOfDate: { churning: 99 } });

    await expect(service.crownDueCups(run('churning'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(worked).toEqual(['churning', 'churning']);
    expect(crowned).toEqual([]);
  });

  it('crowns nothing, and leaves no job row, when its cup is gone or already crowned with nothing changed since', async () => {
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

  it('queues the cup\'s one later look at the end of the grace period, under a key its own run does not hold, raising nothing yet and leaving no row', async () => {
    const now = new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS - 1);
    const { service, raised, queued } = build({ stored: [cup('held')], held: { held: hold }, now });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(queued.flat()).toEqual([expect.objectContaining({ payload: CUP_RUN, dedupeKey: 'CROWN_DUE_CUPS:CUP_HOLD:held', runAt: new Date(LAST_SLOT_ENDS.getTime() + CUP_CROWNING_GRACE_MS) })]);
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

describe('a crowned cup\'s run after a contest it counts was corrected (#2036, #4542)', () => {
  const CUP_RUN = { of: CrownDueCupsOf.CUP, sportLeagueId: 'pga', cupId: 'ours' } as const;
  const stored = [cup('ours', CupStatus.CROWNED)];

  it('raises one CUP_CHANGED_AFTER_CROWNING finding about the cup when contests would crown it differently, however many, and crowns nothing again', async () => {
    const { service, crowned, raised, resolved } = build({ stored, due: ['ours'], differing: ['masters', 'open'] });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toEqual({ changedCount: 1 });
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, sportLeagueId: 'pga', cupId: 'ours' })]);
    expect([crowned, resolved]).toEqual([[], []]);
  });

  it('raises nothing, and leaves no job row, when it would crown as it was crowned', async () => {
    const { service, raised, resolved } = build({ stored });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect([raised, resolved]).toEqual([[], []]);
  });

  it('resolves the cup\'s open finding once a later correction puts its results back', async () => {
    const { service, raised, resolved } = build({ stored, flagged: ['ours'] });

    await expect(service.crownDueCups(CUP_RUN)).resolves.toEqual({ changedCount: 1 });
    expect([raised, resolved]).toEqual([[], ['ours']]);
  });
});

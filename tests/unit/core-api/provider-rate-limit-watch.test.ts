/**
 * The rate-limit finding (league model 1c): a Provider that turns every call away raises a WARNING
 * on each league it syncs after a quarter of an hour, an ERROR once the streak lasts the league's
 * quiet threshold, and resolves them at its next answer. The finding service is a double; what
 * it writes is proved in provider-sync-finding-service.test.ts.
 */
import { expect } from '@jest/globals';
import { ProviderCode, ProviderSyncFindingSeverity, type ProviderLeagueSettings } from '@poolmaster/shared/domain';
import {
  PROVIDER_RATE_LIMITED_WARNING_AFTER_MS,
  ProviderRateLimitWatch,
} from '../../../packages/core-api/src/modules/ingestion/findings/provider-rate-limit-watch';
import { buildEventSyncedLeague, buildProviderMapping } from '../../factories';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { TEST_TUNING } from '../../support/system-config';

const MINUTE = 60_000;
const PROVIDER = balldontlieTestProvider();
const providerLeague = (code: string): ProviderLeagueSettings => {
  const league = BALLDONTLIE_TEST_LEAGUES.find((each) => each.code === code);
  if (league === undefined) throw new Error(`no test league ${code}`);
  return league;
};
const NFL = providerLeague('nfl'); // quiet after 90 minutes
/** A copy of the NFL's provider league a test changes between reads. */
const NFL_NOW: ProviderLeagueSettings = { ...NFL };
const PGA = providerLeague('pga'); // quiet after 360 minutes

/** A league synced from one of BALLDONTLIE's provider leagues, with that league's quiet threshold and switch. */
const syncedFrom = (sportLeagueId: string, league: ProviderLeagueSettings) => buildEventSyncedLeague(
  { id: sportLeagueId, eventsMapping: buildProviderMapping({ providerLeagueId: league.id, providerRowId: PROVIDER.id }) },
  { quietAfterMinutes: league.quietAfterMinutes, isEnabled: league.isEnabled },
);

function watch(options: { leagues?: ProviderLeagueSettings[]; hasRow?: boolean; leagueRead?: () => Promise<void> } = {}) {
  let clock = 0;
  const raised: { providerId: string; leagues: { sportLeagueId: string; severity: ProviderSyncFindingSeverity }[] }[] = [];
  const resolved: string[] = [];
  let leagueReads = 0;
  let failNextRaise = false;
  let nextRaiseGate: ((resolve: () => void) => void) | undefined;
  const logger = fakeLogger();
  // The writes made with no unit of work open, which the app's client refuses (#3683).
  let openUnits = 0;
  let units = 0;
  const outsideUnit: string[] = [];
  const subject = new ProviderRateLimitWatch({
    unitOfWork: { run: async <T>(work: () => Promise<T>) => { units += 1; openUnits += 1; try { return await work(); } finally { openUnits -= 1; } } },
    findings: {
      raiseProviderRateLimited: async (input) => {
        if (failNextRaise) { failNextRaise = false; throw new Error('database down'); }
        const gate = nextRaiseGate;
        nextRaiseGate = undefined;
        if (gate !== undefined) await new Promise<void>((resolve) => { gate(resolve); });
        if (openUnits === 0) outsideUnit.push('raise');
        raised.push({ providerId: input.provider.id, leagues: [...input.leagues] });
      },
      resolveProviderRateLimited: async (provider) => { if (openUnits === 0) outsideUnit.push('resolve'); resolved.push(provider.id); return 1; },
    },
    providers: {
      findIdsByCodes: () => Promise.resolve(new Map(options.hasRow === false ? [] : [[ProviderCode.BALLDONTLIE, PROVIDER.id]])),
    },
    syncedLeagues: async () => {
      leagueReads += 1;
      await options.leagueRead?.();
      if (options.hasRow === false) return [];
      return (options.leagues ?? [NFL, PGA]).map((league) => syncedFrom(league.code, league));
    },
    recheckMs: TEST_TUNING.checkEvery.fastMs,
    now: () => new Date(clock),
    logger,
  });
  const observer = subject.observerFor(ProviderCode.BALLDONTLIE);
  const refuseAt = (minutes: number) => { clock = minutes * MINUTE; observer.refused(); };
  const answerAt = (minutes: number) => { clock = minutes * MINUTE; observer.answered(); };
  const refusedAt = async (minutes: number) => { clock = minutes * MINUTE; observer.refused(); await subject.settled(); };
  const answeredAt = async (minutes: number) => { clock = minutes * MINUTE; observer.answered(); await subject.settled(); };
  return {
    raised, resolved, logger, units: () => units, outsideUnit, refusedAt, answeredAt, refuseAt, answerAt, settled: () => subject.settled(),
    leagueReads: () => leagueReads,
    failNextRaise: () => { failNextRaise = true; },
    slowNextRaise: (gate: (resolve: () => void) => void) => { nextRaiseGate = gate; },
  };
}

describe('ProviderRateLimitWatch', () => {
  it('reads no leagues while the streak is shorter than a minute, and raises nothing while it is shorter than a quarter of an hour', async () => {
    const w = watch();

    await w.refusedAt(0);
    await w.refusedAt(0.9);
    expect(w.leagueReads()).toBe(0);
    await w.refusedAt(14);

    expect(PROVIDER_RATE_LIMITED_WARNING_AFTER_MS).toBe(15 * MINUTE);
    expect(w.raised).toEqual([]);
  });

  it('raises a WARNING on each league the Provider syncs once every call has been turned away for a quarter of an hour', async () => {
    const w = watch();

    await w.refusedAt(0);
    await w.refusedAt(15);

    expect(w.raised).toEqual([{
      providerId: PROVIDER.id,
      leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.WARNING }, { sportLeagueId: 'pga', severity: ProviderSyncFindingSeverity.WARNING }],
    }]);
  });

  it('raises each league again only when its severity changes, and reads the leagues at most once a minute (#3383)', async () => {
    const w = watch();

    await w.refusedAt(0);
    await w.refusedAt(15);
    await w.refusedAt(15.5);
    await w.refusedAt(15.9);
    await w.refusedAt(40);
    await w.refusedAt(89);

    expect(w.raised).toHaveLength(1);
    expect(w.leagueReads()).toBe(3);
  });

  it('reads each league\'s quiet threshold as it is at the read, so a threshold changed on another server counts within a minute (#3383)', async () => {
    let nflQuiet = 90;
    const w = watch({ leagueRead: () => { NFL_NOW.quietAfterMinutes = nflQuiet; return Promise.resolve(); }, leagues: [NFL_NOW] });

    await w.refusedAt(0);
    await w.refusedAt(15);
    nflQuiet = 20;
    await w.refusedAt(20);

    expect(w.raised.at(-1)).toEqual({ providerId: PROVIDER.id, leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.ERROR }] });
  });

  it('escalates a league to ERROR at its own quiet threshold, the NFL at 90 minutes and golf at 360', async () => {
    const w = watch();

    await w.refusedAt(0);
    await w.refusedAt(15);
    await w.refusedAt(90);
    await w.refusedAt(360);

    expect(w.raised.slice(1)).toEqual([
      { providerId: PROVIDER.id, leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.ERROR }] },
      { providerId: PROVIDER.id, leagues: [{ sportLeagueId: 'pga', severity: ProviderSyncFindingSeverity.ERROR }] },
    ]);
  });

  it('raises an ERROR straight away for a league whose quiet threshold is shorter than a quarter of an hour', async () => {
    const w = watch({ leagues: [{ ...NFL, quietAfterMinutes: 10 }] });

    await w.refusedAt(0);
    await w.refusedAt(10);

    expect(w.raised).toEqual([{ providerId: PROVIDER.id, leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.ERROR }] }]);
  });

  it('leaves out a league whose Provider league is switched off', async () => {
    const w = watch({ leagues: [{ ...NFL, isEnabled: false }, PGA] });

    await w.refusedAt(0);
    await w.refusedAt(15);

    expect(w.raised).toEqual([{ providerId: PROVIDER.id, leagues: [{ sportLeagueId: 'pga', severity: ProviderSyncFindingSeverity.WARNING }] }]);
  });

  it('resolves the Provider\'s findings at its next answer, and the next refusal starts a new streak', async () => {
    const w = watch();

    await w.refusedAt(0);
    await w.refusedAt(15);
    await w.answeredAt(16);
    await w.refusedAt(20);
    await w.refusedAt(34);

    expect(w.resolved).toEqual([PROVIDER.id]);
    expect(w.raised).toHaveLength(1);

    await w.refusedAt(35);
    expect(w.raised).toHaveLength(2);
  });

  it('drops a raise queued for a streak that ended while the leagues were read, so the next streak still raises its own WARNING', async () => {
    let finishRead: () => void = () => undefined;
    let slow = true;
    const w = watch({ leagueRead: () => (slow ? new Promise<void>((resolve) => { finishRead = resolve; }) : Promise.resolve()) });

    w.refuseAt(0);
    w.refuseAt(15);
    await Promise.resolve();
    w.answerAt(15);
    w.refuseAt(15.001);
    slow = false;
    finishRead();
    await w.settled();
    const raisedBeforeNewStreakWarns = w.raised.length;
    await w.refusedAt(31);

    expect(raisedBeforeNewStreakWarns).toBe(0);
    expect(w.raised).toEqual([{
      providerId: PROVIDER.id,
      leagues: [{ sportLeagueId: 'nfl', severity: ProviderSyncFindingSeverity.WARNING }, { sportLeagueId: 'pga', severity: ProviderSyncFindingSeverity.WARNING }],
    }]);
  });

  it('records nothing against the next streak for a raise that was still being written when the Provider answered', async () => {
    let finishWrite: () => void = () => undefined;
    const w = watch();
    w.refuseAt(0);
    w.slowNextRaise((resolve) => { finishWrite = resolve; });
    w.refuseAt(15);
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    w.answerAt(15);
    w.refuseAt(15.001);
    finishWrite();
    await w.settled();
    await w.refusedAt(31);

    expect(w.resolved).toEqual([PROVIDER.id]);
    expect(w.raised).toHaveLength(2);
  });

  it('resolves what an earlier task left open at the first answer after start, and does not read the findings at every answer after', async () => {
    const w = watch();

    await w.answeredAt(0);
    await w.answeredAt(1);
    await w.answeredAt(2);

    expect(w.resolved).toEqual([PROVIDER.id]);
  });

  it('logs a failed raise and tries it again at the next refusal', async () => {
    const w = watch();
    w.failNextRaise();

    await w.refusedAt(0);
    await w.refusedAt(15);
    expect(w.raised).toEqual([]);
    expect(w.logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.providerRateLimitFailed' }), expect.any(String));

    await w.refusedAt(16);
    expect(w.raised).toHaveLength(1);
  });

  it('commits each raise and each resolve in a unit of work of its own, since a provider call\'s ending is in no request or job (#3683)', async () => {
    const { raised, resolved, units, outsideUnit, refusedAt, answeredAt } = watch();

    await refusedAt(0);
    await refusedAt(16);
    await answeredAt(17);

    expect([raised.length, resolved.length]).toEqual([1, 1]);
    expect(units()).toBe(2);
    expect(outsideUnit).toEqual([]);
  });

  it('raises and resolves nothing for a provider with no Provider row', async () => {
    const w = watch({ hasRow: false });

    await w.refusedAt(0);
    await w.refusedAt(15);
    await w.answeredAt(16);

    expect(w.raised).toEqual([]);
    expect(w.resolved).toEqual([]);
  });
});

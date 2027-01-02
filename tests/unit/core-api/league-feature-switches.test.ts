/**
 * A league's championship and cups switches (#2667): a switch that is OFF takes its features out
 * of what the league may do and lists them apart, so every gate and screen follows from the one
 * place features are worked out; saving the switches needs an active league and completes the
 * setup guide's step once.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { LeagueStatus, LeagueFeatureSwitch, LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import type { LeagueFeatureSwitches } from '@poolmaster/shared/db';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { LeagueFeatureSwitchService } from '../../../packages/core-api/src/modules/leagues/feature-switch-service';
import { createLeagueChampionshipSettingsHandler } from '../../../packages/core-api/src/modules/leagues/championship-settings-handler';
import { LeagueChampionshipSettingsService } from '../../../packages/core-api/src/modules/leagues/championship-settings-service';
import { buildLeague } from '../../factories';
import { stubInstance } from '../../support/stub-instance';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { LeagueResponseSchema, type UpdateLeagueChampionshipSettingsRequest } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../../support/expect-matches-schema';
import { leagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS, planFeatureDefinitions } from '../../support/plan-entitlements';

const entitlements = createPlanEntitlements({ leagues: { findById: async () => null }, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults('test'));

describe('plan entitlements with the league switches (#2667)', () => {
  it('takes the championship standings away while the championship is OFF, listing it as switched off, and keeps the cups', () => {
    const league = buildLeague({ plan: LeaguePlan.PLATINUM, championshipSwitch: LeagueFeatureSwitch.OFF });

    const { features, switchedOff } = entitlements.forLeagueRow(league);

    expect([...switchedOff]).toEqual([PlanFeature.CHAMPIONSHIP]);
    expect(features.has(PlanFeature.CHAMPIONSHIP)).toBe(false);
    expect(features.has(PlanFeature.CUP_STANDINGS)).toBe(true);
    expect(features.has(PlanFeature.EMAIL_YEAR_IN_REVIEW)).toBe(true);
  });

  it('takes the cup standings and the trophy shelf away while cups are OFF, and keeps the championship', () => {
    const league = buildLeague({ plan: LeaguePlan.PLATINUM, cupsSwitch: LeagueFeatureSwitch.OFF });

    const { features, switchedOff } = entitlements.forLeagueRow(league);

    expect([...switchedOff].sort()).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF].sort());
    expect(features.has(PlanFeature.CUP_STANDINGS) || features.has(PlanFeature.TROPHY_SHELF)).toBe(false);
    expect(features.has(PlanFeature.CHAMPIONSHIP)).toBe(true);
  });

  it('lists nothing as switched off for a part the plan leaves out anyway, so a screen names the plan, not the switch', () => {
    const league = buildLeague({ plan: LeaguePlan.FREE, championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF });

    expect([...entitlements.forLeagueRow(league).switchedOff]).toEqual([]);
    expect(entitlements.forLeagueRow(league).features).toEqual(entitlements.forPlan(LeaguePlan.FREE).features);
  });

  it('answers a league with both switches ON exactly as its plan', () => {
    const league = buildLeague({ plan: LeaguePlan.PRO });

    expect(entitlements.forLeagueRow(league)).toEqual(entitlements.forPlan(LeaguePlan.PRO));
  });

  it('reads the switches when asked by league id, as every route gate does', async () => {
    const league = buildLeague({ plan: LeaguePlan.PLATINUM, cupsSwitch: LeagueFeatureSwitch.OFF });
    const byId = createPlanEntitlements({ leagues: { findById: async (id) => (id === league.id ? league : null) }, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults('test'));

    expect((await byId.forLeague(league.id)).features.has(PlanFeature.CUP_STANDINGS)).toBe(false);
  });

  it('switches no email\'s plan feature, so an email league needs only its plan', () => {
    const switchable = new Set(planFeatureDefinitions.allDefinitions().filter((feature) => feature.leagueSwitch !== null).map((feature) => feature.code));
    const emailFeatures = emailTemplateDefinitions.allDefinitions().flatMap((template) => (template.planFeature === null ? [] : [template.planFeature]));

    expect(emailFeatures.filter((feature) => switchable.has(feature))).toEqual([]);
  });

  it('never builds a league\'s features from its plan alone outside the email service and the entitlements service itself, so no reader skips the switches', () => {
    const root = join(__dirname, '../../../packages/core-api/src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path);
      }
    };
    walk(root);
    const offenders = files.filter((path) => /forPlan\([^)]*\.plan\)/.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(root.length + 1));

    // The service's own forLeagueRow is where the plan and the switches meet.
    expect(offenders.sort()).toEqual(['modules/email/email-service.ts', 'modules/plans/plan-entitlements-service.ts']);
  });
});

const ALL_FEATURES: ReadonlySet<PlanFeature> = new Set(Object.values(PlanFeature));

describe('LeagueFeatureSwitchService (#2667)', () => {
  function setup(initial: Partial<ReturnType<typeof buildLeague>> = {}) {
    let league = buildLeague({ id: 'league-1', ...initial });
    const saved: Array<{ switches: LeagueFeatureSwitches; chosenAt: Date }> = [];
    const service = new LeagueFeatureSwitchService({
      leagues: { findById: async (id) => (id === league.id ? league : null) },
      switches: {
        save: async (_leagueId, switches, chosenAt) => {
          saved.push({ switches, chosenAt });
          league = { ...league, ...switches };
        },
      },
      now: () => new Date('2026-12-07T05:00:00Z'),
    });
    return { service, saved };
  }

  it('saves both switches with the time the guide step was done, and answers the league as saved', async () => {
    const { service, saved } = setup();

    const league = await service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.ON }, ALL_FEATURES);

    expect(saved).toEqual([{ switches: { championshipSwitch: 'OFF', cupsSwitch: 'ON' }, chosenAt: new Date('2026-12-07T05:00:00Z') }]);
    expect(league).toMatchObject({ championshipSwitch: 'OFF', cupsSwitch: 'ON' });
  });

  it('refuses an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, saving nothing', async () => {
    const { service, saved } = setup({ status: LeagueStatus.INACTIVE });

    await expect(service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }, ALL_FEATURES))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    expect(saved).toEqual([]);
  });

  it.each([
    ['championshipSwitch', PlanFeature.CHAMPIONSHIP],
    ['cupsSwitch', PlanFeature.CUP_STANDINGS],
  ] as const)('refuses a changed %s on a plan without %s, saving nothing, and saves it unchanged', async (part, feature) => {
    const { service, saved } = setup();
    const without = new Set([...ALL_FEATURES].filter((held) => held !== feature));
    const unchanged = { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON };

    await expect(service.update('league-1', { ...unchanged, [part]: LeagueFeatureSwitch.OFF }, without))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature } });
    expect(saved).toEqual([]);

    await service.update('league-1', unchanged, without);
    expect(saved.map((save) => save.switches)).toEqual([unchanged]);
  });

  it('answers a missing league as not found', async () => {
    const { service } = setup();

    await expect(service.update('league-2', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }, ALL_FEATURES))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });
  it('answers not found when the league is gone by the time it is read again after saving', async () => {
    const league = buildLeague({ id: 'league-1' });
    let reads = 0;
    const service = new LeagueFeatureSwitchService({ now: () => new Date(),
      leagues: { findById: async () => (reads++ === 0 ? league : null) },
      switches: { save: async () => undefined },
    });

    await expect(service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF }, ALL_FEATURES))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('stamps the guide step with the current time when no clock is given', async () => {
    const league = buildLeague({ id: 'league-1' });
    const stamps: Date[] = [];
    const service = new LeagueFeatureSwitchService({ now: () => new Date(),
      leagues: { findById: async () => league },
      switches: { save: async (_leagueId, _switches, chosenAt) => { stamps.push(chosenAt); } },
    });
    const before = Date.now();

    await service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }, ALL_FEATURES);

    const [stamp] = stamps;
    expect(stamps).toHaveLength(1);
    expect(stamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(stamp.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

/** Everything the page sends, with the cups turned off. */
const CUPS_OFF: UpdateLeagueChampionshipSettingsRequest = {
  championshipSwitch: 'ON',
  cupsSwitch: 'OFF',
  cupName: 'Office Cup',
  pointsSource: 'PROFILE',
  platformPointsProfileId: 'points-standard',
  platformChampionshipProfileId: 'champ-all',
  hallOfLameVisible: true,
};

describe('LeagueChampionshipSettingsService (#4123)', () => {
  it('saves the switches and then the cup settings with the plan\'s features, those switched off among them, and answers the league last saved', async () => {
    const calls: Array<{ part: string; features: ReadonlySet<PlanFeature> }> = [];
    const saved = buildLeague({ id: 'league-1', cupName: 'Office Cup' });
    const service = new LeagueChampionshipSettingsService({
      switches: { update: async (_id, _switches, features) => { calls.push({ part: 'switches', features }); return buildLeague({ id: 'league-1' }); } },
      leagues: { updateCupSettings: async (_id, _settings, features) => { calls.push({ part: 'cup settings', features }); return saved; } },
      planEntitlements: { forLeague: async () => entitlements.forLeagueRow(buildLeague({ plan: LeaguePlan.PRO, championshipSwitch: LeagueFeatureSwitch.OFF })) },
    });

    await expect(service.save('league-1', CUPS_OFF)).resolves.toBe(saved);

    expect(calls.map((call) => call.part)).toEqual(['switches', 'cup settings']);
    for (const { features } of calls) expect(features).toEqual(new Set(entitlements.forPlan(LeaguePlan.PRO).features));
  });
});

describe('the league championship settings route handler (#4123)', () => {
  /** A reply that records what it was sent. */
  function reply() {
    const sent: unknown[] = [];
    const send = jest.fn((body?: unknown) => {
      sent.push(body);
      return fastifyReply;
    });
    const fastifyReply: FastifyReply = asFastifyReply({ send });
    return { sent, send, reply: fastifyReply };
  }

  function request(id: string, body: UpdateLeagueChampionshipSettingsRequest) {
    return asFastifyRequest<FastifyRequest<{ Params: { id: string }; Body: UpdateLeagueChampionshipSettingsRequest }>>({ params: { id }, body });
  }

  it('answers the saved league with its features worked out from the switches, so the screen hides the part at once', async () => {
    const league = buildLeague({ id: 'league-1', plan: LeaguePlan.PLATINUM, cupsSwitch: LeagueFeatureSwitch.OFF });
    const save = jest.fn(async (_leagueId: string) => league);
    const handler = createLeagueChampionshipSettingsHandler(
      stubInstance(LeagueChampionshipSettingsService, { save }),
      entitlements,
      () => new Date(),
    );
    const answer = reply();

    await handler(request('league-1', CUPS_OFF), answer.reply);

    expect(save).toHaveBeenCalledWith('league-1', CUPS_OFF);
    const body = expectMatchesSchema(LeagueResponseSchema, answer.sent[0]);
    expect(body.league.cupsSwitch).toBe('OFF');
    expect(body.league.planEntitlements.switchedOff.sort()).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF].sort());
    expect(body.league.planEntitlements.features).not.toContain(PlanFeature.CUP_STANDINGS);
  });

  it('passes the service\'s refusal on unchanged and answers nothing', async () => {
    const refusal = leagueNotFoundError('league-9');
    const handler = createLeagueChampionshipSettingsHandler(
      stubInstance(LeagueChampionshipSettingsService, { save: jest.fn(async () => { throw refusal; }) }),
      entitlements,
      () => new Date(),
    );
    const answer = reply();

    await expect(handler(request('league-9', { ...CUPS_OFF, cupsSwitch: 'ON' }), answer.reply)).rejects.toBe(refusal);
    expect(answer.send).not.toHaveBeenCalled();
  });
});

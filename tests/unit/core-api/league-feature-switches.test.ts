/**
 * A league's championship and cups switches (#2667): a switch that is OFF takes its features out
 * of what the league may do and lists them apart, so every gate and screen follows from the one
 * place features are worked out; saving the switches needs an active league and completes the
 * setup guide's step once.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { LeagueStatus, CHAMPIONSHIP_SWITCH_FEATURES, CUPS_SWITCH_FEATURES, LeagueFeatureSwitch, LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import type { LeagueFeatureSwitches } from '@poolmaster/shared/db';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { EMAIL_TEMPLATES } from '../../../packages/core-api/src/modules/email/system-email-templates';
import { LeagueFeatureSwitchService } from '../../../packages/core-api/src/modules/leagues/feature-switch-service';
import { LeagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';
import { createLeagueFeatureSwitchHandler } from '../../../packages/core-api/src/modules/leagues/feature-switch-handler';
import { buildLeague } from '../../factories';
import { stubInstance } from '../../support/stub-instance';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { LeagueResponseSchema, type UpdateLeagueFeatureSwitchesRequest } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../../support/expect-matches-schema';

const entitlements = new PlanEntitlementsService({ leagues: { findById: async () => null }, readConfig: () => PLAN_SETTINGS.defaults({}) });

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
    const byId = new PlanEntitlementsService({ leagues: { findById: async (id) => (id === league.id ? league : null) }, readConfig: () => PLAN_SETTINGS.defaults({}) });

    expect((await byId.forLeague(league.id)).features.has(PlanFeature.CUP_STANDINGS)).toBe(false);
  });

  it('switches no email\'s plan feature, so an email league needs only its plan', () => {
    const switchable = new Set([...CHAMPIONSHIP_SWITCH_FEATURES, ...CUPS_SWITCH_FEATURES]);
    const emailFeatures = Object.values(EMAIL_TEMPLATES).flatMap((template) => (template.planFeature === null ? [] : [template.planFeature]));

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

    const league = await service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.ON });

    expect(saved).toEqual([{ switches: { championshipSwitch: 'OFF', cupsSwitch: 'ON' }, chosenAt: new Date('2026-12-07T05:00:00Z') }]);
    expect(league).toMatchObject({ championshipSwitch: 'OFF', cupsSwitch: 'ON' });
  });

  it('refuses an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, saving nothing', async () => {
    const { service, saved } = setup({ status: LeagueStatus.INACTIVE });

    await expect(service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    expect(saved).toEqual([]);
  });

  it('answers a missing league as not found', async () => {
    const { service } = setup();

    await expect(service.update('league-2', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }))
      .rejects.toBeInstanceOf(LeagueNotFoundError);
  });
  it('answers not found when the league is gone by the time it is read again after saving', async () => {
    const league = buildLeague({ id: 'league-1' });
    let reads = 0;
    const service = new LeagueFeatureSwitchService({ now: () => new Date(),
      leagues: { findById: async () => (reads++ === 0 ? league : null) },
      switches: { save: async () => undefined },
    });

    await expect(service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF }))
      .rejects.toBeInstanceOf(LeagueNotFoundError);
  });

  it('stamps the guide step with the current time when no clock is given', async () => {
    const league = buildLeague({ id: 'league-1' });
    const stamps: Date[] = [];
    const service = new LeagueFeatureSwitchService({ now: () => new Date(),
      leagues: { findById: async () => league },
      switches: { save: async (_leagueId, _switches, chosenAt) => { stamps.push(chosenAt); } },
    });
    const before = Date.now();

    await service.update('league-1', { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON });

    const [stamp] = stamps;
    expect(stamps).toHaveLength(1);
    expect(stamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(stamp.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe('the league feature switches route handler (#2667)', () => {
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

  function request(id: string, body: UpdateLeagueFeatureSwitchesRequest) {
    return asFastifyRequest<FastifyRequest<{ Params: { id: string }; Body: UpdateLeagueFeatureSwitchesRequest }>>({ params: { id }, body });
  }

  it('answers the saved league with its features worked out from the switches, so the screen hides the part at once', async () => {
    const league = buildLeague({ id: 'league-1', plan: LeaguePlan.PLATINUM, cupsSwitch: LeagueFeatureSwitch.OFF });
    const update = jest.fn(async (_leagueId: string) => league);
    const handler = createLeagueFeatureSwitchHandler(
      stubInstance(LeagueFeatureSwitchService, { update }),
      entitlements,
      { countActivityFor: async () => ({ memberCount: 1, activeContestCount: 0 }) }, () => new Date(),
    );
    const answer = reply();

    await handler(request('league-1', { championshipSwitch: 'ON', cupsSwitch: 'OFF' }), answer.reply);

    expect(update).toHaveBeenCalledWith('league-1', { championshipSwitch: 'ON', cupsSwitch: 'OFF' });
    const body = expectMatchesSchema(LeagueResponseSchema, answer.sent[0]);
    expect(body.league.cupsSwitch).toBe('OFF');
    expect(body.league.planEntitlements.switchedOff.sort()).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF].sort());
    expect(body.league.planEntitlements.features).not.toContain(PlanFeature.CUP_STANDINGS);
  });

  it('passes the service\'s refusal on unchanged and answers nothing', async () => {
    const refusal = new LeagueNotFoundError('league-9');
    const handler = createLeagueFeatureSwitchHandler(
      stubInstance(LeagueFeatureSwitchService, { update: jest.fn(async () => { throw refusal; }) }),
      entitlements,
      { countActivityFor: async () => { throw new Error('not reached'); } }, () => new Date(),
    );
    const answer = reply();

    await expect(handler(request('league-9', { championshipSwitch: 'ON', cupsSwitch: 'ON' }), answer.reply)).rejects.toBe(refusal);
    expect(answer.send).not.toHaveBeenCalled();
  });
});

import { leagueMembershipCache } from '../../core/wiring';
import type { FastifyInstance } from 'fastify';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { PrismaLeagueFavoriteSportLeagueRepository, PrismaLeagueMembershipRepository, PrismaSportRepository } from '../../adapters';
import { LeaguePickerOrderReader } from './picker-order';
import { leagueFromPath, leagueScope } from '../leagues/permissions';
import { createContestManagementHandlers } from './handler';
import { createContestManagementService, type CupsForContestsOptions } from './wiring';
import { getAppPrisma } from '../../core/prisma-context';
import { readApplicationBaseUrl, type MailModuleOptions } from '../email';
import { createContestNotices } from '../notifications/wiring';
import type { PlanModuleOptions } from '../plans/routes';
import type { DomainEventsModuleOptions } from '../domain-events';
import { AccessRole } from '../../plugins/route-access';

export function contestManagementModule(
  fastify: FastifyInstance,
  opts: MailModuleOptions & PlanModuleOptions & DomainEventsModuleOptions & CupsForContestsOptions,
): void {
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const membershipRepo = new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache);
  // Every write here is refused in an inactive league (#2692): the service checks the contest it loads (`assertLeagueWritable`), at no extra query.
  const contestManagementService = createContestManagementService(prisma, fastify.log, opts.planEntitlements, {
    domainEvents: opts.domainEvents,
    cupService: opts.cupService,
    contestOpened: createContestNotices(prisma, {
      email: opts.email,
      appBaseUrl: readApplicationBaseUrl(process.env),
      logger: fastify.log,
    }),
  });
  const handlers = createContestManagementHandlers(contestManagementService, new LeaguePickerOrderReader({
    favorites: new PrismaLeagueFavoriteSportLeagueRepository(prisma),
    sports: new PrismaSportRepository(prisma),
  }));

  fastify.get('/offerings', {
    schema: {
      tags: ['Contest Management'],
      summary: 'List what a contest can be made of now',
      description:
        'Every active template of every sport league, with the Season slots of its league\'s current Season a contest made from it would cover now (#2020): its label, suggested name, dates, the teams seated in its slots\' games, whether it can open now, and its default scoring; and each of their events once, with the name of its next slot still to start, for its card: the league\'s favorite sport leagues\' events first (#2722). And every sport in the order Create contest lists its chips, the league\'s favorites\' sports first. Create contest sends an offering\'s templateId, contestType, sportEventId and startingSlotId, and starts from its suggested name. An offering that can no longer open is left out. Commissioner only. Seven reads, however many templates, slots, events and favorites: the five of the offerings, the league\'s favorites and the sports.',
      operationId: 'listContestOfferings',
      response: {
        200: schemaRef('ContestOfferingListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listOfferings,
  });

  fastify.get('/offerings/at-slot', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get the league\'s contest already on a template\'s offering on one Season slot',
      description:
        'The league\'s contest on the offering an event page\'s offer names (#2693): of the template\'s offering starting on the Season slot, else the one covering it, the league\'s current contest of its contest type covering exactly its slots (the rule the event-ready email skips a league by). A whole-playoff contest is not the Super Bowl\'s. Null when it has none, or the template has no offering on the slot now. Start shows View for that contest, else Set up. Commissioner only. Seven reads.',
      operationId: 'getContestOfferingAtSlot',
      querystring: schemaRef('GetContestOfferingAtSlotQuery'),
      response: {
        200: schemaRef('ContestOfferingAtSlotResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getOfferingAtSlot,
  });

  fastify.get('/contests/:contestId', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get a contest\'s configuration',
      description:
        'Returns a contest with its configuration and the tiers it inherits from its event: what the configuration editor reads. Commissioner only. Named for the object it returns, not the role that reads it (#248; was getManagedContest).',
      operationId: 'getContestConfiguration',
      response: {
        200: schemaRef('ContestManagementResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getContest,
  });

  fastify.put('/contests/:contestId/configuration', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Update a contest\'s configuration',
      description:
        'Updates a draft contest\'s configuration and returns it as getContestConfiguration does. Commissioner only. Refused with 409 CONTEST_CONFIGURATION_LOCKED once the contest is no longer DRAFT: opening it to the league locks its settings for good.',
      operationId: 'updateContestConfiguration',
      body: schemaRef('UpdateContestConfigurationRequest'),
      response: {
        200: schemaRef('ContestManagementResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_CONFIGURATION_LOCKED — the contest has been opened to the league (it is not DRAFT), so its configuration can no longer change. CONTEST_EVENT_NOT_PRICED — budget rules on an event whose golfers have no prices. CONTEST_BUDGET_UNFILLABLE — the cheapest golfers for every roster place cost more than the event\'s salary cap.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_RULES_CONTEST_TYPE_MISMATCH — the rules are of another contest type than the contest\'s. CONTEST_TIER_FIELD_OUT_OF_RANGE — the tiered rules do not fit the event\'s tiers. CONTEST_BUDGET_FIELD_OUT_OF_RANGE — counted scores above the roster size.',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.updateContestConfiguration,
  });

  fastify.post('/contests/:contestId/open', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Open a draft contest to the league',
      description:
        'Moves a DRAFT contest to OPEN so league members can see and enter it, and returns it as getContestConfiguration does. Commissioner only. There is no undo: from here its name, configuration and existence are locked. Whether a draft can open now is the managed contest\'s openBlockedBy, the same rule as the event, field and first-slot refusals below: a client shows it and works out no reason of its own.',
      operationId: 'openContest',
      response: {
        200: schemaRef('ContestManagementResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_FOUND, or SPORT_EVENT_NOT_FOUND when the contest\'s event is gone.',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_DRAFT — the contest is already open, or past it. CONTEST_EVENT_ALREADY_STARTED — the event\'s start time has passed or it is IN_PROGRESS, COMPLETED or CANCELLED; the draft stays a draft. SPORT_EVENT_NOT_RELEASED — one of its events is still a draft. SPORT_EVENT_FIELD_NOT_LOADED — one of its events has no field loaded yet. CONTEST_FIELD_NOT_DECIDED — it picks from its first slot\'s teams and a game feeding that slot has not finished. CONTEST_PICKS_NOT_TIERED — it picks players and its first slot\'s player tier set is not built yet. CONTEST_EVENT_NOT_PRICED or CONTEST_BUDGET_UNFILLABLE — budget rules the event\'s active field can no longer fill under its salary cap, for example after withdrawals; edit the draft first.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_TIER_FIELD_OUT_OF_RANGE — the stored configuration no longer fits the event\'s tiers; edit the draft first. CONTEST_RULES_CONTEST_TYPE_MISMATCH or CONTEST_BUDGET_FIELD_OUT_OF_RANGE — stored rules that break their contest type\'s checks.',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.openContest,
  });

  fastify.put('/contests/:contestId/coverage', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Change the event and starting slot of a contest in Set up',
      description:
        'Changes the events a contest covers and its starting slot (#2014), and returns it as getContestConfiguration does. Commissioner only, and only while the contest is in Set up (DRAFT): from the moment it opens its coverage is fixed. The covered Season slots are resolved again from the contest\'s template, as at create, and the events are checked as at create (released, field loaded, not started, the contest\'s sport league and Season, the rules fit them).',
      operationId: 'setContestCoverage',
      body: schemaRef('SetContestCoverageRequest'),
      response: {
        200: schemaRef('ContestManagementResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_FOUND, or SPORT_EVENT_NOT_FOUND for an event that does not exist.',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_EVENTS_LOCKED — the contest is no longer in Set up (checked again under the contest row lock), or it is a squares contest, whose event came with its game. CONTEST_BUDGET_SALARY_CAP_MISMATCH, CONTEST_EVENT_NOT_PRICED or CONTEST_BUDGET_UNFILLABLE — budget rules the new events cannot fill.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'SPORT_EVENT_NOT_RELEASED or SPORT_EVENT_FIELD_NOT_LOADED — an event contests cannot be built on yet. CONTEST_FIRST_GAME_STARTED or CONTEST_SQUARES_GAME_STARTED — its cutoff has passed: the event has started, or the squares game has kicked off. CONTEST_EVENTS_LEAGUE_MISMATCH — an event from another sport league. CONTEST_EVENTS_SEASON_MISMATCH — an event of another Season than the contest\'s, fixed at creation. CONTEST_COVERAGE_NO_LISTED_SLOT, CONTEST_COVERAGE_SLOT_NOT_CHOSEN or CONTEST_COVERAGE_SLOT_NOT_COVERABLE — the events and starting slot do not give the template a slot to cover, as at create. CONTEST_DRAW_SINGLE_EVENT, CONTEST_BRACKET_SINGLE_EVENT, CONTEST_SQUARES_SINGLE_EVENT or CONTEST_CLUTCH_CARD_SINGLE_EVENT — a one-event contest given more. CONTEST_TIER_FIELD_OUT_OF_RANGE — the rules do not fit the new event. CONTEST_EVENT_HAS_NO_GAMES, CONTEST_EVENT_GAME_UNDECIDED or CONTEST_EVENT_SPREAD_MISSING — a week that cannot be picked under the pick\'em rules.',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.setContestCoverage,
  });
}

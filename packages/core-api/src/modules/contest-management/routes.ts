import type { FastifyInstance } from 'fastify';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { leagueFromPath, leagueScope, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { createContestManagementHandlers } from './handler';
import type { ContestManagementService } from './service';
import type { CreateContestMenuReader } from './create-contest-menu';
import type { EntryReminderSends } from '../notifications/entry-reminder-sends';
import { AccessRole } from '../../plugins/route-access';

export interface ContestManagementModuleOptions extends LeagueScopedModuleOptions {
  contestManagementService: ContestManagementService;
  /** Create contest's side menu (#3960). */
  createContestMenu: CreateContestMenuReader;
  /** A commissioner's manual entry reminder (#4109). */
  entryReminderSends: Pick<EntryReminderSends, 'send'>;
}

export function contestManagementModule(fastify: FastifyInstance, opts: ContestManagementModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const membershipRepo = opts.leagueMemberships;
  // Every write here is refused in an inactive league (#2692): the service checks the contest it loads (`assertLeagueWritable`), at no extra query.
  const handlers = createContestManagementHandlers(opts.contestManagementService, opts.createContestMenu, opts.entryReminderSends);

  fastify.get('/menu', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get Create contest\'s side menu for the league',
      description:
        'Create contest\'s side menu (#3960): every sport with an active sport league and those leagues, in the platform\'s order; each marked used when the league\'s contests use it in a championship year still open (as getLeaguePlanUsage\'s years count them, the same owner); the "Your leagues" group (the used leagues, then the league\'s favorites not already there); the league the page opens on; and each open year\'s sports leagues used, for the "Sports leagues in 2026: n of m" line. Indication only: every office league sees every sport and league, and the plan\'s cap is createContest\'s refusal. Commissioner only. Four reads whatever the league has: the sports, the sport leagues, the league\'s favorites and its open years\' sports leagues. Don\'t use for: one sport league\'s events (listContestEvents), the league\'s favorites for its settings (getLeagueSettings), or the Plan page (getLeaguePlanUsage).',
      operationId: 'getCreateContestMenu',
      response: {
        200: schemaRef('CreateContestMenuResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getCreateContestMenu,
  });

  fastify.get('/sport-leagues/:sportLeagueId/events', {
    schema: {
      tags: ['Contest Management'],
      summary: 'List the events of one sport league a contest can be set up on now or soon',
      description:
        'Create contest\'s event list (#3960): the sport league\'s events a contest can be set up on now (READY: the event-level rule opens a setup of the league on it, released, field loaded, not locked) and those that cannot yet but start within 4 weeks (COMING_SOON), soonest first, each with its name, start and the contest types the league\'s setups offer on it by the event-level rule. With them, for an empty list\'s message, the Coming soon window in days and the start of the next event further off (#3977), from the same read. A type can still be waiting on the event\'s games; the Set up page (getCreateContestSetUp) gives the reason. Every office league sees every sport league; the plan\'s sports-leagues cap is createContest\'s refusal, not this list\'s. The list is the same for every office league and is kept per sport league for 30 seconds (the public reads\' lifetime), so it shows a release or a lock within that; over it, per request, on each READY event\'s contest type, the league\'s contests already running it. Commissioner only; answers private, no-cache. An unknown sport league lists nothing. Reads no game, side or score: the templates, their current Season slots, those slots\' events and the events\' field counts, and the league\'s current contests.',
      operationId: 'listContestEvents',
      response: {
        200: schemaRef('ContestEventListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listContestEvents,
  });

  fastify.get('/set-up', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get what a contest can be set up as on one event',
      description:
        'Create contest\'s Set up page for one event (#3960, #4569). Purpose: the choices that decide which form the page shows, as it shows them: the contest types the event\'s sport league offers on it, in the contest types\' own order, each with why none can be set up yet (setUpRefusal, by the checks createContest makes, its bracket, knockout rounds, games, spreads and a budget contest\'s prices asked of this event alone), the league\'s contest already running it (#3460), whether it needs a game chosen, and why its picks cannot be previewed (#4378); each type\'s presets that can be set up now, one of them the default; and each preset\'s starts, with the Season slots a contest from it would cover now (#2020), its label, suggested name, dates, how many teams, golfers or drivers it covers (#3453; their names are listContestOfferingParticipants\', read on the press), the league\'s contests of the type from other presets on its slots (#3468), and the tiers it picks from (tierSet, a count over each set\'s tiers: the repo owner approved it on 2026-12-31, #3260). Returns: the contest types, and the event as the page\'s header shows it with its next slot to start, a draft event too. Create contest sends the chosen preset\'s templateId, the type\'s contestType, the event\'s id and the start\'s startingSlotId, and starts from its suggestedName. What can no longer open is left out. Don\'t use for: which events to choose from (listContestEvents), the values a preset starts the form with (listContestConfigTemplateChoices), or whether the league already runs one offer, for an event page\'s Start button (getContestOfferingAtSlot). Commissioner only. 400 for a missing sportEventId; 404 SPORT_EVENT_NOT_FOUND for an event that does not exist. Loads: the same reads however many templates, slots and contests: the event, the templates, their current Season slots and those slots\' events, the event\'s slots, one read of the event\'s matches as their shape with no game result, for an event that plays matches one read each of who is seated in the covered slots\' games and bracket seats (ids alone), and the league\'s current contests; with a tiered, Clutch Card or budget setup, one read of the event\'s set slots (and of their Season slots and setups when the event has several), one count of their tiers and one of who is placed in them; besides those, the event checks read the set slots, field, bracket seats and rounds they need.',
      operationId: 'getCreateContestSetUp',
      querystring: schemaRef('GetCreateContestSetUpQuery'),
      response: {
        200: schemaRef('CreateContestSetUpResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getCreateContestSetUp,
  });

  fastify.get('/offerings/participants', {
    schema: {
      tags: ['Contest Management'],
      summary: 'List who a contest of an offering covers',
      description:
        'The names behind the count Create contest\'s Set up shows for an offering (#3453), read when a commissioner opens it: every team, golfer or driver a contest on the offering\'s Season slots covers, each once, by name. On an event that plays matches, those playing in the slots\' games or entering one on a bye; on any other, the event\'s field. By the rule CreateContestSetUpStartDto.participantCount counts by, so the two agree. The offering is named by its event and Season slots, as getCreateContestSetUp gave them. Don\'t use for: how many (CreateContestSetUpStartDto.participantCount), one event\'s whole field by name (listEventFieldTeams), or the names before anyone asks for them. Commissioner only. 400 for a missing sportEventId or seasonSlotIds; 404 SPORT_EVENT_NOT_FOUND for an event that does not exist. The same reads however many slots or names: the event, then who is seated, who holds a bracket seat and their names, or the field alone.',
      operationId: 'listContestOfferingParticipants',
      querystring: schemaRef('ListContestOfferingParticipantsQuery'),
      response: {
        200: schemaRef('ContestOfferingParticipantListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listOfferingParticipants,
  });

  fastify.get('/offerings/chosen-game-choices', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get the games a contest played on one chosen game can be set up on',
      description:
        'Purpose: which game to play a contest on, for Create contest\'s game picker once a preset of a contest type played on one chosen game is picked (CreateContestSetUpTypeDto.needsGame; #2050, #4655). Returns: the event\'s games such a contest of the preset can be played on now, the final\'s first, then by lock, in two lists: `games`, the ones to choose from, each with the contest name to suggest on it (#4681), and `usedGames`, the ones the league already has the preset\'s contest on, each with that contest, for which createContest refuses a second; the game to start on, the first of `games`; and, when the league has used every one, why none can be chosen. Detail: a game is offered when its slot is one the preset covers and takes such a contest, its lock is ahead and no period is scored; one with no lock yet is not listed. Another preset\'s contest on a game leaves it free. createContest stays the check. Don\'t use for: whether a contest type needs a game at all. Use getCreateContestSetUp. Whether the league can set up an event page\'s offer. Use getContestOfferingAtSlot. An event\'s schedule. Use getEventSchedule. Loads: the same reads however many games or contests: the template, the event, its games that can take the contest with their sides and no score, its field\'s team names, the Season\'s slots the preset covers, and the league\'s current contests. Commissioner only. 404 SPORT_EVENT_NOT_FOUND or CONTEST_CONFIG_TEMPLATE_NOT_FOUND; 409 SPORT_EVENT_NOT_RELEASED or SPORT_EVENT_FIELD_NOT_LOADED, as createContest; 422 CONTEST_CONFIGURATION_INVALID for a preset no longer offered, CONTEST_SQUARES_GAME_INVALID for one of a contest type not played on one game, CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH for another sport league\'s.',
      operationId: 'getChosenGameChoices',
      querystring: schemaRef('GetChosenGameChoicesQuery'),
      response: {
        200: schemaRef('ChosenGameChoicesResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getChosenGameChoices,
  });

  fastify.get('/offerings/at-slot', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Get the league\'s contest already on a template\'s offering on one Season slot',
      description:
        'Purpose: can this league set up the offer an event page names (one template on one Season slot), for its commissioner on Start, which shows View, the plan\'s limit or Set up (#2693). Returns: the league\'s current contest already on it, its contests of the type from other presets there, and the one reason the league cannot set it up (setUpRefusal, null when it can), by the rules createContest refuses by, the contest it already has first; squares are refused for it only once the league has them on every game of the slot still to lock. The offering is the template\'s starting on the slot, else the one covering it, and a contest is on it when it covers exactly its slots: a whole-playoff contest is not the Super Bowl\'s. Nothing and no refusal when the template has no offering on the slot now. Don\'t use for: everything a contest on an event can be. Use getCreateContestSetUp. Whether the offer\'s event takes contests yet. Use getEventPage. Moving a contest already in Set up to another start. Use listContestStarts. Commissioner only. The same reads however many offerings or contests: the template, its sport league\'s offerings by the event-level step, and for this template\'s offering on the slot alone one read of its event\'s matches without results (#3953, #3960), and the league\'s current contests; for squares the league already runs there also one of the slot\'s games still to lock, by id; with a capped plan also the event and its championship year\'s sports leagues used.',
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

  fastify.get('/contests/:contestId/starts', {
    schema: {
      tags: ['Contest Management'],
      summary: 'List the starts a contest in Set up can move to',
      description:
        'What Change event offers (#3960): each slot of the contest\'s Season its own template\'s contest can start at, by the rule Create contest\'s offerings start from, that setContestCoverage would take: checked by setContestCoverage\'s own checks and nothing else (the event released, its field loaded, the contest\'s window over the new slots still ahead, its rules against the new events such as a budget roster under the event\'s cap or a tiered contest\'s picks per tier, a bracket\'s games, knockout rounds, a week\'s games and spreads, a whole-Season pool valued), less any whose slots the league already runs another contest of the same preset on. Each is labelled and dated as its offering is. The contest\'s own start is marked current while it is still one of them. Empty while its coverage cannot change (open, or a squares contest). Commissioner only. The same reads however many starts: the contest with its coverage, its configuration and template, the league\'s running contests as the duplicate rule reads them, the Season\'s coverable slots, and each check\'s read once for every start, the events\' matches read once as their shape for the bracket and knockout checks and their games counted by the database. Don\'t use for Create contest (getCreateContestSetUp) or an event page\'s Start (getContestOfferingAtSlot).',
      operationId: 'listContestStarts',
      response: {
        200: schemaRef('ContestStartListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listContestStarts,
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
          description: 'CONTEST_NOT_DRAFT — the contest is already open, or past it. CONTEST_EVENT_ALREADY_STARTED — the event\'s start time has passed or it is IN_PROGRESS, COMPLETED or CANCELLED; the draft stays a draft. SPORT_EVENT_NOT_RELEASED — one of its events is still a draft. SPORT_EVENT_FIELD_NOT_LOADED — one of its events has no field loaded yet. CONTEST_FIELD_NOT_DECIDED — it picks from its first slot\'s teams and a game feeding that slot has not finished. CONTEST_PICKS_NOT_TIERED — it picks by tier and its first slot\'s set, of teams or of players, is not built yet or has a tier with nobody in it. CONTEST_EVENT_NOT_PRICED or CONTEST_BUDGET_UNFILLABLE — budget rules the event\'s active field can no longer fill under its salary cap, for example after withdrawals; edit the draft first.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_RULES_CONTEST_TYPE_MISMATCH or CONTEST_BUDGET_FIELD_OUT_OF_RANGE — stored rules that break their contest type\'s checks. CONTEST_TIER_FIELD_OUT_OF_RANGE — its picks per tier or counted scores are more than its tiers allow; edit the draft first.',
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
          description: 'SPORT_EVENT_NOT_RELEASED or SPORT_EVENT_FIELD_NOT_LOADED — an event contests cannot be built on yet. CONTEST_FIRST_GAME_STARTED or CONTEST_SQUARES_GAME_STARTED — its cutoff has passed: the event has started, or the squares game has kicked off. CONTEST_EVENT_HAS_NO_GAMES or CONTEST_EVENT_SPREAD_MISSING — a week that cannot be picked under the pick\'em rules yet. CONTEST_EVENTS_LOCKED — the contest is no longer in Set up (checked again under the contest row lock), or it is a squares contest, whose event came with its game. CONTEST_ALREADY_RUNNING — the league already runs another contest of the same contest type and preset on exactly the new slots (#3460, #3468), checked under the league\'s row lock. CONTEST_SAME_FORMAT_RUNNING — one of the same contest type from another preset runs on them and confirmedSameFormatContestIds does not name it (#3468). CONTEST_BUDGET_SALARY_CAP_MISMATCH, CONTEST_EVENT_NOT_PRICED or CONTEST_BUDGET_UNFILLABLE — budget rules the new events cannot fill. CONTEST_SEASON_TEAMS_NOT_VALUED — a whole-Season tiered or budget contest whose first covered slot\'s set does not give every Season team a tier or a price, or gives one to a team that is not one of the Season\'s (#3075); the league\'s offerings leave such a contest out.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_EVENTS_LEAGUE_MISMATCH — an event from another sport league. CONTEST_EVENTS_SEASON_MISMATCH — an event of another Season than the contest\'s, fixed at creation. CONTEST_COVERAGE_NO_LISTED_SLOT, CONTEST_COVERAGE_SLOT_NOT_CHOSEN or CONTEST_COVERAGE_SLOT_NOT_COVERABLE — the events and starting slot do not give the template a slot to cover, as at create. CONTEST_DRAW_SINGLE_EVENT, CONTEST_BRACKET_SINGLE_EVENT, CONTEST_SQUARES_SINGLE_EVENT or CONTEST_CLUTCH_CARD_SINGLE_EVENT — a one-event contest given more. CONTEST_TIER_FIELD_OUT_OF_RANGE — the rules do not fit the new event.',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.setContestCoverage,
  });

  fastify.post('/contests/:contestId/entry-reminders', {
    schema: {
      tags: ['Contest Management'],
      summary: 'Send a contest\'s entry reminder by hand',
      description:
        'Purpose: a commissioner emails the members of teams that have not entered the contest yet, once (decided 2026-12-29, #4109). It sends the entry reminder email, with a line saying a commissioner sent it, to the people that reminder would tell for the slot whose entries close next: one email to a person however many teams they own. Returns: the send\'s id and how many people it was queued for at the press. The email goes in a background job, which works out who is left again as it runs, so someone who enters in between gets nothing, and a member who turned contest updates off is counted but not emailed. Don\'t use for: the automatic reminders before entries close, which go by themselves, or anything that repeats: each press is one email, and the next waits the hours the platform sets (`manualEntryReminderWaitHours`). Whether a press is allowed now is the contest\'s `entryReminder` on `getContest`, by the same rule. The reminder sent by hand and the automatic ones are two plan features, so a plan can have this one alone. Commissioner only.',
      operationId: 'sendContestEntryReminder',
      response: {
        200: schemaRef('SendContestEntryReminderResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: {
          ...schemaRef('ErrorEnvelope'),
          description: 'PLAN_FEATURE_NOT_INCLUDED, its `details` a `PlanFeatureRefusalDetails` naming EMAIL_CONTEST_ENTRY_REMINDER_SEND: the league\'s plan leaves the reminder sent by hand out (root admins too). Also the league access refusals.',
        },
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_FOUND.',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_ENTRY_REMINDER_ENTRIES_CLOSED: the contest takes no entries now. CONTEST_ENTRY_REMINDER_SENT_RECENTLY: one was sent for the slot already, and its wait has not passed (`entryReminder.availableAgainAt`). CONTEST_ENTRY_REMINDER_NOBODY_LEFT: every member has entered. None writes anything or emails anyone.',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.sendContestEntryReminder,
  });
}

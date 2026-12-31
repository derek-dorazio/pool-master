/**
 * A new league's setup guide (#2705): the steps a commissioner takes after creating a league,
 * shown on League Home until every step is done or a commissioner dismisses it. The one place the
 * guide is worked out; the web shows what this answers.
 *
 * Invite members is done once a member beyond the first joined, an email invitation was sent or a
 * join link was made (a link nobody has shared yet still counts). Choose favorite sports (#2709)
 * is done once the league has a favorite sport league. Choose championships (#2667) is done once a
 * commissioner saved the championship and cups switches, either way. Review settings is done once a
 * commissioner confirmed them. Set up a contest is done once the league has any contest, a Set up
 * draft included, so the abandoned-draft sweep deleting that draft makes it not done again. Both
 * timestamps are league-wide: with two commissioners, one dismissing hides the guide for both.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, LeagueSetupFacts, LeagueSetupGuideRepository } from '@poolmaster/shared/db';
import { isActiveLeague, LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { LeagueNotFoundError, LeagueOperationError } from './service';
import { isLeagueReadOnly } from './league-read-only';

export interface LeagueSetupGuideStep {
  step: LeagueSetupStep;
  isDone: boolean;
  doneBy: LeagueSetupStepDoneBy | null;
}

export interface LeagueSetupGuide {
  isShown: boolean;
  steps: LeagueSetupGuideStep[];
}

/** What the guide is worked out from: the league's own facts, and whether it has a contest yet, a Set up draft included. */
type SetupGuideFacts = LeagueSetupFacts & { hasContest: boolean };

export interface LeagueSetupGuideServiceDeps {
  guides: LeagueSetupGuideRepository;
  contests: Pick<ContestRepository, 'hasAnyInLeague'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

const NOT_DONE = { isDone: false, doneBy: null } as const;

function inviteStep(facts: SetupGuideFacts): LeagueSetupGuideStep {
  const step = LeagueSetupStep.INVITE_MEMBERS;
  if (facts.hasMemberBeyondFirst) return { step, isDone: true, doneBy: LeagueSetupStepDoneBy.MEMBERS_JOINED };
  if (facts.hasEmailInvitation) return { step, isDone: true, doneBy: LeagueSetupStepDoneBy.EMAILS_INVITED };
  if (facts.hasJoinLink) return { step, isDone: true, doneBy: LeagueSetupStepDoneBy.JOIN_LINK_READY };
  return { step, ...NOT_DONE };
}

function favoritesStep(facts: SetupGuideFacts): LeagueSetupGuideStep {
  const step = LeagueSetupStep.CHOOSE_FAVORITES;
  return facts.hasFavorite
    ? { step, isDone: true, doneBy: LeagueSetupStepDoneBy.FAVORITES_CHOSEN }
    : { step, ...NOT_DONE };
}

function championshipsStep(facts: SetupGuideFacts): LeagueSetupGuideStep {
  const step = LeagueSetupStep.CHOOSE_CHAMPIONSHIPS;
  return facts.championshipsChosenAt
    ? { step, isDone: true, doneBy: LeagueSetupStepDoneBy.CHAMPIONSHIPS_CHOSEN }
    : { step, ...NOT_DONE };
}

function settingsStep(facts: SetupGuideFacts): LeagueSetupGuideStep {
  const step = LeagueSetupStep.REVIEW_SETTINGS;
  return facts.settingsReviewedAt
    ? { step, isDone: true, doneBy: LeagueSetupStepDoneBy.SETTINGS_CONFIRMED }
    : { step, ...NOT_DONE };
}

function contestStep(facts: SetupGuideFacts): LeagueSetupGuideStep {
  const step = LeagueSetupStep.CREATE_CONTEST;
  return facts.hasContest
    ? { step, isDone: true, doneBy: LeagueSetupStepDoneBy.CONTEST_SET_UP }
    : { step, ...NOT_DONE };
}

/** The guide from the league's facts: its steps in the order it lists them, and whether it shows. */
function workOutSetupGuide(facts: SetupGuideFacts): LeagueSetupGuide {
  const steps = [inviteStep(facts), favoritesStep(facts), championshipsStep(facts), settingsStep(facts), contestStep(facts)];
  const isShown = isActiveLeague(facts) && facts.dismissedAt === null && steps.some((step) => !step.isDone);
  return { isShown, steps };
}

/** Owns a league's setup guide. */
export class LeagueSetupGuideService {
  private readonly now: Clock;

  constructor(private readonly deps: LeagueSetupGuideServiceDeps) {
    this.now = deps.now;
  }

  /**
   * Which setup steps a commissioner has done and has left, and whether League Home still shows the
   * guide.
   */
  async read(leagueId: string): Promise<LeagueSetupGuide> {
    return workOutSetupGuide(await this.factsOf(leagueId));
  }

  /** A commissioner confirmed the league's settings; written once. */
  async confirmSettings(leagueId: string): Promise<LeagueSetupGuide> {
    await this.requireWritable(leagueId);
    await this.deps.guides.markSettingsReviewed(leagueId, this.now());
    this.deps.logger?.info({ action: 'league.setupGuide.settingsConfirmed', data: { leagueId } }, 'Confirmed league settings in the setup guide');
    return this.read(leagueId);
  }

  /** A commissioner dismissed the guide; written once, and nothing reopens it. */
  async dismiss(leagueId: string): Promise<LeagueSetupGuide> {
    await this.requireWritable(leagueId);
    await this.deps.guides.markDismissed(leagueId, this.now());
    this.deps.logger?.info({ action: 'league.setupGuide.dismissed', data: { leagueId } }, 'Dismissed the league setup guide');
    return this.read(leagueId);
  }

  private async factsOf(leagueId: string): Promise<SetupGuideFacts> {
    const [facts, hasContest] = await Promise.all([this.deps.guides.readFacts(leagueId), this.deps.contests.hasAnyInLeague(leagueId)]);
    if (!facts) throw new LeagueNotFoundError(leagueId);
    return { ...facts, hasContest };
  }

  /** Refuses a missing or inactive league. The league's own facts say which; its contests are not asked. */
  private async requireWritable(leagueId: string): Promise<void> {
    const facts = await this.deps.guides.readFacts(leagueId);
    if (!facts) throw new LeagueNotFoundError(leagueId);
    if (isLeagueReadOnly(facts)) {
      this.deps.logger?.warn({ action: 'league.setupGuide.inactive', data: { leagueId } }, 'Refused a setup guide change on an inactive league');
      throw new LeagueOperationError('Inactive leagues are read-only outside lifecycle actions', 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE');
    }
  }
}

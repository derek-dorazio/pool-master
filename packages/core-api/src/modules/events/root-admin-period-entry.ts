/**
 * RootAdminPeriodEntry — a root admin's score at the end of a period (#772, #2476). On a test event
 * it is the admin's own result path, as it always was. On a synced event it is the one-off
 * remediation domain-model-concepts §4 *Not in the model* allows, for a game whose feed sends its periods late or not at all (the
 * NFL's sends quarters only at the final whistle): the score is written as on a test event, and
 * the Game's periods are then taken over from the feed (`holdGamePeriodsForRootAdmin`), so the
 * scores sync leaves them as the admin enters them until the waived PERIOD_SCORES_DISAGREE finding
 * it leaves is reopened or resolved. The final score is still the feed's.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, SportEventRoundMatchGameRepository } from '@poolmaster/shared/db';
import { gameNumbered, isAtPlace, type MatchPlace, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { MatchResultService, PeriodScoreInput } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';

export interface RootAdminPeriodEntryDeps {
  sportEvents: Pick<SportEventRepository, 'isTestEvent' | 'findById'>;
  results: Pick<MatchResultService, 'recordPeriodScore'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsOfGame'>;
  findings: Pick<ProviderSyncFindingService, 'holdGamePeriodsForRootAdmin'>;
  logger?: FastifyBaseLogger;
}

export class RootAdminPeriodEntry {
  constructor(private readonly deps: RootAdminPeriodEntryDeps) {}

  /**
   * Saves the score at the end of one period as `recordPeriodScore` does, with its refusals; on a
   * synced event the Game's periods are then the admin's (see the file comment). 404
   * EVENT_NOT_FOUND for no such event. Returns the bracket.
   */
  async record(sportEventId: string, place: MatchPlace, periodNumber: number, input: PeriodScoreInput, userId: string): Promise<SportEventRoundMatch[]> {
    const isTest = await this.deps.sportEvents.isTestEvent(sportEventId);
    if (isTest === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    const matches = await this.deps.results.recordPeriodScore(sportEventId, place, periodNumber, input);
    if (isTest) return matches;
    const match = matches.find((candidate) => isAtPlace(candidate, place));
    const game = match === undefined ? null : gameNumbered(match, 1);
    const [event, mappings] = await Promise.all([
      this.deps.sportEvents.findById(sportEventId),
      game === null ? Promise.resolve([]) : this.deps.games.findProviderIdsOfGame(game.id),
    ]);
    if (event === null || mappings.length === 0) {
      // The feed has not linked the Game yet: nothing of the feed's reaches it until it does.
      this.deps.logger?.warn({ sportEventId, ...place, periodNumber }, 'A root admin entered a period score on a synced Game the feed has not linked yet; the feed\'s periods take over once it does');
      return matches;
    }
    await this.deps.findings.holdGamePeriodsForRootAdmin({ sportLeagueId: event.sportLeagueId, sportEventId, mappings, userId });
    this.deps.logger?.info({ sportEventId, ...place, periodNumber }, 'A root admin entered a period score on a synced Game; the feed leaves its periods to the admin');
    return matches;
  }
}

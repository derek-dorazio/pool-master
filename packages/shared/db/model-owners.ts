/**
 * Which owner each table belongs to (#3975): the one module that loads and writes it. The API holds
 * this table to the model (`packages/core-api/src/composition/model-owners.ts`: every model once,
 * no key that is no model) and builds each owner's database client from it.
 *
 * It is here, beside the ports, because the contract reads its keys too: a list row that loads
 * from another table names that table (`ModelName`, `dto/summary-detail.ts`), and the DTOs cannot
 * see the database client's types. The table is a type: nothing reads it while the app runs. It
 * has no second column, no "shared" value and no catch-all owner.
 *
 * Don't use for: deciding who may call a port. No table says that; a port's owner is where it is
 * built (`composition/owners.ts`), and what is not handed out cannot be held.
 */

/**
 * The owners. Each is a module of the API (`src/modules/<name>`) except `jobQueue`, which is
 * infrastructure with no business owner: the queued jobs the runner claims.
 */
export type Owner =
  | 'adminOverrides'
  | 'auth'
  | 'billing'
  | 'championship'
  | 'contests'
  | 'cups'
  | 'email'
  | 'eventPages'
  | 'events'
  | 'ingestion'
  | 'jobQueue'
  | 'leagues'
  | 'participants'
  | 'platform'
  | 'playerScores'
  | 'profiles'
  | 'sportCatalog'
  | 'squads'
  | 'users';

/** One owner per model. A new model is added here; the API refuses to compile until it is. */
export interface ModelOwners {
  // A person's account, and the links and sessions that sign them in.
  User: 'users';
  RefreshToken: 'auth';
  PasswordResetToken: 'auth';
  EmailChangeUndoToken: 'auth';

  // A pool league, who is in it, and its teams.
  League: 'leagues';
  LeaguePlanChange: 'leagues';
  LeaguePlanRenewalChange: 'leagues';
  LeagueMembership: 'leagues';
  LeagueFavoriteSportLeague: 'leagues';
  LeagueInvitation: 'leagues';
  Squad: 'squads';
  SquadMembership: 'squads';
  SquadOwnerInvitation: 'squads';

  // What a league paid for.
  LeaguePayment: 'billing';
  LeaguePaymentGrant: 'billing';
  ContestExpansion: 'billing';

  // System email: each message, what it was about (so it is sent once), and who is not emailed.
  EmailMessage: 'email';
  EmailSubjectLeagueInvitationCode: 'email';
  EmailSubjectLeagueInvitation: 'email';
  EmailSubjectOwnerInvitationCode: 'email';
  EmailSubjectOwnerInvitation: 'email';
  EmailSubjectPasswordResetToken: 'email';
  EmailSubjectEmailChangeUndoToken: 'email';
  EmailSubjectLeagueYear: 'email';
  EmailSubjectContest: 'email';
  EmailSubjectContestEvent: 'email';
  EmailSubjectContestEntriesLimit: 'email';
  EmailSubjectContestResettle: 'email';
  EmailSubjectSlotResettle: 'email';
  EmailSubjectEntry: 'email';
  EmailSubjectEntrySubmission: 'email';
  EmailSubjectContestRound: 'email';
  EmailSubjectContestEventRescheduled: 'email';
  EmailSubjectContestLockMoved: 'email';
  EmailSubjectContestEventStart: 'email';
  EmailSubjectContestTiebreakerGame: 'email';
  EmailSubjectContestSlotCountdown: 'email';
  EmailSubjectContestEventCountdown: 'email';
  EmailSubjectContestSlot: 'email';
  EmailSubjectContestEntryReminderSend: 'email';
  EmailSubjectLeagueSlotSet: 'email';
  EmailSubjectLeagueDay: 'email';
  EmailSubjectLeagueMembership: 'email';
  EmailSubjectLeaguePlanRenewal: 'email';
  EmailSubjectEventCountdown: 'email';
  EmailSuppression: 'email';
  EmailOptOut: 'email';

  // A sport, a sport league, what the league plays (its definitions), and each Season of it.
  Sport: 'sportCatalog';
  SportLeague: 'sportCatalog';
  SportLeagueSyncProvider: 'sportCatalog';
  SportLeagueProviderMapping: 'sportCatalog';
  SportLeagueProviderMappingScoredFormat: 'sportCatalog';
  SportLeagueProviderSessionTypeMapping: 'sportCatalog';
  SportLeaguePosition: 'sportCatalog';
  SportLeagueConference: 'sportCatalog';
  SportLeagueConferenceDivision: 'sportCatalog';
  SportLeaguePhase: 'sportCatalog';
  SportLeagueCompetition: 'sportCatalog';
  SportLeagueCompetitionSeedGroup: 'sportCatalog';
  SportLeagueCompetitionSlot: 'sportCatalog';
  SportLeagueCompetitionSlotBracketSeat: 'sportCatalog';
  SportLeagueCompetitionPlayInLink: 'sportCatalog';
  SportLeagueSeason: 'sportCatalog';
  SportLeagueSeasonProviderMapping: 'sportCatalog';
  SportLeagueSeasonPhase: 'sportCatalog';
  SportLeagueSeasonCompetition: 'sportCatalog';
  SportLeagueSeasonCompetitionSeedGroup: 'sportCatalog';
  SportLeagueSeasonCompetitionSlot: 'sportCatalog';
  SportLeagueSeasonCompetitionSlotProviderMapping: 'sportCatalog';
  SportLeagueSeasonCompetitionSlotGameProviderMapping: 'sportCatalog';
  SportLeagueSeasonCompetitionSlotBracketSeat: 'sportCatalog';
  SportLeagueSeasonCompetitionPlayInLink: 'sportCatalog';
  SportLeagueSeasonTeam: 'sportCatalog';

  // A sport league's competitors and each Season's rosters.
  SportLeagueParticipant: 'participants';
  SportLeagueParticipantProviderMapping: 'participants';
  SportLeagueSeasonTeamRosterPlayer: 'participants';

  // A sport event: its field, rounds, matches, Games and results, its tiers and prices, and the
  // week's poll its sync stores.
  SportEvent: 'events';
  SportEventProviderMapping: 'events';
  SportEventSlot: 'events';
  SportEventParticipant: 'events';
  SportEventParticipantStanding: 'events';
  SportEventRound: 'events';
  SportEventRoundMatch: 'events';
  SportEventRoundMatchSide: 'events';
  SportEventRoundMatchGame: 'events';
  SportEventRoundMatchGameProviderMapping: 'events';
  SportEventRoundMatchGamePlayerStat: 'events';
  SportEventRoundMatchGameSideResult: 'events';
  SportEventRoundMatchGameSideResultPeriodScore: 'events';
  SportEventSlotTier: 'events';
  SportEventSlotParticipantValuation: 'events';
  SportLeagueSeasonCompetitionSlotPollRank: 'events';

  // A player's composite score in a Game.
  SportEventRoundMatchGamePlayerScore: 'playerScores';

  // The platform's profiles: how fields are tiered and priced, how points, locks, ratings and scores work.
  PlatformTierProfile: 'profiles';
  PlatformTierProfileSource: 'profiles';
  PlatformTierProfileRange: 'profiles';
  PlatformPricingProfile: 'profiles';
  PlatformPricingProfileSource: 'profiles';
  PlatformPointsProfile: 'profiles';
  PlatformPointsProfilePlace: 'profiles';
  PlatformChampionshipProfile: 'profiles';
  PlatformLockProfile: 'profiles';
  PlatformRatingProfile: 'profiles';
  PlatformScoringProfile: 'profiles';
  PlatformScoringProfileWeight: 'profiles';

  // A contest's rules and scoring, and the setups (templates) a contest starts from. One owner with
  // the contest (#3975 ruling, #4020): a rules or scoring row hangs from either a template or a
  // contest's configuration, and each is always written with them, all or none. The contest
  // management module owns no table; its services are built from this owner's readers and writers.
  ContestConfiguration: 'contests';
  ContestConfigTemplate: 'contests';
  ContestConfigTemplateSlot: 'contests';
  ContestRulesConfiguration: 'contests';
  ContestRulesTierPicks: 'contests';
  ContestRulesBudgetPick: 'contests';
  ContestRulesRandomDraw: 'contests';
  ContestRulesPickEm: 'contests';
  ContestRulesSurvivor: 'contests';
  ContestRulesSquares: 'contests';
  ContestScoringConfiguration: 'contests';
  ContestScoringStrokesToPar: 'contests';
  ContestScoringFinishPoints: 'contests';
  ContestScoringFinishPlacePoints: 'contests';
  ContestScoringGamePoints: 'contests';
  ContestScoringTiebreaker: 'contests';

  // A contest, the slots it covers, its entries, their picks and their standings.
  Contest: 'contests';
  ContestSeasonSlot: 'contests';
  ContestEntry: 'contests';
  ContestEntryStandingsEmailPosition: 'contests';
  ContestEntrySlot: 'contests';
  ContestEntryRoundMatchPrediction: 'contests';
  ContestEntryStanding: 'contests';
  ContestEntrySlotStanding: 'contests';
  ContestEntryBracketStanding: 'contests';
  ContestEntrySurvivorStanding: 'contests';
  ContestEntrySlotSurvivorStanding: 'contests';
  ContestEntryPick: 'contests';
  ContestEntryPickResult: 'contests';
  ContestEntrySeasonTeamPick: 'contests';
  ContestEntrySeasonTeamPickResult: 'contests';
  ContestDraw: 'contests';
  ContestEntryReminderSend: 'contests';
  ContestSquaresGame: 'contests';
  ContestEntrySquare: 'contests';
  ContestSquaresDraw: 'contests';
  ContestSquaresWinner: 'contests';

  // Cups, and the league championship they and contests feed.
  SportLeagueCupDefinition: 'cups';
  SportLeagueCupDefinitionSlot: 'cups';
  SportLeagueCupDefinitionContestType: 'cups';
  Cup: 'cups';
  CupStanding: 'cups';
  CupContest: 'cups';
  CupStandingContest: 'cups';
  ContestSquadFinish: 'championship';
  ChampionshipYear: 'championship';
  LeagueChampionshipYear: 'championship';
  LeagueChampionshipYearStanding: 'championship';
  LeagueChampionshipYearContest: 'championship';
  LeagueChampionshipYearContestTrophySlot: 'championship';
  LeagueChampionshipYearContestFinish: 'championship';

  // Public event pages and what each offers.
  EventPage: 'eventPages';
  EventPageOffer: 'eventPages';

  // Data providers: their settings, what a provider's own codes mean for a league, the documents
  // loaded, and each sync's run and findings.
  Provider: 'ingestion';
  ProviderLeague: 'ingestion';
  ProviderLeagueSyncExpectation: 'ingestion';
  ProviderDocument: 'ingestion';
  ProviderSyncRun: 'ingestion';
  ProviderSyncFinding: 'ingestion';
  SportLeaguePositionProviderMapping: 'ingestion';
  SportLeagueConferenceProviderMapping: 'ingestion';
  SportLeagueConferenceDivisionProviderMapping: 'ingestion';
  SportLeagueCompetitionSeedGroupProviderMapping: 'ingestion';
  SportLeagueCompetitionSlotProviderMapping: 'ingestion';

  // A root admin's entry over a fed value.
  AdminOverride: 'adminOverrides';

  // Platform runtime settings and the log of their changes.
  PlatformRuntimeConfig: 'platform';
  PlatformRuntimeConfigHistory: 'platform';

  // Infrastructure: the job queue.
  BackgroundJob: 'jobQueue';
}

/** A model's name: what a list row that loads from another table names (`dto/summary-detail.ts`). */
export type ModelName = keyof ModelOwners;

/**
 * Which owner each table belongs to (#3975): the one module that loads and writes it. Everything
 * else asks that owner's named reads and writes (`composition/owners.ts`), and an adapter built
 * for one owner cannot query another owner's table: its client (`ClientFor`) has no delegate for it.
 *
 * Every model has exactly one owner, for writes and reads alike, and a new model with no owner is a
 * compile error (`EveryModelOnce`). The table is a type: nothing reads it while the app runs. This is a table about the model, not a list of excuses: it
 * has no second column, no "shared" value and no catch-all owner.
 *
 * Don't use for: deciding who may call a port. No table says that; a port's owner is where it is
 * built (`composition/owners.ts`), and what is not handed out cannot be held.
 */
import type { Prisma } from '@prisma/client';
import type { OwnedClient } from '../core/repository-client';

/**
 * The owners. Each is a module of the API (`src/modules/<name>`) except `jobQueue`, which is
 * infrastructure with no business owner: the queued jobs the runner claims.
 */
export type Owner =
  | 'adminOverrides'
  | 'auth'
  | 'billing'
  | 'championship'
  | 'contestManagement'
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

/**
 * Holds the table to the model: a model with no owner, an owner that is not one of `Owner`, and a
 * key that is no model (one renamed or deleted) each fail to compile.
 */
type EveryModelOnce<Table extends Record<Prisma.ModelName, Owner> & Record<Exclude<keyof Table, Prisma.ModelName>, never>> = Table;

type ModelOwners = EveryModelOnce<{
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

  // A contest's rules and scoring, and the setups (templates) a contest starts from.
  ContestConfiguration: 'contestManagement';
  ContestConfigTemplate: 'contestManagement';
  ContestConfigTemplateSlot: 'contestManagement';
  ContestRulesConfiguration: 'contestManagement';
  ContestRulesTierPicks: 'contestManagement';
  ContestRulesBudgetPick: 'contestManagement';
  ContestRulesRandomDraw: 'contestManagement';
  ContestRulesPickEm: 'contestManagement';
  ContestRulesSurvivor: 'contestManagement';
  ContestRulesSquares: 'contestManagement';
  ContestScoringConfiguration: 'contestManagement';
  ContestScoringStrokesToPar: 'contestManagement';
  ContestScoringFinishPoints: 'contestManagement';
  ContestScoringFinishPlacePoints: 'contestManagement';
  ContestScoringGamePoints: 'contestManagement';
  ContestScoringTiebreaker: 'contestManagement';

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
  ContestEntrySeasonTeamPick: 'contests';
  ContestDraw: 'contests';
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
}>;

/** The models `owner` owns, by `ModelOwners`. */
type ModelsOf<O extends Owner> = { [Model in Prisma.ModelName]: ModelOwners[Model] extends O ? Model : never }[Prisma.ModelName];

/**
 * The database client an adapter of `owner` holds: the repository client with the delegates of
 * that owner's models and no other, on the client and on the transaction client alike. A query on
 * another owner's table (`this.prisma.contest` in an events adapter) does not compile; that fact is
 * asked of its owner by id, and the two answers are joined in the service.
 *
 * The app's full client is assignable to it with no cast, so the composition root passes the one
 * client to every owner's builder.
 *
 * Don't use for: stopping what reaches another owner's table through a relation of an owned
 * model. Prisma's types still allow a nested `select`, `include` or `_count`, a nested write
 * (`data: { relation: { update } }`) and a relation call (`findUnique(…).relation()`); those are
 * held by the port's return type (other owners' ids, never their rows) and by review. Nor does it
 * stop an adapter still built on the whole `RepositoryClient` from querying this owner's tables.
 */
export type ClientFor<O extends Owner> = OwnedClient<ModelsOf<O>>;

import { z } from 'zod';
import { ContestTiebreakerDtoSchema } from './contest-tiebreaker.dto';
import {
  BracketScoringDtoSchema,
  ContestScoringBoundsDtoSchema,
  PickEmScoringDtoSchema,
  RosterScoringDtoSchema,
  SquaresScoringDtoSchema,
  SurvivorScoringDtoSchema,
} from './contest-scoring.dto';
import { HomeAwayDtoSchema, SlotPeriodsDtoSchema } from './bracket.dto';
import { registerSchema } from './schema-registry';
import { TieredRosterChoiceDtoSchema } from './events.dto';
import { EVENT_NAME_FIELDS } from './common.dto';
import { YearSportLeagueUsageDtoSchema } from './plans.dto';
import {
  BracketContestRulesSchema,
  BudgetContestRulesSchema,
  ContestEventGroup,
  ContestOpeningReason,
  ContestRulesEditRequestSchema,
  ContestRulesRequestSchema,
  ContestStatus,
  ContestFormat,
  extendRules,
  GolfCategoryKey,
  GolfCutRuleType,
  LeagueOfferRefusal,
  LeaguePhase,
  MatchFormat,
  RandomDrawContestRulesSchema,
  PickEmContestRulesSchema,
  PickPreviewRefusal,
  ContestType,
  SlotKind,
  Sport,
  SurvivorContestRulesSchema,
  SquaresContestRulesSchema,
  TemplateCoverageMode,
  ClutchCardContestRulesSchema,
  TieredContestRulesSchema,
  MaxEntriesPerSquadSchema,
} from '@poolmaster/shared/domain';
import { CONTEST_TEMPLATE_SORT_ORDER_MAX } from '../domain/contest-management-types';
import { NOTE_MAX_LENGTH } from '../domain/text-lengths';

const contestTypeValues = Object.values(ContestType) as [ContestType, ...ContestType[]];
const contestFormatValues = Object.values(ContestFormat) as [
  ContestFormat,
  ...ContestFormat[],
];

const nullablePositiveIntSchema = z
  .number()
  .int()
  .min(1)
  .nullable()
  .describe('Maximum entries a team may make. Null means unlimited.');

export const GolfFixedCutRuleSchema = z.object({
  type: z.enum([GolfCutRuleType.FIXED_SCORE]),
  fixedScore: z.number().int().min(0).describe('Fallback score assigned when a golfer misses the cut.'),
}).describe('Golf cut rule for first-pass contests.');
export type GolfFixedCutRuleDto = z.infer<typeof GolfFixedCutRuleSchema>;

export const GolfContestTierSchema = z.object({
  tierKey: z.string().min(1).describe('Stable tier key such as A, B, or C.'),
  label: z.string().min(1).describe('Commissioner-facing tier label.'),
  pickCount: z.number().int().min(1).describe('How many golfers must be picked from the tier.'),
  startPosition: z.number().int().min(1).describe('Starting resolved rank/odds position for the tier.'),
  endPosition: z.number().int().min(1).nullable().describe('Ending resolved rank/odds position for the tier. Null means remainder of field.'),
}).describe('Tier definition for a golf tiered contest.');
export type GolfContestTierDto = z.infer<typeof GolfContestTierSchema>;

export const GolfCategoryDefinitionSchema = z.object({
  categoryKey: z.enum([
    GolfCategoryKey.SENIOR,
    GolfCategoryKey.ROOKIE,
    GolfCategoryKey.PREVIOUS_WINNER,
    GolfCategoryKey.US_PLAYER,
    GolfCategoryKey.INTERNATIONAL_PLAYER,
  ]),
  label: z.string().min(1).describe('Commissioner-facing category label.'),
  pickCount: z.number().int().min(1).describe('How many golfers must be picked for the category.'),
}).describe('Category slot definition for a golf category-picks contest.');
export type GolfCategoryDefinitionDto = z.infer<typeof GolfCategoryDefinitionSchema>;

/**
 * The rules a commissioner sends when creating a contest or changing its rules, and a template
 * presets (#93): one shape per contest type, whose `contestType` must match the contest's. A
 * budget contest's salary cap is not part of it: the contest takes its event's.
 */
export const ContestConfigurationRequestSchema = ContestRulesRequestSchema.describe('Contest rules and entries-per-team limit, one shape per contest type. `contestType` must match the contest\'s.');
export type ContestConfigurationRequest = z.infer<
  typeof ContestConfigurationRequestSchema
>;

/**
 * A Set up contest's edit (#2626): its rules and, when sent, its new name, written in one request
 * under the one status check, so a rename can never land without the rules or the other way round.
 */
export const UpdateContestConfigurationRequestSchema = ContestRulesEditRequestSchema.describe('Contest rules, entries-per-team limit and, optionally, a new contest name, one shape per contest type. `contestType` must match the contest\'s.');
export type UpdateContestConfigurationRequest = z.infer<typeof UpdateContestConfigurationRequestSchema>;

/** Error code for budget rules on an event whose field was never priced (#93). */
export const CONTEST_EVENT_NOT_PRICED = 'CONTEST_EVENT_NOT_PRICED';

/** Error code for a whole-Season tiered or budget contest whose Season teams are not all valued in its first covered slot's set (#3075). */
export const CONTEST_SEASON_TEAMS_NOT_VALUED = 'CONTEST_SEASON_TEAMS_NOT_VALUED';

/**
 * Error code for budget rules nobody could enter (#93): the event's cheapest roster of that size
 * costs more than its salary cap, or the event has fewer priced golfers than the roster holds.
 */
export const CONTEST_BUDGET_UNFILLABLE = 'CONTEST_BUDGET_UNFILLABLE';

/** Error code for budget rules counting more scores than the roster holds (#93). */
export const CONTEST_BUDGET_FIELD_OUT_OF_RANGE = 'CONTEST_BUDGET_FIELD_OUT_OF_RANGE';

/** Error code for random-draw rules counting more scores than the draw deals an entry (#601). */
export const CONTEST_DRAW_FIELD_OUT_OF_RANGE = 'CONTEST_DRAW_FIELD_OUT_OF_RANGE';

/**
 * Error code for a contest created from a sport league's own template for an event of another
 * league (#624): a league's preset is offered only for that league's events.
 */
export const CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH = 'CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH';

/** Error code for rules of another contest type than the contest's (#93). */
export const CONTEST_RULES_CONTEST_TYPE_MISMATCH = 'CONTEST_RULES_CONTEST_TYPE_MISMATCH';

/** Error code for a scoring definition the event's sport does not offer (#622). */
export const CONTEST_SCORING_DEFINITION_NOT_ALLOWED = 'CONTEST_SCORING_DEFINITION_NOT_ALLOWED';

/** Error code for a pick'em pool against the spread in a sport whose pools have no spread (#792): soccer. */
export const CONTEST_SPREAD_NOT_OFFERED = 'CONTEST_SPREAD_NOT_OFFERED';

/**
 * Error code for a ranked pick'em top N the contest's league cannot take (#2165): its feed sends no
 * weekly poll, or the poll ranks fewer teams.
 */
export const PICK_EM_RANKED_TOP_N_UNAVAILABLE = 'PICK_EM_RANKED_TOP_N_UNAVAILABLE';

/**
 * Error code for a configuration edit on a contest that is no longer DRAFT (#117). Opening a
 * contest to its league locks its configuration for good: members enter against those rules.
 */
export const CONTEST_CONFIGURATION_LOCKED = 'CONTEST_CONFIGURATION_LOCKED';

/** Error code for opening a contest that is not DRAFT (#117): it is already open, or past it. */
export const CONTEST_NOT_DRAFT = 'CONTEST_NOT_DRAFT';

/**
 * Error code for opening a contest whose event has already started (#117): its start time has
 * passed, or its status is IN_PROGRESS or later. The draft stays a draft; delete it instead.
 */
export const CONTEST_EVENT_ALREADY_STARTED = 'CONTEST_EVENT_ALREADY_STARTED';

/**
 * Error code for a contest event list mixing sport leagues (#713): every event of a contest is
 * from one sport league, so one set of rules and one scoring definition fit them all.
 */
export const CONTEST_EVENTS_LEAGUE_MISMATCH = 'CONTEST_EVENTS_LEAGUE_MISMATCH';

/**
 * Error code for giving a contest an event of another Season (#2014): a contest's Season is fixed
 * at creation, so its events change only inside it.
 */
export const CONTEST_EVENTS_SEASON_MISMATCH = 'CONTEST_EVENTS_SEASON_MISMATCH';

/** Error code for a new contest on an event holding none of the slots its template lists (#2014). */
export const CONTEST_COVERAGE_NO_LISTED_SLOT = 'CONTEST_COVERAGE_NO_LISTED_SLOT';

/**
 * Error code for a one-slot contest on an event holding several of its template's slots with no
 * starting slot chosen (#2014): name the slot it covers.
 */
export const CONTEST_COVERAGE_SLOT_NOT_CHOSEN = 'CONTEST_COVERAGE_SLOT_NOT_CHOSEN';

/** Error code for a starting slot that is not one of the event's slots the template lists (#2014). */
export const CONTEST_COVERAGE_SLOT_NOT_COVERABLE = 'CONTEST_COVERAGE_SLOT_NOT_COVERABLE';

/**
 * Error code for changing a contest's event or starting slot once it has left Set up (#2014):
 * its coverage is fixed from the moment it opens.
 */
export const CONTEST_EVENTS_LOCKED = 'CONTEST_EVENTS_LOCKED';

/**
 * Error code for a contest the league already runs (#3460, #3468): another of the same contest type
 * and preset on exactly the same Season slots (a squares contest, on the same Game). A league runs
 * one contest per format and preset on them; a true second is run in another league.
 */
export const CONTEST_ALREADY_RUNNING = 'CONTEST_ALREADY_RUNNING';

/**
 * Error code for a contest of the same contest type from another preset on the same slots that the
 * commissioner has not confirmed (#3468): the start's sameFormatRunning names them, and the
 * request's confirmedSameFormatContestIds confirms them.
 */
export const CONTEST_SAME_FORMAT_RUNNING = 'CONTEST_SAME_FORMAT_RUNNING';

/** Error code for a random-draw contest given more than one event: the draw deals one field (#713). */
export const CONTEST_DRAW_SINGLE_EVENT = 'CONTEST_DRAW_SINGLE_EVENT';

/**
 * Error code for a budget contest whose events were priced against different salary caps
 * (#713): the contest's rules carry one cap.
 */
export const CONTEST_BUDGET_SALARY_CAP_MISMATCH = 'CONTEST_BUDGET_SALARY_CAP_MISMATCH';

/** Error code for a pick'em contest given an event with no games to pick (#716). */
export const CONTEST_EVENT_HAS_NO_GAMES = 'CONTEST_EVENT_HAS_NO_GAMES';

/** Error code for a pick'em contest given an event with a game whose team is still undecided (#716). */

/**
 * Error code for a pick'em contest scored against the spread given a released event with a game
 * still missing its spread (#720). A draft event's spreads are set before its release.
 */
export const CONTEST_EVENT_SPREAD_MISSING = 'CONTEST_EVENT_SPREAD_MISSING';

/** Error code for a bracket contest given more than one event: a bracket is one knockout (#721). */
export const CONTEST_BRACKET_SINGLE_EVENT = 'CONTEST_BRACKET_SINGLE_EVENT';

/**
 * Error code for a bracket contest on an event whose games cannot be filled in as a bracket (#721):
 * a first-round team still to be decided, a later game no earlier game leads to, or no single final.
 */
export const CONTEST_EVENT_NOT_A_BRACKET = 'CONTEST_EVENT_NOT_A_BRACKET';

/** Error code for a squares contest created without its game (#711). */
export const CONTEST_SQUARES_GAME_REQUIRED = 'CONTEST_SQUARES_GAME_REQUIRED';

/**
 * Error code for a squares game that cannot be played on (#711): not a game of the contest's event,
 * or cancelled. A game named for a contest of another contest type is refused with it too.
 */
export const CONTEST_SQUARES_GAME_INVALID = 'CONTEST_SQUARES_GAME_INVALID';

/** Error code for a Clutch Card given more than one event: its stars are one playoff's players (#2030). */
export const CONTEST_CLUTCH_CARD_SINGLE_EVENT = 'CONTEST_CLUTCH_CARD_SINGLE_EVENT';

/**
 * Error code for a Clutch Card on a sport league that does not offer it (#2030, `offersClutchCard`):
 * its roster provider lists no players (#3878), its box scores provider sends no player stats, or it
 * names no scoring, rating or player tier profile.
 */
export const CONTEST_CLUTCH_CARD_NOT_OFFERED = 'CONTEST_CLUTCH_CARD_NOT_OFFERED';

/** Error code for a squares contest given more than one event: it is played on one game (#711). */
export const CONTEST_SQUARES_SINGLE_EVENT = 'CONTEST_SQUARES_SINGLE_EVENT';

/** Error code for an entry limit other than the one the contest type fixes (#2629, `fixedEntryLimit`): a squares contest takes one entry per team (#711), since its box limit is the team's. */
export const CONTEST_ENTRY_LIMIT_FIXED = 'CONTEST_ENTRY_LIMIT_FIXED';

/** Error code for naming an event the contest does not cover (#713). */
export const CONTEST_EVENT_NOT_IN_CONTEST = 'CONTEST_EVENT_NOT_IN_CONTEST';

const persistedConfigurationFields = {
  id: z.string().describe('Contest-configuration identifier.'),
  contestId: z.string().describe('Contest that owns the configuration.'),
  maxEntriesPerSquad: nullablePositiveIntSchema,
};

/**
 * Each contest type's scoring, carried by that type's rules (#3379): the one place a contest
 * type is paired with the scoring it takes, for the contest's answer and its setup's.
 */
const SCORING_OF = {
  roster: { scoring: RosterScoringDtoSchema.describe('How the contest scores (#2018): its participant scoring definition with its settings.') },
  pickEm: { scoring: PickEmScoringDtoSchema.describe('How the pick\'em scores (#2018, #2452): correct picks, with what one scores and names.') },
  survivor: { scoring: SurvivorScoringDtoSchema.describe('How the survivor scores: correct picks, with no settings.') },
  squares: { scoring: SquaresScoringDtoSchema.describe('How the grid scores (#711): a box wins a period.') },
  bracket: { scoring: BracketScoringDtoSchema.describe('How the bracket scores (#721): knockout round points.') },
} as const;

export const ContestConfigurationDtoSchema = z.discriminatedUnion('contestType', [
  extendRules(TieredContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.roster }),
  extendRules(BudgetContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.roster }),
  extendRules(RandomDrawContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.roster }),
  extendRules(ClutchCardContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.roster }),
  extendRules(PickEmContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.pickEm }),
  extendRules(SquaresContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.squares }),
  // Last, with bracket, as in every rules union: see the note above `ContestRules`.
  extendRules(SurvivorContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.survivor }),
  extendRules(BracketContestRulesSchema, { ...persistedConfigurationFields, ...SCORING_OF.bracket }),
]).describe('The contest\'s rules and its scoring, one shape per contest type (#3379).');
export type ContestConfigurationDto = z.infer<typeof ContestConfigurationDtoSchema>;

const templateConfigurationFields = { maxEntriesPerSquad: MaxEntriesPerSquadSchema };

/** A template's rules, entries-per-team limit and scoring, one shape per contest type (#3379). */
const ContestTemplateConfigurationDtoSchema = z.discriminatedUnion('contestType', [
  extendRules(TieredContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.roster }),
  extendRules(BudgetContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.roster }),
  extendRules(RandomDrawContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.roster }),
  extendRules(ClutchCardContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.roster }),
  extendRules(PickEmContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.pickEm }),
  extendRules(SquaresContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.squares }),
  // Last, with bracket, as in every rules union: see the note above `ContestRules`.
  extendRules(SurvivorContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.survivor }),
  extendRules(BracketContestRulesSchema, { ...templateConfigurationFields, ...SCORING_OF.bracket }),
]).describe('A template\'s rules, entries-per-team limit and scoring, one shape per contest type (#3379).');
export type ContestTemplateConfigurationDto = z.infer<typeof ContestTemplateConfigurationDtoSchema>;

const SendContestEntryReminderResponseSchema = z.object({
  id: z.uuid().describe('The send.'),
  consequence: z.object({
    peopleCount: z.number().int().min(1).describe('How many people the reminder was queued for, worked out at the press. The job that emails it works them out again, so someone who enters before it runs gets nothing.'),
  }).describe('What the send did.'),
}).describe('A commissioner\'s manual entry reminder, sent (#4109).');
export type SendContestEntryReminderResponse = z.infer<typeof SendContestEntryReminderResponseSchema>;

const ContestRulesLimitsDtoSchema = registerSchema('ContestRulesLimitsDto', z.object({
  rosterSizeMin: z.number().int().min(1).describe('The fewest members of the field a budget entry may pick (BudgetContestRules.rosterSize).'),
  rosterSizeMax: z.number().int().min(1).describe('The most members of the field a budget entry may pick (BudgetContestRules.rosterSize).'),
  picksPerEntryMax: z.number().int().min(1).describe('The most members of the field a random draw may deal one entry (RandomDrawContestRules.picksPerEntry).'),
  maxSquaresPerEntryMax: z.number().int().min(1).describe('The most boxes one squares entry may claim: the whole grid (SquaresContestRules.maxSquaresPerEntry).'),
  livesMax: z.number().int().min(1).describe('The most lives a survivor entry may have (SurvivorContestRules.lives); the form offers 1 up to this.'),
  rankedTopNMax: z.number().int().min(1).nullable().describe("The most a ranked pick'em's top N may be (PickEmContestRules.rankedTopN, #2165): how many teams the league's weekly poll ranks. Null where the league's feed sends no poll: the setting is not offered."),
}).describe('The bounds of the rules a commissioner sets (#2107), the same ones the API checks the rules against.'));
export type ContestRulesLimitsDto = z.infer<typeof ContestRulesLimitsDtoSchema>;

const ContestTemplateSlotDtoSchema = z.object({
  id: z.uuid().describe('The slot definition\'s id (SportLeagueCompetitionSlot).'),
  key: z.string().describe('Its code in its league, such as WEEK_14, FINAL or MASTERS. An identifier; nothing parses it.'),
  name: z.string().nullable().describe('The league\'s proper name for the slot, such as "Super Bowl"; null: screens use the word for its kind.'),
  slotKind: z.enum(SlotKind).describe('What kind of slot it is: a WEEK of games, a postseason ROUND, a TOURNAMENT of its own, a PLAY_IN.'),
  weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  competitionCode: z.string().describe('That competition\'s code, such as REGULAR or CFP; nothing parses it.'),
  phase: z.enum(LeaguePhase).describe('Its phase\'s kind: PRESEASON, REGULAR, POSTSEASON_CONFERENCE or POSTSEASON.'),
  matchFormat: z.enum(MatchFormat).describe('How the slot\'s games are contested: HEAD_TO_HEAD or FIELD.'),
}).describe('One slot definition a contest template covers (#2010), with the facts screens show.');

export const ContestConfigTemplateDtoSchema = z.object({
  id: z.uuid().describe('Seeded contest template identifier.'),
  sportLeagueId: z.uuid().describe(
    'Sport league this template is offered for. Every template belongs to one sport league; two leagues offering the same setup each have their own copy, with the same templateKey.',
  ),
  coverageMode: z.enum(TemplateCoverageMode).describe('How a contest from the template covers its slots (#2010): ONE_SLOT, the one slot chosen; ALL_LISTED, every listed slot of the chosen event; FROM_SLOT, the chosen slot and every later listed slot of its Season; SEASON, every listed slot of the Season, across its competitions.'),
  slots: z.array(ContestTemplateSlotDtoSchema).describe('The slot definitions the template covers, in play order. It is offered on an event that has a Season slot of one of them.'),
  contestFormat: z.enum(contestFormatValues).describe('The format a contest made from the template plays: follows from its contest type (#2051), never stored.'),
  contestType: z.enum(contestTypeValues).describe('How an entry picks in a contest created from this template.'),
  templateKey: z.string().describe('Stable machine key for the template.'),
  name: z.string().describe('Commissioner-facing template label.'),
  description: z.string().describe('Commissioner-facing template description.'),
  sortOrder: z.number().int().describe('Display order for template selection.'),
  isDefault: z.boolean().describe('Whether the template should be preselected in the create flow.'),
  active: z.boolean().describe('Whether the template is currently selectable.'),
  configuration: ContestTemplateConfigurationDtoSchema.describe('The rules, entries-per-team limit and scoring a contest made from the template copies (#3379); a commissioner may change the scoring\'s settings, never its definition.'),
  rulesLimits: ContestRulesLimitsDtoSchema.describe('The bounds of the rules a contest from the template may set (#2107).'),
  fixedEntryLimit: z.number().int().min(1).nullable().describe('The entries-per-team limit its contest type fixes (#2629): 1 for squares, whose box limit is a team\'s. The rules form shows no entry limit fields when it is set and sends this limit; the API refuses any other with 422 CONTEST_ENTRY_LIMIT_FIXED. Null: the commissioner sets the limit.'),
  scoringBounds: ContestScoringBoundsDtoSchema.describe('The bounds of each scoring setting a contest from the template may set (#2018).'),
  byeCountsAsWin: z.boolean().describe('Whether a bye counts as a win under its knockout round points (#2170): true where it scores the teams an entry holds, false for a contest scoring picks, where a bye is never a pick.'),
  tiebreaker: ContestTiebreakerDtoSchema.nullable().describe('The tiebreaker a contest made from the template copies (#368): what an entry guesses and the range a save takes. Null when it has none.'),
}).describe('Seeded commissioner-facing contest configuration template.');
export type ContestConfigTemplateDto = z.infer<typeof ContestConfigTemplateDtoSchema>;

const ListContestConfigTemplatesQuerySchema = z.object({
  sportLeagueId: z.uuid().describe("The sport league whose templates to list, active or not; never another league's."),
}).describe('One sport league\'s templates, active or not: the root admin League page (#2984).');
export type ListContestConfigTemplatesQuery = z.infer<
  typeof ListContestConfigTemplatesQuerySchema
>;

const ListContestConfigTemplateChoicesQuerySchema = z.object({
  sportLeagueId: z.uuid().describe('The chosen event\'s sport league: only its own templates are listed, whatever another league\'s covers.'),
  slotDefinitionIds: z.array(z.uuid()).min(1).describe('The chosen event\'s slot definitions (SportEventDto.slotDefinitionIds): only active templates covering one of them are listed (#2010). Repeat the parameter for several.'),
}).describe('Create contest\'s choices for one event: its sport league\'s active templates covering one of its slot definitions.');
export type ListContestConfigTemplateChoicesQuery = z.infer<
  typeof ListContestConfigTemplateChoicesQuerySchema
>;

const ContestTypeCatalogSetupDtoSchema = z.object({
  id: z.uuid().describe('The setup (template) id.'),
  templateKey: z.string().describe('Its stable key: the same setup under two sport leagues shares it.'),
  name: z.string().describe('Its name, as How to Play and Contest types show it.'),
  description: z.string().describe('Its one-line description.'),
  sportLeagueId: z.uuid().describe('Its sport league, which a Create contest link on it names, so it opens on that league.'),
}).describe('One contest setup as How to Play and Contest types show it: no slots, rules or scoring.');

const HowToPlayTileDtoSchema = z.object({
  contestType: z.enum(contestTypeValues).describe('The format the tile is.'),
  featured: ContestTypeCatalogSetupDtoSchema.describe('The setup that shows the format: on a sport league, its default when there is one, else its first in the catalog order; on a sport, its first league\'s.'),
}).describe('One contest type as How to Play shows it, a sport\'s or a sport league\'s: no other setups of it.');

const HowToPlayLeagueDtoSchema = z.object({
  sportLeagueId: z.uuid().describe('The sport league, which a Create contest link names.'),
  name: z.string().describe('Its name, as the page calls it.'),
  urlSegment: z.string().describe('Its stored URL segment, the page link\'s `league` (`?sport=golf&league=pga`).'),
  tiles: z.array(HowToPlayTileDtoSchema).min(1).describe('Its formats in its own order (each where its default sits).'),
}).describe('A switched-on sport league with at least one active setup.');

const HowToPlaySportDtoSchema = z.object({
  sport: z.enum(Sport).describe('The sport.'),
  name: z.string().describe('Its display name.'),
  urlSegment: z.string().describe('Its stored URL segment, the page link\'s `sport` (`?sport=golf`).'),
  contestTypeCount: z.number().int().describe('How many formats it has, the length of `tiles`: the number beside it in the page\'s list of sports.'),
  tiles: z.array(HowToPlayTileDtoSchema).min(1).describe('Its formats, each once, in its leagues\' order, each shown by its first league\'s featured setup: the page\'s tiles for the sport.'),
  leagues: z.array(HowToPlayLeagueDtoSchema).min(1).describe('Its switched-on sport leagues with a setup, in the platform order.'),
}).describe('A sport with at least one switched-on sport league that has an active setup.');

const HowToPlayWaySportDtoSchema = z.object({
  sport: z.enum(Sport).describe('The sport.'),
  name: z.string().describe('Its display name.'),
  urlSegment: z.string().describe('Its stored URL segment, the page link\'s `sport` (`?sport=golf`).'),
  leagueNames: z.array(z.string()).min(1).describe('The names of its switched-on sport leagues that offer this way to play, in the platform order; a league that does not is left out.'),
}).describe('A sport that offers one way to play, with its leagues that do.');

const HowToPlayWayDtoSchema = z.object({
  contestType: z.enum(contestTypeValues).describe('The contest type.'),
  featured: ContestTypeCatalogSetupDtoSchema.describe('The setup that shows it, which Create contest starts on: the one that leads it in the first of its sports.'),
  sports: z.array(HowToPlayWaySportDtoSchema).min(1).describe('The sports that offer it, in the sports\' display order.'),
}).describe('One contest type some sport offers, across every sport.');

const HowToPlayCatalogResponseSchema = z.object({
  waysToPlay: z.array(HowToPlayWayDtoSchema).describe('The page\'s tiles with every sport shown: each contest type some sport offers, once, in the contest types\' own order. Its length is the page\'s number of ways to play.'),
  sports: z.array(HowToPlaySportDtoSchema).describe('In the sports\' display order, each with its tiles for when the sport, or one of its leagues, is chosen.'),
}).describe('How to Play\'s contest types (#3977, #4565), stated both ways the page shows them: by contest type across every sport, and by sport and sport league. One setup shows each. Every list and count is shown as sent.');
export type HowToPlayCatalogResponse = z.infer<typeof HowToPlayCatalogResponseSchema>;

const ContestTypesTileDtoSchema = z.object({
  contestType: z.enum(contestTypeValues).describe('The format the tile is.'),
  featured: ContestTypeCatalogSetupDtoSchema.describe('The setup that leads it: the default when there is one, else the first in the catalog order.'),
  variations: z.array(ContestTypeCatalogSetupDtoSchema).describe('The sport league\'s other setups of the format, in the catalog order.'),
}).describe('One contest type as a sport league offers it on Contest types, with every setup of it.');

const ContestTypesLeagueDtoSchema = z.object({
  sportLeagueId: z.uuid().describe('The sport league, which each tile\'s Create contest link names.'),
  name: z.string().describe('Its name, as the page calls it.'),
  urlSegment: z.string().describe('Its stored URL segment, the page link\'s `league` (`?sport=golf&league=pga`).'),
  tiles: z.array(ContestTypesTileDtoSchema).min(1).describe('Its formats in its own order (each where its default sits), one tile each with its variations.'),
}).describe('A switched-on sport league with at least one active setup.');

const ContestTypesSportDtoSchema = z.object({
  sport: z.enum(Sport).describe('The sport.'),
  name: z.string().describe('Its display name.'),
  urlSegment: z.string().describe('Its stored URL segment, the page link\'s `sport` (`?sport=golf`).'),
  contestTypeCount: z.number().int().describe('How many tiles its sport leagues list together: the number beside it in the page\'s list of sports.'),
  leagues: z.array(ContestTypesLeagueDtoSchema).min(1).describe('Its switched-on sport leagues with a setup, in the platform order.'),
}).describe('A sport with at least one switched-on sport league that has an active setup.');

const ContestTypesCatalogResponseSchema = z.object({
  sports: z.array(ContestTypesSportDtoSchema).describe('In the sports\' display order. The page shows it as sent: it groups, sorts and filters nothing.'),
}).describe('A league\'s Contest types page (#3977): each sport league\'s every active setup, by format.');
export type ContestTypesCatalogResponse = z.infer<typeof ContestTypesCatalogResponseSchema>;

const ContestConfigTemplateChoiceDtoSchema = ContestConfigTemplateDtoSchema.omit({ slots: true })
  .describe('A contest template as Create contest\'s Set up uses it on one event (#3977): its rules and scoring, without the slots it covers, which the read already matched to the event.');
export type ContestConfigTemplateChoiceDto = z.infer<typeof ContestConfigTemplateChoiceDtoSchema>;

const ContestConfigTemplateChoiceListResponseSchema = z.object({
  templates: z.array(ContestConfigTemplateChoiceDtoSchema).describe('In the catalog order: each format in the order the sport league lists it, led by its default. A client keeps this order.'),
}).describe('Create contest\'s choices on one event: its sport league\'s active templates covering one of its slot definitions.');
export type ContestConfigTemplateChoiceListResponse = z.infer<typeof ContestConfigTemplateChoiceListResponseSchema>;

export const ContestConfigTemplateListResponseSchema = z.object({
  templates: z.array(ContestConfigTemplateDtoSchema).describe('In the catalog order: the platform\'s sport league order (by sport, then each league\'s place among its sport\'s, then name), then each league\'s defaults first, then by sort order, name and key. A league\'s formats come in the order of SportLeagueDto.contestTypes, each led by its default. A client keeps this order.'),
}).describe('A sport league\'s contest templates whole, active or not, with their slots and rules: the root admin League page.');
export type ContestConfigTemplateListResponse = z.infer<
  typeof ContestConfigTemplateListResponseSchema
>;

const UpdateContestConfigTemplateRequestSchema = z.object({
  name: z.string().min(1).max(120).optional().describe('Updated template display name.'),
  description: z.string().min(1).max(NOTE_MAX_LENGTH).optional().describe('Updated template description.'),
  sortOrder: z.number().int().min(0).max(CONTEST_TEMPLATE_SORT_ORDER_MAX).optional().describe('Updated sort order for the template within its create-flow group.'),
  isDefault: z.boolean().optional().describe('Whether this template should be the default choice for future create flows of its sport league and contest type. Setting it unsets the one that was the default.'),
  active: z.boolean().optional().describe('Whether commissioners can select this template in future create flows.'),
  configuration: ContestConfigurationRequestSchema.optional().describe('Updated persisted configuration payload copied into future contests when this template is selected.'),
  coverageMode: z.enum(TemplateCoverageMode).optional().describe('How future contests from the template cover its slots (#2010). Refused when the listed slots do not fit it: ALL_LISTED needs one event\'s slots. SEASON is taken only by a contest type that allows it (422 CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED), and the mode cannot change once a contest was made from the template (409 CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE).'),
  slotDefinitionIds: z.array(z.uuid()).min(1).optional().describe('The slot definitions the template covers from now on, each of its own sport league (#2010). Contests already made keep the slots they copied. A bracket lists only knockout slots.'),
}).refine((value) => Object.keys(value).length > 0, {
  error: 'At least one contest template property must be provided.',
}).describe('Contest template update payload. Every field optional; at least one is required.');
export type UpdateContestConfigTemplateRequest = z.infer<
  typeof UpdateContestConfigTemplateRequestSchema
>;

export const ContestConfigTemplateResponseSchema = z.object({
  template: ContestConfigTemplateDtoSchema,
}).describe('A single contest configuration template.');
export type ContestConfigTemplateResponse = z.infer<
  typeof ContestConfigTemplateResponseSchema
>;

/**
 * Read-only echo of the tier structure a contest inherits from its linked
 * SportEvent (plans/124 §4.6/§5.3). Tiers are event-owned — never
 * contest-configured — so this is display-only: the commissioner UI shows
 * what the contest inherited without a mode flag to branch on. Resolved
 * through SportEventTierService's effective-tier read, the same resolution
 * the root-admin golf tier routes read, for a tiered contest only.
 */
const EffectiveTierAssignmentDtoSchema = z.object({
  sportEventParticipantId: z.string().describe('Field entry the assignment belongs to.'),
  participantId: z.string().describe('Global participant identity.'),
  tierOrderIndex: z.number().int().nullable().describe('Within-tier ordering position; null when the participant has no explicit order.'),
}).describe("One participant's inherited tier placement for the contest's linked event.");
export type EffectiveTierAssignmentDto = z.infer<typeof EffectiveTierAssignmentDtoSchema>;

const EffectiveTierDtoSchema = z.object({
  tierKey: z.string().describe('Stable per-event tier key.'),
  tierNumber: z.number().int().describe('1-based tier ordering.'),
  assignments: z.array(EffectiveTierAssignmentDtoSchema).describe('Participants assigned to this tier, ordered by tierOrderIndex ascending.'),
}).describe('One inherited event tier and its participant assignments.');
export type EffectiveTierDto = z.infer<typeof EffectiveTierDtoSchema>;

const ContestManagementSportEventDtoSchema = z.object({
  sportEventId: z.string().describe('One event the contest covers.'),
  effectiveTiers: z.array(EffectiveTierDtoSchema).describe(
    "Read-only tier structure a tiered contest inherits from this event (plans/124 §4.6/§5.3), Tier 1 first in tier-number order, which a client keeps (#3140). Empty when the event has no tiers defined yet, and always empty for any other format, which does not pick by tier. Never contest-configured.",
  ),
  tieredRosterChoices: z.array(TieredRosterChoiceDtoSchema).describe('The picks per tier the tiered contest may take on these tiers (#2107), as on SportEventDto.tieredRosterChoices. Empty for any other format, and while the tiers are not all filled.'),
}).describe('One event of a managed contest, with the tiers it inherits from it (#713).');
export type ContestManagementSportEventDto = z.infer<typeof ContestManagementSportEventDtoSchema>;

const ContestGamesDtoSchema = z.object({
  canEndTied: z.boolean().describe('Whether a match a contest covers can finish level. The rules sentence of a contest picking winners then says such a match scores for nobody.'),
  periods: SlotPeriodsDtoSchema.nullable().describe('What its games are played in, as on SportEventRoundSlotDto.periods: a squares contest\'s sentence names its winning moments by it. Null where its slots differ or keep no periods.'),
}).describe('What the games a contest covers are like, read from the slots it covers (#4623), for its rules sentence. A client works out neither from the sport or league.');
export type ContestGamesDto = z.infer<typeof ContestGamesDtoSchema>;

const ContestSquadYetToEnterDtoSchema = z.object({
  squadId: z.uuid().describe('The team.'),
  name: z.string().describe('The team\'s name.'),
  hasUnsubmittedEntry: z.boolean().describe('Whether the team holds an entry in the contest that has yet to enter it: a draft, or in a squares contest an entry with no box. Started, not entered.'),
}).describe('A team of the contest\'s league that has not entered it (#3437).');

const ContestManagementDetailDtoSchema = z.object({
  id: z.string().describe('Contest identifier.'),
  leagueId: z.string().describe('League that owns the contest.'),
  sportEvents: z.array(ContestManagementSportEventDtoSchema).min(1).describe('The events the contest covers, in sequence order (#713), each with its inherited tiers.'),
  picksByTier: z.boolean().describe('Whether its entries pick by tier (#2054): a tiered contest or a Clutch Card, whose tiers sportEvents carry. False for any other contest type.'),
  tierCount: z.number().int().min(0).describe('How many tiers the set the contest picks from has (#3162): every event of a contest that picks by tier has the same number. 0 while it has none, and for a contest that does not pick by tier.'),
  rosterSize: z.number().int().min(1).nullable().describe('The roster an entry fills (#3162): tierCount times the picks per tier, for a contest that picks by tier. Null while its set has no tiers, and for any other contest type.'),
  name: z.string().describe('Contest display name.'),
  status: z.enum([
    ContestStatus.DRAFT,
    ContestStatus.OPEN,
    ContestStatus.ACTIVE,
    ContestStatus.COMPLETED,
  ]),
  configuration: ContestConfigurationDtoSchema.describe('Current commissioner-managed contest configuration.'),
  rulesLimits: ContestRulesLimitsDtoSchema.describe('The bounds of the rules the commissioner may set on the contest (#2107).'),
  fixedEntryLimit: z.number().int().min(1).nullable().describe('The entries-per-team limit its contest type fixes (#2629): 1 for squares, whose box limit is a team\'s. The rules form shows no entry limit fields when it is set and sends this limit; the API refuses any other with 422 CONTEST_ENTRY_LIMIT_FIXED. Null: the commissioner sets the limit.'),
  scoringBounds: ContestScoringBoundsDtoSchema.describe('The bounds of each scoring setting the commissioner may set on the contest (#2018).'),
  byeCountsAsWin: z.boolean().describe('Whether a bye counts as a win under its knockout round points (#2170): true where it scores the teams an entry holds, false for a contest scoring picks, where a bye is never a pick.'),
  salaryCap: z.number().int().nullable().describe("A budget contest's salary cap in whole dollars: the pricing of the first slot it covers holding a set (#2050), read there and never copied into the rules. Null for any other contest type, and for a budget contest whose slot is not priced yet."),
  games: ContestGamesDtoSchema.describe('What the games it covers are like, for its rules sentence (#4623).'),
  openBlockedBy: z.enum([ContestOpeningReason.EVENT_STARTED, ContestOpeningReason.EVENT_NOT_RELEASED, ContestOpeningReason.FIELD_NOT_LOADED, ContestOpeningReason.FIELD_NOT_DECIDED, ContestOpeningReason.PICKS_NOT_TIERED, ContestOpeningReason.RULES_DO_NOT_FIT_TIERS]).nullable().describe('Why "Open to league" would be refused now (#2015, #2672), by the rule the Open action applies, and the only reason a client shows: EVENT_STARTED when the contest\'s cutoff on one of its events has passed, EVENT_NOT_RELEASED when one of its events is still a draft, FIELD_NOT_LOADED when one has no field loaded yet, FIELD_NOT_DECIDED when it picks from the field and the games feeding its first slot have a team still to decide, PICKS_NOT_TIERED when it picks by tier and its first slot\'s set, of teams or of players, is not built yet or has a tier with nobody in it (#2030, #4337), RULES_DO_NOT_FIT_TIERS when its picks per tier or counted scores are more than those tiers allow, so its rules must be edited first (#4337). Null when Open would succeed, and for a contest that is no longer a draft.'),
  previewRefusal: z.enum(PickPreviewRefusal).nullable().describe('For a contest in Set up, why its picks cannot be previewed now on its first event, by the rule `CreateContestSetUpTypeDto.previewRefusal` answers by (#4376); null when they can. A client shows the reason beside its preview button and works out none of its own from the contest type, the tiers or the prices. Always null for a contest past Set up, whose entry pages are there to open.'),
  squadsYetToEnter: z.array(ContestSquadYetToEnterDtoSchema).describe('For an Open contest, the league\'s active teams that have not entered (#3437), by name: the teams the commissioner may chase. Entered is the rule the entry list\'s `enteredTeamCount` counts by: an entry submitted for one of the contest\'s slots, a box held in a squares contest, or any entry in a random draw. A client shows these names and their number and works out neither. Empty for a contest in any other status, where nobody can enter.'),
  nobodyHasEntered: z.boolean().describe('Whether an Open contest has no entered entry from any team (#3455), by the same rule of entered as `squadsYetToEnter`: an entry started but not submitted does not count, one submitted by a team no longer active does. The commissioner is told so while entries are still open. A client never works it out from the teams yet to enter. False for a contest in any other status, where nobody can enter.'),
  canEditRules: z.boolean().describe('Whether the contest\'s rules and name may change now (#2873): true in Set up only, by the rule updateContestConfiguration applies; once the contest is open to the league its rules are locked for good. A client offers "Edit" on the rules only when this is true. An Open squares contest\'s box limit alone is `canChangeBoxLimit`.'),
  canChangeCoverage: z.boolean().describe('Whether "Change event" would be accepted now (#2634): true for a contest in Set up that is not a squares contest, whose game fixes its event. The rule setContestCoverage applies.'),
  canChangeBoxLimit: z.boolean().describe('Whether the box limit alone may change now (#711, #2695): true for an Open squares contest whose digits are not drawn. updateContestConfiguration then takes the rules with a new maxSquaresPerEntry and refuses any other change. False in Set up, where every setting changes, and once drawn.'),
  createdAt: z.iso.datetime().describe('When the contest was created.'),
  updatedAt: z.iso.datetime().describe('When the contest was last updated.'),
  templateId: z.uuid().nullable().optional().describe('Seeded template chosen when the contest was created, if any.'),
  tiebreaker: ContestTiebreakerDtoSchema.nullable().describe('The contest\'s tiebreaker (#368), copied from its template: what an entry guesses and the range a save takes. Null when it has none.'),
}).describe('Golf-first contest-management detail returned to commissioner tooling.');
export type ContestManagementDetailDto = z.infer<
  typeof ContestManagementDetailDtoSchema
>;

export const ContestManagementResponseSchema = z.object({
  contest: ContestManagementDetailDtoSchema,
}).describe('Managed-contest detail response.');
export type ContestManagementResponse = z.infer<
  typeof ContestManagementResponseSchema
>;

const ContestOfferingParticipantDtoSchema = z.object({
  participantId: z.uuid().describe('The team, golfer or driver (SportLeagueParticipantDto.id).'),
  name: z.string().describe('Its name.'),
}).describe('A team, golfer or driver a contest of an offering covers (#3453).');

export const ContestOfferingParticipantListResponseSchema = z.object({
  participants: z.array(ContestOfferingParticipantDtoSchema).describe('Everyone a contest of the offering covers, each once, by name: as many as CreateContestSetUpStartDto.participantCount says. Empty while nobody is known. A client shows them in the order given.'),
}).describe('The names behind an offering\'s participant count (#3453).');
export type ContestOfferingParticipantListResponse = z.infer<typeof ContestOfferingParticipantListResponseSchema>;

const ListContestOfferingParticipantsQuerySchema = z.object({
  sportEventId: z.uuid().describe('The event the offering is made on (CreateContestSetUpResponse.event).'),
  seasonSlotIds: z.array(z.uuid()).min(1).describe('The Season slots the offering covers (CreateContestSetUpStartDto.seasonSlotIds). Repeat the parameter for several.'),
}).describe('Names an offering by its event and the Season slots it covers, as getCreateContestSetUp gave them.');
export type ListContestOfferingParticipantsQuery = z.infer<typeof ListContestOfferingParticipantsQuerySchema>;

const ContestOfferingEventDtoSchema = z.object({
  sportEventId: z.uuid().describe('The event (SportEventDto.id) an offering is made on.'),
  ...EVENT_NAME_FIELDS,
  sport: z.enum(Sport).describe('Its sport, whose words the page uses ("golfer", "team").'),
  startDate: z.iso.datetime().describe('When the event starts.'),
  championshipYear: z.number().int().describe('The championship year a contest on it counts toward.'),
  hasStarted: z.boolean().describe('Whether its play has begun: the header then says it is under way, and names the next slot to start. False for an event not released or waiting for its field, which has not started.'),
  nextSlotName: z.string().nullable().describe('The name of its next slot still to start ("Divisional round"); null when none is ahead.'),
}).describe('The event the offerings are made on, as its Set up page\'s header shows it (#3960). Answered for an event not yet released too, whose full read (getEvent) refuses a commissioner, so Set up shows what its formats wait for.');

const SameFormatRunningContestDtoSchema = z.object({
  contestId: z.uuid().describe('The league\'s contest (ContestSummaryDto.id).'),
  templateId: z.uuid().describe('The preset it was made from (ContestConfigTemplateDto.id), whose name the warning shows.'),
}).describe('A league\'s contest of an offering\'s format from another preset, on the same slots (#3468).');

const ContestOfferingTierSetDtoSchema = z.object({
  tierCount: z.number().int().min(0).describe('How many tiers an entry picks from; 0 while they are not built.'),
  tieredRosterChoices: z.array(TieredRosterChoiceDtoSchema).describe('The picks per tier a contest of the offering may take: 1 up to its smallest tier\'s size, in order, each with its roster and default scores that count. Empty while there are no tiers or one is empty; the API then checks no picks-per-tier bound.'),
}).describe('The tiers a contest of an offering picks from (#4378).');

const CreateContestSetUpStartDtoSchema = z.object({
  startingSlotId: z.uuid().describe('The Season slot it starts at, which createContest takes as startingSlotId.'),
  seasonSlotIds: z.array(z.uuid()).min(1).describe('The Season slots a contest from it covers, in play order: the ones createContest would cover now.'),
  label: z.string().describe('What it covers, built from the covered slots\' names: "Super Bowl", "Weeks 1–18", "Wild Card to Super Bowl". A test slot adds its label.'),
  suggestedName: z.string().describe('The contest name Create contest starts from: the label, then the contest type ("Super Bowl Bracket").'),
  startsAt: z.iso.datetime().nullable().describe('The covered slots\' earliest start; null until one has its games.'),
  endsAt: z.iso.datetime().nullable().describe('The covered slots\' latest end; null until one has its games.'),
  games: ContestGamesDtoSchema.describe('What the games a contest from it covers are like, for its rules sentence (#4623).'),
  participantCount: z.number().int().min(1).nullable().describe('How many teams, golfers or drivers a contest from it covers (#3453): on an event that plays matches, those playing in its covered Season slots or entering one on a bye, so a contest starting at a later round counts the teams still in, not the event\'s field; on any other event, its field. Null until everyone it covers is known (every team of its starting slot, and every bye into a later one of the same event), so it never grows: a client then shows no count. Their names are listContestOfferingParticipants\'. Don\'t use for: the field of the event itself (SportEventDto).'),
  tierSet: ContestOfferingTierSetDtoSchema.nullable().describe('The tiers a contest from it picks from: those of the slots it covers, players\' for a Clutch Card (#4378). Null for a contest type that does not pick by tier.'),
  sameFormatRunning: z.array(SameFormatRunningContestDtoSchema).describe('The league\'s current contests of the contest type from other presets on exactly its Season slots (#3468), oldest first: Create contest warns of them before making a second preset ("You already have a Pick’em contest for Week 3, with straight up"), and createContest takes their ids as confirmedSameFormatContestIds (409 CONTEST_SAME_FORMAT_RUNNING without). Empty when there are none.'),
}).describe('A start of a preset: what a contest of it made now would cover (#2020). Computed on each read, never stored.');
export type CreateContestSetUpStartDto = z.infer<typeof CreateContestSetUpStartDtoSchema>;

const CreateContestSetUpPresetDtoSchema = z.object({
  templateId: z.uuid().describe('The preset (ContestConfigTemplateDto.id), which createContest takes as templateId. The values it starts the form with are listContestConfigTemplateChoices\' configuration.'),
  templateKey: z.string().describe('Its stable key (ContestConfigTemplateDto.templateKey).'),
  name: z.string().describe('Its name, as the card shows it.'),
  description: z.string().describe('What it is, in a sentence, as the card shows it.'),
  isDefault: z.boolean().describe('Whether Set up starts from this preset when its contest type is chosen (#4378): exactly one of a contest type\'s presets, its default template if that can open, else its first template that can. Never read a default from the list\'s order.'),
  starts: z.array(CreateContestSetUpStartDtoSchema).min(1).describe('Where a contest of the preset can start on the event now, soonest first, then in play order. Set up starts from the first.'),
}).describe('A preset a contest type can be set up from now.');

const CreateContestSetUpTypeDtoSchema = z.object({
  contestType: z.enum(ContestType).describe('The contest type.'),
  setUpRefusal: z.enum(ContestOpeningReason).nullable().describe('Why no contest of this type can be set up on the event now, null when one can. Always a wait, what its soonest start waits for by the checks createContest makes: EVENT_NOT_RELEASED, FIELD_NOT_LOADED, BRACKET_NOT_SET, FIELD_NOT_PRICED, or its games or spreads not in yet. A type that can no longer open, or that createContest never takes on the event, is not listed, so never EVENT_STARTED or NO_GAME_LEFT.'),
  existingContestId: z.uuid().nullable().describe('The league\'s current contest (ContestSummaryDto.id) already running this type on the event (#3460): one made from a preset of it covering exactly the Season slots one of its starts would, a waiting one\'s included. Set up links to it beside the type ("Already running"). Another can still be set up from another preset or start; createContest refuses a second of the same preset on the same slots (409 CONTEST_ALREADY_RUNNING). Null when the league runs none.'),
  needsGame: z.boolean().describe('Whether createContest needs a game for a contest of this type (sportEventRoundMatchGameId), which the commissioner chooses from getChosenGameChoices\' answer (#4378): a squares contest\'s. createContest refuses a game for any other.'),
  previewRefusal: z.enum(PickPreviewRefusal).nullable().describe('Why the picks of a contest of this type cannot be previewed now, null when they can (#4378). Never, by its contest type: PICKS_DEALT (a draw deals them), BOXES_CLAIMED (its entries claim boxes), NO_PREVIEW_YET (no preview is built for it). Until the event is ready: EVENT_NOT_RELEASED, FIELD_NOT_LOADED, PICKS_NOT_TIERED (the event\'s tiers are not built, or one is empty), FIELD_NOT_PRICED. A preview (previewRosterPicks, previewGamePicks) shows the event\'s own tiers and prices, so a type that waits to open can still be previewed, and one missing only games or spreads always can.'),
  presets: z.array(CreateContestSetUpPresetDtoSchema).describe('The presets a contest of this type can be set up from now, in the presets\' own order, each with its starts. A preset that waits while another can open is left out. Empty exactly when `setUpRefusal` says why.'),
}).describe('A contest type offered on an event, as Create contest\'s Set up page asks about it (#4569).');

export const CreateContestSetUpResponseSchema = z.object({
  contestTypes: z.array(CreateContestSetUpTypeDtoSchema).describe('The contest types the event\'s sport league offers on it, in the contest types\' own order (listContestTypeDefinitions\'): a client shows them as given. Empty when none can open now or later.'),
  event: ContestOfferingEventDtoSchema.describe('The event, with its next slot still to start.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read this again, always after `answeredAt`: the soonest time ahead that a start closes (its slots\' first lock), a waiting type\'s included, starts or ends, that the event starts, or that its next slot locks and nextSlotName moves on (#4401). Null when none is ahead: read no more on a timer.'),
}).describe('What a commissioner can set a contest up as on one event (#2020, #3960, #4569): Create contest\'s Set up page. Which events to choose from is listContestEvents\'.');
export type CreateContestSetUpResponse = z.infer<typeof CreateContestSetUpResponseSchema>;

const GetCreateContestSetUpQuerySchema = z.object({
  sportEventId: z.uuid().describe('The event (SportEventDto.id) the Set up page is for (#3960). Required, so no request builds a whole sport\'s or league\'s offerings and their games.'),
}).describe('Names the event a contest is being set up on.');
export type GetCreateContestSetUpQuery = z.infer<typeof GetCreateContestSetUpQuerySchema>;

const ContestEventContestTypeDtoSchema = z.object({
  contestType: z.enum(ContestType).describe('A contest type the league\'s setups (contest templates) offer for the event by the event-level rule (released, field loaded, not locked): never an offering. A type can still be waiting on the event\'s games (a bracket not set, a week with no games, spreads not in); the Set up page gives the reason.'),
  runningContestIds: z.array(z.uuid()).describe('The league\'s current contests (ContestSummaryDto.id) of this contest type already on the slots of one of its offerings on the event, any preset, by the rule ContestOfferingAtSlotResponse.existingContestId and sameFormatRunning give (#3460, #3468), each once. Only on a READY event; empty otherwise. One: the tile\'s icon links to it. More: to the league\'s contests.'),
}).describe('A contest type on an event of Create contest\'s event list (#3960).');

const ContestEventDtoSchema = z.object({
  sportEventId: z.uuid().describe('The event (SportEventDto.id): its Set up page is Create contest\'s for it.'),
  ...EVENT_NAME_FIELDS,
  startDate: z.iso.datetime().describe('When the event starts.'),
  contestTypes: z.array(ContestEventContestTypeDtoSchema).describe('The contest types the league\'s setups offer on it, in the order the offerings name them. Never empty.'),
}).describe('An event of Create contest\'s event list (#3960).');

const ContestEventGroupDtoSchema = z.object({
  group: z.enum(ContestEventGroup).describe('READY: a contest can be set up on these events now. COMING_SOON: none can yet, and each starts within the coming-soon window (4 weeks, one rule for every league).'),
  events: z.array(ContestEventDtoSchema).min(1).describe('Its events, soonest first.'),
}).describe('One group of Create contest\'s event list (#3960).');

export const ContestEventListResponseSchema = z.object({
  groups: z.array(ContestEventGroupDtoSchema).describe('The groups that hold an event, READY first, then COMING_SOON. An event in neither (closed, further off, or offered no setup) is not listed. Empty when the sport league has none. A client shows the groups and their order as given and sorts or filters nothing.'),
  comingSoonWithinWeeks: z.number().int().min(1).describe('In weeks: how soon an event that cannot take a contest yet must start to be listed as COMING_SOON (one rule for every league): what an empty list\'s message names, "or start in the next 4 weeks".'),
  nextLaterStartDate: z.iso.datetime().nullable().describe('The start of the soonest event of the sport league\'s current Season left off only for being further off than comingSoonWithinWeeks (a setup will open on it, none does yet): what an empty list names as the next event. Null when there is none. Read with the list: no other read.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to read this again, always after `answeredAt`: the soonest time ahead that what a setup offers on a listed event closes (its slots\' first lock), that it or the event starts, or that the next later event comes within comingSoonWithinWeeks and is listed (#4401). One time for the whole list. Null when none is ahead: read no more on a timer.'),
}).describe('Create contest\'s event list for one sport league (#3960): the events a contest can be set up on now or soon, each with its contest types.');
export type ContestEventListResponse = z.infer<typeof ContestEventListResponseSchema>;
export type ContestEventDto = z.infer<typeof ContestEventDtoSchema>;

const GetChosenGameChoicesQuerySchema = z.object({
  sportEventId: z.uuid().describe('The event (SportEventDto.id) the contest would be on.'),
  templateId: z.uuid().describe('The chosen preset (ContestConfigTemplateDto.id), of a contest type played on one chosen game (CreateContestSetUpTypeDto.needsGame).'),
}).describe('Names the event and the preset whose game is being chosen.');
export type GetChosenGameChoicesQuery = z.infer<typeof GetChosenGameChoicesQuerySchema>;

const ChosenGameDtoSchema = z.object({
  sportEventRoundMatchGameId: z.uuid().describe('The Game: what CreateContestRequest.sportEventRoundMatchGameId takes.'),
  gameNumber: z.number().int().min(1).describe('Its number in its match: 1 for a single game, a series\' games in the order they are played.'),
  scheduledDate: z.iso.datetime().nullable().describe('The Game\'s kickoff; null while it is to be announced.'),
  roundNumber: z.number().int().describe('The round of the match it is a Game of, for the round\'s name.'),
  isNeutralSite: z.boolean().describe('True when neither side is at home: a client then joins the two sides by "vs" rather than "at". Decided by the server with the order of the sides.'),
  sides: z.array(z.object({
    sideNumber: z.number().int().min(1).max(2).describe('The side\'s fixed place in the match: 1 or 2.'),
    sportEventParticipantId: z.uuid().nullable().describe('The field row playing the side; null until it is decided.'),
    homeAway: HomeAwayDtoSchema,
  })).describe('The Game\'s two sides, in the order a schedule names them, which is this list\'s order: a client draws them as sent, joined by "vs" where `isNeutralSite` and "at" otherwise, gives a place in the list no meaning of its own (the first is not "the away side": read `homeAway`), and finds a particular side by `sideNumber`.'),
}).describe('A Game of the event a contest of the preset can be played on.');

const FreeChosenGameDtoSchema = z.object({
  game: ChosenGameDtoSchema,
  suggestedName: z.string().describe('The contest name Create contest starts from once the Game is chosen (#4681), in place of the start\'s `suggestedName`: the Game\'s two teams, then the contest type ("Buffalo Bills at Kansas City Chiefs Squares"), a series\' later Games with their number. The final, and a Game with a team not known yet, are named by the slot ("Super Bowl Squares").'),
}).describe('A Game the league has no contest of the preset on yet, with the name one there starts from. Another preset\'s contest on the Game leaves it free.');

const UsedChosenGameDtoSchema = z.object({
  game: ChosenGameDtoSchema,
  existingContestId: z.uuid().describe('The league\'s current contest (ContestSummaryDto.id) of this preset on the Game (#4655), for which createContest refuses a second (409 CONTEST_ALREADY_RUNNING): what a client links to.'),
}).describe('A Game the league already has a contest of the preset on.');

const ChosenGameChoicesResponseSchema = z.object({
  games: z.array(FreeChosenGameDtoSchema).describe('The Games to choose from: each a Game of a slot the preset covers that takes such a contest, its lock still ahead, with no period score in, and not in `usedGames`. The final\'s first, then by lock, round, match and game number. Empty when none is left.'),
  usedGames: z.array(UsedChosenGameDtoSchema).describe('The Games that could be chosen but for the league\'s own contest of the preset on them (#4655), in the same order: a client shows each as already running, with a link to its contest, and never as a choice. Empty when the league has none.'),
  defaultSportEventRoundMatchGameId: z.uuid().nullable().describe('The Game Create contest starts on (#4655): the first of `games`. Null when there is none. Never read a default from the list\'s order.'),
  setUpRefusal: z.enum(LeagueOfferRefusal).nullable().describe('Why no Game can be chosen, null while one can or the event has none left (both lists empty): ALREADY_RUNNING when the league has a contest of the preset on every one. The plan\'s limit is not asked here: createContest refuses by it.'),
}).describe('The Games a contest played on one chosen game can be set up on, for one league, event and preset (#4655).');
export type ChosenGameChoicesResponse = z.infer<typeof ChosenGameChoicesResponseSchema>;

const GetContestOfferingAtSlotQuerySchema = z.object({
  templateId: z.uuid().describe('The template (ContestConfigTemplateDto.id), as an event page offer names it.'),
  seasonSlotId: z.uuid().describe('The Season slot the offer is on: the offer\'s nextSlot.seasonSlotId.'),
}).describe('Names a template\'s offering on one Season slot.');
export type GetContestOfferingAtSlotQuery = z.infer<typeof GetContestOfferingAtSlotQuerySchema>;

export const ContestOfferingAtSlotResponseSchema = z.object({
  existingContestId: z.uuid().nullable().describe('The league\'s current contest (ContestSummaryDto.id) already running the offering (#3460, #3468), which createContest refuses a second of (409 CONTEST_ALREADY_RUNNING; of squares, on the same Game): the same contest type and preset covering exactly its Season slots, a squares contest on any Game of them. Start links to it where setUpRefusal is ALREADY_RUNNING. A contest on other slots of the same event is not it. Null when the league has none, or the template has no offering on the slot now (the one starting there, else the one covering it).'),
  sameFormatRunning: z.array(SameFormatRunningContestDtoSchema).describe('The league\'s current contests of the offering\'s contest type from other presets on exactly its slots, oldest first (#3468), which createContest takes as confirmedSameFormatContestIds (409 CONTEST_SAME_FORMAT_RUNNING without): Start warns of them before Set up. Empty when there are none, or the template has no offering on the slot now.'),
  setUpRefusal: z.enum(LeagueOfferRefusal).nullable().describe('Why the league cannot set up the offering now, for what is the league\'s own: ALREADY_RUNNING, its contest being existingContestId, where createContest answers CONTEST_ALREADY_RUNNING (with no squares Game left to lock, it refuses the Game instead); else SPORTS_LEAGUE_LIMIT_REACHED, its event\'s championship year using all the sports leagues a year the plan allows with the offering\'s not among them (#947), where createContest answers PLAN_SPORTS_LEAGUE_LIMIT_REACHED. One reason, the contest it already has first. Null: show the set-up action. Null too when the template has no offering on the slot now. A squares offering names no Game, so it is ALREADY_RUNNING only once the league runs one on every Game of the slot still to lock, or none is left; while one is free this is null beside an existingContestId (#4611).'),
}).describe('What a league\'s Start shows for a template\'s offering on one Season slot (#2693): its contest already running it, other presets running there, and why it cannot be set up, if it cannot.');

const CreateContestMenuLeagueDtoSchema = z.object({
  sportLeagueId: z.uuid().describe('The sport league; listContestEvents reads its events.'),
  name: z.string().describe('Its name, as the menu shows it ("NFL").'),
  urlSegment: z.string().describe('Its segment in the page\'s link (`?league=nfl`).'),
  sportUrlSegment: z.string().describe('Its sport\'s segment in the page\'s link (`?sport=football`), so a "Your leagues" line links without finding its sport.'),
  isUsed: z.boolean().describe('Whether the league\'s contests use it in a championship year still open, as the Plan page counts them (`years`): the menu marks it. Indication only: nothing is locked.'),
}).describe('One sport league of Create contest\'s side menu.');

const CreateContestMenuSportDtoSchema = z.object({
  sport: z.enum(Sport).describe('The sport.'),
  name: z.string().describe('Its name, as the menu shows it ("Football").'),
  urlSegment: z.string().describe('Its segment in the page\'s link (`?sport=football`).'),
  isUsed: z.boolean().describe('Whether one of its leagues is used (CreateContestMenuLeagueDto.isUsed): the menu marks the sport too.'),
  openingSportLeagueId: z.uuid().describe('The sport league the page opens on when its link names this sport alone (`?sport=football`): one of `leagues`.'),
  leagues: z.array(CreateContestMenuLeagueDtoSchema).min(1).describe('Its active sport leagues, in the platform\'s order.'),
}).describe('One sport of Create contest\'s side menu, with its leagues.');

export const CreateContestMenuResponseSchema = z.object({
  yourLeagues: z.array(CreateContestMenuLeagueDtoSchema).describe('The "Your leagues" group above the full menu (#3960): the sport leagues the league\'s contests use in an open championship year, then its favorite sport leagues (#2709) not already there, each once, each group in the platform\'s order. Only active sport leagues. Empty with neither: the page shows no group.'),
  sports: z.array(CreateContestMenuSportDtoSchema).describe('Every sport with an active sport league, in the platform\'s order, each with its active leagues: the full menu. Every office league sees every one (the plan\'s cap is createContest\'s refusal). A client shows them as given and sorts or filters nothing.'),
  openingSportLeagueId: z.uuid().nullable().describe('The sport league the page opens on when its link names none: the first of `yourLeagues`, else the first sport\'s own `openingSportLeagueId`. Null only when `sports` is empty.'),
  years: z.array(YearSportLeagueUsageDtoSchema).describe('Each open championship year the league has a contest in, oldest first, with its sports leagues used, as LeaguePlanUsageResponse.years gives them (the same owner): the page\'s "Sports leagues in 2026: n of m" line, the cap from the league\'s plan entitlements.'),
}).describe('Create contest\'s side menu for one office league (#3960): its own "Your leagues" group and used marks over the full sport and league menu, and its sports leagues used each open year.');
export type CreateContestMenuResponse = z.infer<typeof CreateContestMenuResponseSchema>;

const ContestStartDtoSchema = z.object({
  sportEventId: z.uuid().describe('The event the contest would cover from this start (setContestCoverage\'s sportEventIds).'),
  startingSlotId: z.uuid().describe('The Season slot it would start at, which setContestCoverage takes as startingSlotId.'),
  label: z.string().describe('What the contest would cover from it, as its offering names it ("Week 5", "Wild Card to Super Bowl").'),
  startsAt: z.iso.datetime().nullable().describe('The covered slots\' earliest start; null until one has its games.'),
  isCurrent: z.boolean().describe('Whether it is the start the contest has now: Change event shows it and does not offer it.'),
}).describe('A start a contest in Set up can move to (#3960).');

export const ContestStartListResponseSchema = z.object({
  starts: z.array(ContestStartDtoSchema).describe('The starts the contest can move to, soonest first: its template\'s offerings in its Season that can open now, checked as createContest checks them, less any whose slots the league already runs another contest of the same preset on (setContestCoverage refuses those, 409 CONTEST_ALREADY_RUNNING). Its own start is among them, marked isCurrent. Empty for a contest whose coverage cannot change (ContestManagementDetailDto.canChangeCoverage false).'),
}).describe('The starts a contest can move to (#3960): what Change event offers. A client lists them as given and filters none.');
export type ContestStartDto = z.infer<typeof ContestStartDtoSchema>;

registerSchema('ContestConfigurationRequest', ContestConfigurationRequestSchema);
registerSchema('UpdateContestConfigurationRequest', UpdateContestConfigurationRequestSchema);
registerSchema('ContestOfferingParticipantDto', ContestOfferingParticipantDtoSchema);
registerSchema('ContestOfferingParticipantListResponse', ContestOfferingParticipantListResponseSchema);
registerSchema('ListContestOfferingParticipantsQuery', ListContestOfferingParticipantsQuerySchema);
registerSchema('SameFormatRunningContestDto', SameFormatRunningContestDtoSchema);
registerSchema('ContestOfferingEventDto', ContestOfferingEventDtoSchema);
registerSchema('CreateContestSetUpStartDto', CreateContestSetUpStartDtoSchema);
registerSchema('CreateContestSetUpPresetDto', CreateContestSetUpPresetDtoSchema);
registerSchema('CreateContestSetUpTypeDto', CreateContestSetUpTypeDtoSchema);
registerSchema('CreateContestSetUpResponse', CreateContestSetUpResponseSchema);
registerSchema('GetCreateContestSetUpQuery', GetCreateContestSetUpQuerySchema);
registerSchema('ContestEventContestTypeDto', ContestEventContestTypeDtoSchema);
registerSchema('ContestEventDto', ContestEventDtoSchema);
registerSchema('ContestEventGroupDto', ContestEventGroupDtoSchema);
registerSchema('ContestEventListResponse', ContestEventListResponseSchema);
registerSchema('GetChosenGameChoicesQuery', GetChosenGameChoicesQuerySchema);
registerSchema('ChosenGameChoicesResponse', ChosenGameChoicesResponseSchema);
registerSchema('ChosenGameDto', ChosenGameDtoSchema);
registerSchema('GetContestOfferingAtSlotQuery', GetContestOfferingAtSlotQuerySchema);
registerSchema('ContestOfferingAtSlotResponse', ContestOfferingAtSlotResponseSchema);
registerSchema('CreateContestMenuLeagueDto', CreateContestMenuLeagueDtoSchema);
registerSchema('CreateContestMenuSportDto', CreateContestMenuSportDtoSchema);
registerSchema('CreateContestMenuResponse', CreateContestMenuResponseSchema);
registerSchema('ContestStartDto', ContestStartDtoSchema);
registerSchema('ContestStartListResponse', ContestStartListResponseSchema);
registerSchema('EffectiveTierDto', EffectiveTierDtoSchema);
registerSchema('ContestManagementSportEventDto', ContestManagementSportEventDtoSchema);
registerSchema('ContestGamesDto', ContestGamesDtoSchema);
registerSchema('ContestManagementDetailDto', ContestManagementDetailDtoSchema);
registerSchema('ContestTemplateSlotDto', ContestTemplateSlotDtoSchema);
registerSchema('ContestConfigTemplateDto', ContestConfigTemplateDtoSchema);
registerSchema('ContestManagementResponse', ContestManagementResponseSchema);
registerSchema('SendContestEntryReminderResponse', SendContestEntryReminderResponseSchema);
registerSchema('ListContestConfigTemplatesQuery', ListContestConfigTemplatesQuerySchema);
registerSchema('ListContestConfigTemplateChoicesQuery', ListContestConfigTemplateChoicesQuerySchema);
registerSchema('ContestTypeCatalogSetupDto', ContestTypeCatalogSetupDtoSchema);
registerSchema('HowToPlayTileDto', HowToPlayTileDtoSchema);
registerSchema('HowToPlayLeagueDto', HowToPlayLeagueDtoSchema);
registerSchema('HowToPlaySportDto', HowToPlaySportDtoSchema);
registerSchema('HowToPlayCatalogResponse', HowToPlayCatalogResponseSchema);
registerSchema('ContestTypesTileDto', ContestTypesTileDtoSchema);
registerSchema('ContestTypesLeagueDto', ContestTypesLeagueDtoSchema);
registerSchema('ContestTypesSportDto', ContestTypesSportDtoSchema);
registerSchema('ContestTypesCatalogResponse', ContestTypesCatalogResponseSchema);
registerSchema('ContestConfigTemplateChoiceDto', ContestConfigTemplateChoiceDtoSchema);
registerSchema('ContestConfigTemplateChoiceListResponse', ContestConfigTemplateChoiceListResponseSchema);
registerSchema('ContestConfigTemplateListResponse', ContestConfigTemplateListResponseSchema);
registerSchema('UpdateContestConfigTemplateRequest', UpdateContestConfigTemplateRequestSchema);
registerSchema('ContestConfigTemplateResponse', ContestConfigTemplateResponseSchema);

// Each contest type's rules and the entries cap, named so a form reads their bounds from the
// generated schemas (#3162 D3): the shapes are the ones every request and answer inlines.
registerSchema('TieredContestRules', TieredContestRulesSchema);
registerSchema('ClutchCardContestRules', ClutchCardContestRulesSchema);
registerSchema('BudgetContestRules', BudgetContestRulesSchema);
registerSchema('RandomDrawContestRules', RandomDrawContestRulesSchema);
registerSchema('PickEmContestRules', PickEmContestRulesSchema);
registerSchema('SurvivorContestRules', SurvivorContestRulesSchema);
registerSchema('SquaresContestRules', SquaresContestRulesSchema);
registerSchema('MaxEntriesPerSquad', MaxEntriesPerSquadSchema);

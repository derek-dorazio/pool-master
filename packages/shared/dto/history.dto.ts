/**
 * League history (#837): the contests that went final in a championship year, for the drill-through
 * under the finish matrix, read from each contest's stored finishes so a squad's list or a matrix
 * cell's list holds exactly as many contests as the matrix counts; the All years summary; and one
 * squad's history, a year at a time and all time (#4122).
 */
import { z } from 'zod';
import { CHAMPIONSHIP_MATRIX_PLACES, ContestResultCount, CupStatus, CupTrophy, PlanFeature, RecordType, ContestType, SummaryTile, TrophyKind } from '@poolmaster/shared/domain';
import { ChampionshipPlaceDtoSchema, ChampionshipSquadDtoSchema } from './championship.dto';
import { CupPlaceDtoSchema } from './cups.dto';
import { DateTimeSchema } from './common.dto';
import { registerSchema } from './schema-registry';

const ContestYearSchema = z.number().int().min(2000).max(9999).describe('The championship year the contests count in, such as 2026: their Seasons\' year, however late they went final (#2021).');

const ListYearContestsQuerySchema = z.object({
  year: ContestYearSchema,
}).describe('Which year\'s contests to list.');
export type ListYearContestsQuery = z.infer<typeof ListYearContestsQuerySchema>;

const ListSquadCountedContestsQuerySchema = z.object({
  year: ContestYearSchema,
  place: z.number().int().min(1).max(CHAMPIONSHIP_MATRIX_PLACES).optional().describe('Only the contests the squad finished in this place: one cell of its finish matrix row.'),
}).describe('Which year\'s counted contests of the squad to list, and which cell of its matrix row.');
export type ListSquadCountedContestsQuery = z.infer<typeof ListSquadCountedContestsQuerySchema>;

const ListSquadEnteredContestsQuerySchema = z.object({
  year: ContestYearSchema,
}).describe('Which year\'s contests the squad entered to list.');
export type ListSquadEnteredContestsQuery = z.infer<typeof ListSquadEnteredContestsQuerySchema>;

const ListRecentlyFinalContestsQuerySchema = z.object({
  finishOf: z.uuid().optional().describe('The squad whose finish each listed contest carries in squadFinish: the viewer\'s team on League Home. A squad outside the league is 404 SQUAD_NOT_FOUND.'),
}).describe('Whose finish each recently final contest carries.');
export type ListRecentlyFinalContestsQuery = z.infer<typeof ListRecentlyFinalContestsQuerySchema>;

export const ContestResultSquadFinishDtoSchema = z.object({
  place: z.number().int().min(1).describe('The squad\'s place from its best entry, 1 best.'),
  tied: z.boolean().describe('Whether another squad shares this place.'),
  displayPlace: z.string().describe('The place as shown: "T2" for a shared 2nd.'),
  points: z.number().int().describe('Championship points in tenths of a point, as earned at settlement: 725 is 72.5.'),
}).describe('A squad\'s finish in one contest: the squad the list is for.');
export type ContestResultSquadFinishDto = z.infer<typeof ContestResultSquadFinishDtoSchema>;

/** What every list of final contests names one by. */
const FINISHED_CONTEST_FIELDS = {
  id: z.uuid().describe('The row\'s own id, unique in the list: the contest\'s in an open year, the closed year\'s saved record of it in a closed one.'),
  contestId: z.uuid().nullable().describe('The contest, for the link to its page; null once a closed year\'s contest no longer exists.'),
  name: z.string(),
  sportLeagueName: z.string().describe('The sports league its events are in, such as "PGA Tour".'),
  contestType: z.enum(ContestType),
  completedAt: DateTimeSchema.describe('When it went final (instant).'),
  rankedEntryCount: z.number().int().describe('Entries ranked in it; for a squares contest, every entry in it. 0 when nobody placed.'),
};

export const FinishedContestDtoSchema = z.object(FINISHED_CONTEST_FIELDS)
  .describe('One finished contest, named with its entries and not who won it.');

export const FinishedContestListResponseSchema = z.object({
  contests: z.array(FinishedContestDtoSchema).describe('Newest final first, then by name.'),
}).describe('A year\'s finished contests, for Manage contests\' History.');

export const ContestResultSummaryDtoSchema = z.object({
  ...FINISHED_CONTEST_FIELDS,
  count: z.enum(ContestResultCount).describe('COUNTED: squads placed and earned championship points. NOT_COUNTED: its places earn nothing, as the championship profile decides (#2035); not written since cup weights went (#2023). NO_RESULT: nobody placed, every event cancelled. NOT_IN_CHAMPIONSHIP: a squares contest, which never counts; its own page shows the winning boxes.'),
  winners: z.array(ChampionshipSquadDtoSchema).describe('The squads that finished 1st, several on a tie, in name order; empty when nobody placed, and for a squares contest.'),
  squadFinish: ContestResultSquadFinishDtoSchema.nullable().describe('The finish of the squad the list is for; null when it did not place, for a squares contest, and on a list for no squad.'),
}).describe('One contest that went final in the year, with who won it.');
export type ContestResultSummaryDto = z.infer<typeof ContestResultSummaryDtoSchema>;

export const SquadLatestContestsResponseSchema = z.object({
  contests: z.array(ContestResultSummaryDtoSchema).describe('The team\'s newest past contests, the ones it entered, newest first, at most three: early in a year they run back into the year before.'),
  hasMore: z.boolean().describe('Whether All would show more: a contest past these, or another year with finished contests.'),
}).describe('A team\'s latest past contests (#3135), for My team\'s Past contests before All.');

export const ContestResultListResponseSchema = z.object({
  contests: z.array(ContestResultSummaryDtoSchema).describe('Newest final first, then by name.'),
}).describe('A list of final contests.');
export type ContestResultListResponse = z.infer<typeof ContestResultListResponseSchema>;

export const ContestFinishedYearsResponseSchema = z.object({
  years: z.array(z.number().int()).describe('Each championship year the league has a completed contest in, newest first, a closed year\'s as its close saved them. Empty when none has finished.'),
}).describe('The years a league has finished contests in.');

export const HistorySummaryTileDtoSchema = z.object({
  tile: z.enum(SummaryTile).describe('MOST_CHAMPIONSHIPS: league championships won, years over only. MOST_CUPS: crowned cups won.'),
  count: z.number().int().describe('The most any squad has; 0 while nobody has any.'),
  squads: z.array(ChampionshipSquadDtoSchema).describe('Every squad holding the most, in name order; empty while nobody has any.'),
}).describe('One All years tile.');
export type HistorySummaryTileDto = z.infer<typeof HistorySummaryTileDtoSchema>;

export const HistoryCupDtoSchema = z.object({
  cupId: z.uuid(),
  sportLeagueId: z.uuid(),
  name: z.string().describe('The cup\'s name: "2026 PGA Tour Cup".'),
  status: z.enum(CupStatus),
  contestsCounted: z.number().int().describe('Its contests that counted, so the client can leave off a cup not yet on show.'),
  winners: z.array(ChampionshipSquadDtoSchema).describe('A crowned cup\'s champions; an open cup\'s leaders (1st, with points). Several on a tie, in name order.'),
}).describe('One cup of a season, with who won or leads it.');
export type HistoryCupDto = z.infer<typeof HistoryCupDtoSchema>;

export const HistoryYearDtoSchema = z.object({
  year: z.number().int(),
  isOver: z.boolean().describe('True once the league\'s year is closed (#2021); false while it is open, "so far".'),
  champions: z.array(ChampionshipSquadDtoSchema).describe('The league championship\'s 1st: its champions once the year is over, its leaders before. Empty when nothing counted.'),
  cups: z.array(HistoryCupDtoSchema).describe('The cups of the season with this year, by sports league name.'),
}).describe('One year of the league, with its champions.');
export type HistoryYearDto = z.infer<typeof HistoryYearDtoSchema>;

export const HistorySummaryDtoSchema = z.object({
  tiles: z.array(HistorySummaryTileDtoSchema).describe('In display order: most championships, most cups.'),
  years: z.array(HistoryYearDtoSchema).describe('The years with something to show, newest first: a championship champion (a leader while the year runs) or a cup that has counted a contest. Show every one; none is sent empty.'),
}).describe('The league\'s All years summary.');
export type HistorySummaryDto = z.infer<typeof HistorySummaryDtoSchema>;

export const HistorySummaryResponseSchema = z.object({
  summary: HistorySummaryDtoSchema,
}).describe('The league\'s All years summary.');
export type HistorySummaryResponse = z.infer<typeof HistorySummaryResponseSchema>;

export const GetSquadYearHistoryQuerySchema = z.object({
  year: z.number().int().min(2000).max(9999).describe('The championship year, such as 2026; the cups read are the season with this year.'),
}).describe('Which year of the squad to read.');
export type GetSquadYearHistoryQuery = z.infer<typeof GetSquadYearHistoryQuerySchema>;

export const SquadChampionshipDtoSchema = z.object({
  name: z.string().describe('The championship\'s name: "2026 Derek\'s Pool Cup".'),
  isOver: z.boolean().describe('True once the league\'s year is closed (#2021): the place is final.'),
  squadCount: z.number().int().nullable().describe('Squads in the standings a closed year saved, for "3rd of 12"; null while the year is open, where a place is shown alone.'),
  pointsBehindLeader: z.number().int().describe('Tenths of a point behind 1st; 0 for a squad in 1st.'),
  contestsCounted: z.number().int().describe('Counted contests that went final in the year, league-wide.'),
  contestsToGo: z.number().int().describe('For the current year, the league\'s open and live contests that will count once final; 0 for any other year.'),
  standing: ChampionshipPlaceDtoSchema.describe('The squad\'s row of the championship standings, as the Championship tab shows it.'),
}).describe('One squad\'s place in a championship year.');
export type SquadChampionshipDto = z.infer<typeof SquadChampionshipDtoSchema>;

export const SquadCupDtoSchema = z.object({
  cupId: z.uuid(),
  sportLeagueId: z.uuid(),
  name: z.string().describe('The cup\'s name: "2026 PGA Tour Cup".'),
  status: z.enum(CupStatus),
  contestsCounted: z.number().int().describe('The cup\'s contests that counted, so the client can leave off a cup not yet on show.'),
  squadCount: z.number().int().nullable().describe('Squads in the cup\'s standings, once the year is closed; null while it is open, where a place is shown alone.'),
  standing: CupPlaceDtoSchema.describe('The squad\'s row of the cup\'s standings.'),
}).describe('One squad\'s place in a cup.');
export type SquadCupDto = z.infer<typeof SquadCupDtoSchema>;

const LockedBySchema = z.enum(PlanFeature).nullable().describe('The feature the league lacks that keeps the section off: not in its plan, or switched off by a commissioner (the league\'s `planEntitlements.switchedOff` says which). The section is then empty and shows the feature\'s note. Null when the section is on.');

const SquadYearHistoryDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string().describe('The squad\'s current name.'),
  year: z.number().int(),
  isOver: z.boolean().describe('True once the league\'s year is closed (#2021): its places are final. False while it is open, "so far".'),
  championship: z.object({
    lockedBy: LockedBySchema,
    place: SquadChampionshipDtoSchema.nullable().describe('Its championship row; null when locked, and for an inactive squad that placed in nothing that year.'),
  }).describe('The squad in the league championship of the year.'),
  cups: z.object({
    lockedBy: LockedBySchema,
    places: z.array(SquadCupDtoSchema).describe('Every cup of the season the squad has a row in, by sports league name; empty when locked.'),
  }).describe('The squad in the year\'s cups.'),
  contests: z.object({
    areCounted: z.boolean().describe('True when the list is the contests that counted in the championship and the squad placed in, as its finish matrix counts them. False when the league has no championship: then every final contest the squad entered.'),
    results: z.array(ContestResultSummaryDtoSchema).describe('Newest final first, then by name, each with the squad\'s finish.'),
  }).describe('The squad\'s contests of the year, for every member whatever the plan.'),
}).describe('One squad\'s year, for its Team history page: each section on, or locked by the feature the league lacks.');
export type SquadYearHistoryDto = z.infer<typeof SquadYearHistoryDtoSchema>;

export const SquadYearHistoryResponseSchema = z.object({
  squadYearHistory: SquadYearHistoryDtoSchema,
}).describe('One squad\'s year.');

export const SquadMedalsDtoSchema = z.object({
  firsts: z.number().int().describe('Contests the squad finished 1st in, every year, counted or not.'),
  seconds: z.number().int().describe('Contests it finished 2nd in, every year, counted or not.'),
  thirds: z.number().int().describe('Contests it finished 3rd in, every year, counted or not.'),
  topTens: z.number().int().describe('Contests it finished in the top ten in, every year, counted or not.'),
}).describe('A squad\'s medals over every contest it placed in, counted toward the championship or not ("All contests"), all time.');
export type SquadMedalsDto = z.infer<typeof SquadMedalsDtoSchema>;

export const SquadTrophyDtoSchema = z.object({
  kind: z.enum(TrophyKind).describe('CHAMPIONSHIP for a league championship year that is over, CUP for a crowned cup.'),
  year: z.number().int(),
  trophy: z.enum(CupTrophy).describe('The place it was won for: CHAMPION, RUNNER_UP or THIRD, shared on a tie.'),
  name: z.string().describe('What it was won in: "2025 Derek\'s Pool Cup" or "2025 NFL Cup".'),
  cupId: z.uuid().nullable().describe('The cup, for a cup trophy; null for a championship.'),
  sportLeagueId: z.uuid().nullable().describe('The cup\'s sports league, for a cup trophy; null for a championship.'),
}).describe('One trophy on a squad\'s shelf.');
export type SquadTrophyDto = z.infer<typeof SquadTrophyDtoSchema>;

export const PerpetualTrophyPlateDtoSchema = z.object({
  seasonId: z.uuid().describe('The Season the plate is for.'),
  seasonName: z.string().describe('The Season\'s name, such as "2025-26".'),
  year: z.number().int().describe('The Season\'s championship year, which orders the plates.'),
  winners: z.array(ChampionshipSquadDtoSchema).describe('Every squad that won one of them, in name order: its 1st place squads, every one on a tie, or for squares the squad holding the final-score box. Empty when nobody placed.'),
}).describe('One plate of a perpetual trophy: a Season\'s winners.');
export type PerpetualTrophyPlateDto = z.infer<typeof PerpetualTrophyPlateDtoSchema>;

export const PerpetualTrophyDtoSchema = z.object({
  templateId: z.uuid().describe('The contest setup (template) the trophy\'s contests are made from: with `slotDefinitionIds`, the trophy\'s key.'),
  slotDefinitionIds: z.array(z.uuid()).describe('For a ONE_SLOT setup, the slot definitions its contests cover (the Masters tiered and the Memorial tiered are two trophies); empty for a bracket or season-long pool, keyed by its template alone.'),
  name: z.string().describe('The trophy\'s name, built by the API: what it is run on (the slot\'s proper name, else its event, else its sports league) and then its setup\'s name, such as "Masters Tiered: 1 golfer per tier", so two setups on one slot never share a name.'),
  sportLeagueName: z.string(),
  contestType: z.enum(ContestType),
  plates: z.array(PerpetualTrophyPlateDtoSchema).describe('Newest Season first; a Season the league did not run it has no plate.'),
}).describe('A perpetual trophy: a contest setup the league runs Season after Season, from its first Season.');
export type PerpetualTrophyDto = z.infer<typeof PerpetualTrophyDtoSchema>;

const SquadPerpetualPlateDtoSchema = z.object({
  trophy: PerpetualTrophyDtoSchema.omit({ plates: true }).describe('The perpetual trophy the plate is on.'),
  plate: PerpetualTrophyPlateDtoSchema,
}).describe('One perpetual trophy plate a squad\'s name is on (#3140).');

export const RecordHolderDtoSchema = z.object({
  squad: ChampionshipSquadDtoSchema,
  year: z.number().int().nullable().describe('The year it was set in, for MOST_WINS_IN_A_YEAR, BIGGEST_FIELD_WON and the year a run ended (BACK_TO_BACK_CHAMPIONS, LONGEST_PODIUM_RUN, REPEAT_WINNER); null for an all-time count.'),
  contestId: z.uuid().nullable().describe('The contest won, for BIGGEST_FIELD_WON, or the last year\'s contest of a REPEAT_WINNER run; null otherwise.'),
  contestName: z.string().nullable().describe('That contest\'s name; null otherwise.'),
}).describe('One holder of a record value.');
export type RecordHolderDto = z.infer<typeof RecordHolderDtoSchema>;

export const RecordStandDtoSchema = z.object({
  value: z.number().int().describe('Championships, years in a row, wins, contests in a row or ranked entries, by the record\'s type.'),
  holders: z.array(RecordHolderDtoSchema).describe('Every holder of the value, in squad name order, then newest year first.'),
}).describe('One value of a record and who holds it.');
export type RecordStandDto = z.infer<typeof RecordStandDtoSchema>;

export const RecordDtoSchema = z.object({
  type: z.enum(RecordType).describe('MOST_CHAMPIONSHIPS (years over only), BACK_TO_BACK_CHAMPIONS (two or more in consecutive years), MOST_WINS_IN_A_YEAR, MOST_WINS_ALL_TIME, LONGEST_PODIUM_RUN (contests in a row in 1st to 3rd, of those the squad placed in, in settlement order) or BIGGEST_FIELD_WON (the win with the most ranked entries); then the Hall of Lame, left out when the league hides it: MOST_RUNNER_UPS (2nd places), MOST_FOURTHS (4th places), MOST_LAST_PLACES (the worst place among the squads, in contests of three or more squads) or LONGEST_DROUGHT (contests in a row placed in without a win, past or still running).'),
  isHallOfLame: z.boolean().describe('True for a Hall of Lame record (MOST_RUNNER_UPS, MOST_FOURTHS, MOST_LAST_PLACES, LONGEST_DROUGHT), which screens list apart from the record book; decided by the API.'),
  best: RecordStandDtoSchema,
  nextBest: RecordStandDtoSchema.nullable().describe('The next value down and its holders; null when nobody else has one.'),
}).describe('One record of the league\'s record book.');
export type RecordDto = z.infer<typeof RecordDtoSchema>;

export const RecordListResponseSchema = z.object({
  records: z.array(RecordDtoSchema).describe('Every record somebody holds, in RecordType order; a record nobody holds yet is left out.'),
}).describe('The league\'s record book.');
export type RecordListResponse = z.infer<typeof RecordListResponseSchema>;

export const PerpetualTrophyListResponseSchema = z.object({
  trophies: z.array(PerpetualTrophyDtoSchema).describe('In sports league, name and setup name order.'),
}).describe('The league\'s perpetual trophies.');
export type PerpetualTrophyListResponse = z.infer<typeof PerpetualTrophyListResponseSchema>;

const RecurringContestFinishDtoSchema = z.object({
  id: z.uuid().describe('The finish\'s contest as the list tells rows apart: the contest\'s id in an open year, the closed year\'s saved record of it in a closed one.'),
  contestId: z.uuid().nullable().describe('The contest the squad finished in, for the link to its page; null once a closed year\'s contest no longer exists.'),
  place: z.number().int().min(1).describe('The squad\'s place from its best entry, 1 best.'),
  tied: z.boolean().describe('Whether another squad shares this place.'),
  rankedEntryCount: z.number().int().min(0).describe('Entries ranked in the contest.'),
}).describe('A squad\'s finish in one Season\'s contest of a recurring contest.');

const RecurringContestSeasonDtoSchema = z.object({
  seasonId: z.uuid(),
  seasonName: z.string().describe('The Season\'s name, such as "2025-26".'),
  year: z.number().int().describe('The Season\'s championship year.'),
  finishes: z.array(RecurringContestFinishDtoSchema).describe('The squad\'s finish in each of the Season\'s contests of it, usually one; empty when the squad did not play.'),
}).describe('One Season the league ran a recurring contest, and how the squad did.');

const RecurringContestHistoryDtoSchema = z.object({
  templateId: z.uuid().describe('The contest setup (template): with `slotDefinitionIds`, the recurring contest\'s key, the same as its perpetual trophy\'s.'),
  slotDefinitionIds: z.array(z.uuid()).describe('For a ONE_SLOT setup, the slot definitions its contests cover; empty for one keyed by its template alone.'),
  name: z.string().describe('Its name, as its perpetual trophy is named, such as "Masters Tiered: 1 golfer per tier".'),
  contestType: z.enum(ContestType),
  seasons: z.array(RecurringContestSeasonDtoSchema).describe('Every Season the league ran it, newest first; a Season it did not run is left out.'),
}).describe('A contest the league runs Season after Season, with a squad\'s place in each.');

const RecurringSportLeagueDtoSchema = z.object({
  sportLeagueId: z.uuid(),
  sportLeagueName: z.string(),
  recurringContests: z.array(RecurringContestHistoryDtoSchema).describe('Its recurring contests with finishes, in name order.'),
}).describe('A sport league the league runs recurring contests in.');
export type RecurringSportLeagueDto = z.infer<typeof RecurringSportLeagueDtoSchema>;

const HeldRecordDtoSchema = z.object({
  type: z.enum(RecordType).describe('The record, as `listRecords` names it.'),
  value: z.number().int().describe('Its best value: championships, years in a row, wins, contests in a row or ranked entries, by the record\'s type.'),
  holdings: z.array(z.object({
    year: RecordHolderDtoSchema.shape.year,
    contestName: RecordHolderDtoSchema.shape.contestName,
  }).describe('One time the squad set the value.')).min(1).describe('Each time the squad set it, newest year first.'),
}).describe('One record a squad holds, outright or shared.');
export type HeldRecordDto = z.infer<typeof HeldRecordDtoSchema>;

const PlaceShownDtoSchema = z.object({
  position: z.number().int().min(1).describe('1 best.'),
  tied: z.boolean().describe('Whether another squad shares it.'),
}).describe('A place in a championship or a cup.');

const SquadYearLineDtoSchema = z.object({
  year: z.number().int(),
  isOver: z.boolean().describe('True once the league\'s year is closed (#2021); false while it is open, "so far".'),
  championship: z.object({
    place: PlaceShownDtoSchema,
    squadCount: SquadChampionshipDtoSchema.shape.squadCount,
  }).nullable().describe('Its championship place; null when it placed in nothing that counted, or the league has no championship.'),
  cups: z.array(z.object({
    cupId: z.uuid(),
    name: z.string().describe('The cup\'s name: "2025 NFL Cup".'),
    place: PlaceShownDtoSchema,
    trophy: z.enum(CupTrophy).nullable().describe('The trophy it took from a crowned cup; null for none.'),
  })).describe('The cups it placed in, by sports league name; empty when the league has no cups.'),
}).describe('One year a squad placed in.');
export type SquadYearLineDto = z.infer<typeof SquadYearLineDtoSchema>;

const SquadAllTimeHistoryDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string().describe('The squad\'s current name.'),
  trophyCase: z.object({
    lockedBy: LockedBySchema,
    medals: SquadMedalsDtoSchema.nullable().describe('Null when locked.'),
    trophies: z.array(SquadTrophyDtoSchema).describe('Newest year first; within a year the championship first, then cups by sports league name.'),
    plates: z.array(SquadPerpetualPlateDtoSchema).describe('Every perpetual trophy plate the squad\'s name is on (`listPerpetualTrophies`), newest Season first, then in the trophies\' order; a client keeps this order.'),
  }).describe('Its contest medals, the championships and cups it finished on the podium of, and its perpetual trophy plates.'),
  recurringContests: z.object({
    lockedBy: LockedBySchema,
    sportLeagues: z.array(RecurringSportLeagueDtoSchema).describe('In sport league name order; only those with a recurring contest that has finishes.'),
  }).describe('Its place, Season by Season, in each contest the league runs again every Season (#1996).'),
  records: z.object({
    lockedBy: LockedBySchema,
    held: z.array(HeldRecordDtoSchema).describe('In RecordType order; empty when it holds none.'),
  }).describe('The league records it holds, as `listRecords` ranks them.'),
  years: z.object({
    lockedBy: LockedBySchema,
    placed: z.array(SquadYearLineDtoSchema).describe('Newest first; a year it placed in nothing is left out.'),
  }).describe('Each year it placed in, one line a year.'),
}).describe('A squad\'s history over every year of the league, for its All time page: each section on, or locked by the feature the league lacks.');
export type SquadAllTimeHistoryDto = z.infer<typeof SquadAllTimeHistoryDtoSchema>;

export const SquadAllTimeHistoryResponseSchema = z.object({
  squadAllTimeHistory: SquadAllTimeHistoryDtoSchema,
}).describe('A squad\'s history over every year of the league.');

registerSchema('ListYearContestsQuery', ListYearContestsQuerySchema);
registerSchema('ListSquadCountedContestsQuery', ListSquadCountedContestsQuerySchema);
registerSchema('ListSquadEnteredContestsQuery', ListSquadEnteredContestsQuerySchema);
registerSchema('ListRecentlyFinalContestsQuery', ListRecentlyFinalContestsQuerySchema);
registerSchema('SquadLatestContestsResponse', SquadLatestContestsResponseSchema);
registerSchema('RecurringContestFinishDto', RecurringContestFinishDtoSchema);
registerSchema('RecurringContestSeasonDto', RecurringContestSeasonDtoSchema);
registerSchema('RecurringContestHistoryDto', RecurringContestHistoryDtoSchema);
registerSchema('RecurringSportLeagueDto', RecurringSportLeagueDtoSchema);
registerSchema('ContestResultSquadFinishDto', ContestResultSquadFinishDtoSchema);
registerSchema('FinishedContestDto', FinishedContestDtoSchema);
registerSchema('FinishedContestListResponse', FinishedContestListResponseSchema);
registerSchema('ContestResultSummaryDto', ContestResultSummaryDtoSchema);
registerSchema('ContestResultListResponse', ContestResultListResponseSchema);
registerSchema('ContestFinishedYearsResponse', ContestFinishedYearsResponseSchema);
registerSchema('HistorySummaryTileDto', HistorySummaryTileDtoSchema);
registerSchema('HistoryCupDto', HistoryCupDtoSchema);
registerSchema('HistoryYearDto', HistoryYearDtoSchema);
registerSchema('HistorySummaryDto', HistorySummaryDtoSchema);
registerSchema('HistorySummaryResponse', HistorySummaryResponseSchema);
registerSchema('GetSquadYearHistoryQuery', GetSquadYearHistoryQuerySchema);
registerSchema('SquadChampionshipDto', SquadChampionshipDtoSchema);
registerSchema('SquadCupDto', SquadCupDtoSchema);
registerSchema('SquadMedalsDto', SquadMedalsDtoSchema);
registerSchema('SquadTrophyDto', SquadTrophyDtoSchema);
registerSchema('RecordHolderDto', RecordHolderDtoSchema);
registerSchema('RecordStandDto', RecordStandDtoSchema);
registerSchema('RecordDto', RecordDtoSchema);
registerSchema('RecordListResponse', RecordListResponseSchema);
registerSchema('PerpetualTrophyPlateDto', PerpetualTrophyPlateDtoSchema);
registerSchema('SquadPerpetualPlateDto', SquadPerpetualPlateDtoSchema);
registerSchema('PerpetualTrophyDto', PerpetualTrophyDtoSchema);
registerSchema('PerpetualTrophyListResponse', PerpetualTrophyListResponseSchema);
registerSchema('SquadYearHistoryDto', SquadYearHistoryDtoSchema);
registerSchema('SquadYearHistoryResponse', SquadYearHistoryResponseSchema);
registerSchema('HeldRecordDto', HeldRecordDtoSchema);
registerSchema('SquadYearLineDto', SquadYearLineDtoSchema);
registerSchema('SquadAllTimeHistoryDto', SquadAllTimeHistoryDtoSchema);
registerSchema('SquadAllTimeHistoryResponse', SquadAllTimeHistoryResponseSchema);

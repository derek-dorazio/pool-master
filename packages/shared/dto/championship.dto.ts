/**
 * The league championship (#863): every counted contest of every sport, in its championship year
 * (its Season's year, #2021), named by the league's cup name ("2026 Derek's Pool Cup"). Each squad's
 * finish is stored at settlement; its points are worked out from the year's points profile (#2035).
 */
import { z } from 'zod';
import {
  CHAMPIONSHIP_MATRIX_PLACES,
  ChampionshipCounting,
  ChampionshipTile,
  ChampionshipYearStatus,
  ContestStatus,
  CUSTOM_POINTS_MAX,
  CUSTOM_POINTS_MAX_PLACES,
  PodiumPlace,
  PointsProfileKind,
  PointsSource,
  SlotKind,
  SquadStatus,
  TeamIconKey,
  type TeamIconKey as TeamIconKeyValue,
} from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

const TeamIconKeyValues = Object.values(TeamIconKey) as [TeamIconKeyValue, ...TeamIconKeyValue[]];
const SquadStatusValues = Object.values(SquadStatus) as [SquadStatus, ...SquadStatus[]];

export const ChampionshipSquadDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string().describe('The squad\'s current name.'),
  squadIconKey: z.enum(TeamIconKeyValues).describe('The squad\'s built-in team icon.'),
}).describe('A squad named on the championship: a leader, a champion or a tile holder.');
export type ChampionshipSquadDto = z.infer<typeof ChampionshipSquadDtoSchema>;

export const ChampionshipPlaceDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string().describe('The squad\'s current name.'),
  squadIconKey: z.enum(TeamIconKeyValues).describe('The squad\'s built-in team icon.'),
  squadStatus: z.enum(SquadStatusValues).describe('The squad\'s status: INACTIVE for one shown because it placed in a counted contest of the year.'),
  position: z.number().int().min(1).describe('Place in the championship, 1 best. Squads equal on points, 1sts and 2nds share it.'),
  tied: z.boolean().describe('Whether another squad shares this place.'),
  displayPosition: z.string().describe('The place as shown: "T2" for a shared 2nd.'),
  points: z.number().int().describe('Points in tenths of a point: 725 is 72.5. Show to one decimal.'),
  finishes: z.array(z.number().int()).length(CHAMPIONSHIP_MATRIX_PLACES).describe('The finish matrix row: how many counted contests the squad finished 1st, 2nd ... 10th in; index 0 counts 1sts. Its length is the championship\'s `matrixPlaces`.'),
  podiums: z.number().int().describe('Counted contests finished 1st, 2nd or 3rd.'),
  topTens: z.number().int().describe('Counted contests finished in the top ten.'),
  played: z.number().int().describe('Counted contests the squad placed in.'),
  movement: z.number().int().nullable().describe('Places gained (positive) or lost (negative) since before the year\'s latest counted contest went final; null until two contests have counted, and once the year is over.'),
}).describe('One squad\'s place in a championship year. Every active squad has one, at 0 until it places.');
export type ChampionshipPlaceDto = z.infer<typeof ChampionshipPlaceDtoSchema>;

const ChampionshipStandingRowDtoSchema = ChampionshipPlaceDtoSchema.extend({
  podiumPlace: z.enum(PodiumPlace).nullable().describe('Its place on the podium, FIRST, SECOND or THIRD, which squads sharing a place share: FIRST is who leads, or won once the year is over. Null below 3rd and at 0 points, so nobody leads until a contest has counted. Show who leads, won or is on the podium from this; never from `position` and `points`.'),
  leadMargin: z.number().int().nullable().describe('How far the one squad in 1st is ahead of the next, in tenths of a point; 0 when only a tie-break separates them. Null on every other row, while 1st is shared, and when no other squad is listed.'),
}).describe('One squad\'s row of a championship year\'s standings, with its podium place.');
export type ChampionshipStandingRowDto = z.infer<typeof ChampionshipStandingRowDtoSchema>;

export const ChampionshipTileDtoSchema = z.object({
  tile: z.enum(ChampionshipTile).describe('Which count the tile leads on: 1sts, 2nds, 3rds, podiums (1st to 3rd), top-ten finishes or contests played.'),
  count: z.number().int().describe('The most any squad has; 0 while nobody has any.'),
  squads: z.array(ChampionshipSquadDtoSchema).describe('Every squad holding the most, in standings order; empty while nobody has any.'),
}).describe('One medal tile.');
export type ChampionshipTileDto = z.infer<typeof ChampionshipTileDtoSchema>;

export const ChampionshipDtoSchema = z.object({
  leagueId: z.uuid(),
  year: z.number().int().describe('The championship year its contests count in: their Seasons\' year, however late they went final (#2021).'),
  cupName: z.string().describe('The league\'s cup name, such as "Derek\'s Pool Cup".'),
  name: z.string().describe('The championship\'s name: the year and the cup name, "2026 Derek\'s Pool Cup".'),
  isOver: z.boolean().describe('True once the league\'s year is closed (#2021): every contest in it final and every Season slot of it played. The standings are then final and 1st is the champion. False while it is open: 1st is the leader.'),
  contestsCounted: z.number().int().describe('Counted contests that went final in the year.'),
  contestsToGo: z.number().int().describe('For the current year, the league\'s open and live contests that will count once final; 0 for any other year.'),
  matrixPlaces: z.number().int().describe('How many places the finish matrix has columns for (1st to 10th), the length of each standing\'s `finishes`.'),
  standings: z.array(ChampionshipStandingRowDtoSchema).describe('Best first; squads sharing a place in name order.'),
  tiles: z.array(ChampionshipTileDtoSchema).describe('The medal tiles, in display order: 1sts, 2nds, 3rds, podiums, top tens, played.'),
}).describe('One year of the league championship.');
export type ChampionshipDto = z.infer<typeof ChampionshipDtoSchema>;

export const ChampionshipResponseSchema = z.object({
  championship: ChampionshipDtoSchema,
}).describe('One championship year.');
export type ChampionshipResponse = z.infer<typeof ChampionshipResponseSchema>;

const ChampionshipClosingSlotDtoSchema = z.object({
  sportLeagueId: z.uuid(),
  sportLeagueName: z.string().describe('What screens call the sport league, such as "NFL".'),
  key: z.string().describe('The slot definition\'s code in its league, such as FINAL; an identifier nothing parses.'),
  name: z.string().nullable().describe('The league\'s proper name for the slot, such as "Super Bowl", or a test slot\'s label; null: screens use the word for its kind.'),
  slotKind: z.enum(SlotKind).describe('What kind of slot it is, for the word a screen shows when it has no name.'),
  weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  startsAt: z.iso.datetime().nullable().describe('The earliest start of its games; for one stated as a day only, when that day begins in the sport league\'s time zone. Null until the sync has placed one.'),
  endsAt: z.iso.datetime().nullable().describe('When its play is over; for an end stated as a day only, when that day ends in the sport league\'s time zone, which is midnight of the next day, so show `lastDay` and not this. Null until the sync has placed one.'),
  lastDay: z.iso.date().nullable().describe('The day it is played until (2026-02-08), when its end, or with no end its start, is stated as a day only: show this day as it is, in every time zone. Null when a time is stated, or no date: show `endsAt`, else `startsAt`.'),
}).describe('A sport league\'s last Season slot of the year still to finish: the year closes after it, once its contests are final.');

const ChampionshipCalendarContestDtoSchema = z.object({
  contestId: z.uuid(),
  name: z.string().describe('The contest\'s name.'),
}).describe('A contest of the year not yet final.');

const ChampionshipCalendarYearDtoSchema = z.object({
  championshipYear: z.number().int().describe('The championship year, such as 2026.'),
  isClosed: z.boolean().describe('True once the year is closed for good (#2021): every contest in it final and every Season slot of it finished. A closed year never reopens.'),
  settlesAt: z.iso.datetime().nullable().describe('When an open year settles (#2666): its last real game\'s end plus that league\'s stat correction window. Null once the league closed it, and while a game of the year has no date yet. The year closes at the first hourly check past it with its contests all final.'),
  closesAfter: z.array(ChampionshipClosingSlotDtoSchema).describe('What holds an open year open: each sport league\'s last slot of the year still to finish, earliest first and an undated one last. Empty once closed, and when only contests hold it.'),
  unfinishedContests: z.array(ChampionshipCalendarContestDtoSchema).describe('The year\'s counted contests not yet final, oldest first; empty once closed. One in Set up (DRAFT) is listed only to the league\'s commissioners and root admins.'),
}).describe('One championship year of the league, open or closed.');

const ChampionshipYearWaitingContestDtoSchema = z.object({
  contestId: z.uuid(),
  name: z.string().describe('The contest\'s name.'),
  status: z.enum(ContestStatus).describe('Where it stands: not yet COMPLETED.'),
  leagueId: z.uuid(),
  leagueName: z.string().describe('The league it is in.'),
}).describe('A counted contest of the year not yet final, which holds an open year past its settle date.');

const ChampionshipYearAdminDtoSchema = z.object({
  year: z.number().int().describe('The championship year, such as 2026.'),
  status: z.enum(ChampionshipYearStatus).describe('OPEN while it is played and until its contests are final; CLOSING once the hourly year check has queued every league\'s year end, from when nothing changes its events or results (409 CHAMPIONSHIP_YEAR_CLOSED); SETTLED once every league with a final contest in it has closed it.'),
  settlesAt: z.iso.datetime().nullable().describe('When it settles (#2666): its latest real slot end plus that league\'s stat correction window. Null while a real slot of it has no end date, and for a year with no Season.'),
  settledAt: z.iso.datetime().nullable().describe('When the year check settled it; null while OPEN or CLOSING.'),
  waitingOn: z.array(ChampionshipYearWaitingContestDtoSchema).describe('The counted contests of a year not yet SETTLED that are not final, oldest first, drafts that can never open left out; empty once SETTLED. Past the settle date these hold it open.'),
}).describe('One global championship year, as the root admin reads it.');

const ChampionshipYearAdminListResponseSchema = z.object({
  championshipYears: z.array(ChampionshipYearAdminDtoSchema).describe('Every championship year, newest first.'),
}).describe('The global championship years (#2666).');
export type ChampionshipYearAdminListResponse = z.infer<typeof ChampionshipYearAdminListResponseSchema>;
export type ChampionshipYearAdminDto = z.infer<typeof ChampionshipYearAdminDtoSchema>;

const ChampionshipCalendarResponseSchema = z.object({
  currentYear: z.number().int().nullable().describe('The year the league is in now, which Championships opens on: the earliest open year with a live contest, else its earliest open year, else the earliest current Season year of an active sport league that it has not closed. Never the calendar year. Null only when there is none.'),
  years: z.array(ChampionshipCalendarYearDtoSchema).describe('Every year the league has a counted contest in, every closed year and the current year, newest first: what the year pickers list, whatever the league\'s plan.'),
}).describe('The league\'s championship years, open and closed, and the one it is in now (#2021).');

export const CurrentChampionshipYearResponseSchema = z.object({
  currentYear: ChampionshipCalendarResponseSchema.shape.currentYear,
}).describe('The championship year the league is in now, the one its calendar names (#3979).');

export type ChampionshipCalendarResponse = z.infer<typeof ChampionshipCalendarResponseSchema>;

export const PointsProfilePlaceDtoSchema = z.object({
  place: z.number().int().min(1).describe('The finishing place, 1 best.'),
  points: z.number().int().min(0).describe('Whole points the place earns.'),
}).describe('What one place earns on a points profile.');

const PointsProfileOptionDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The profile\'s key, such as STANDARD, which its display strings are keyed by.'),
  kind: z.enum(PointsProfileKind).describe('TABLE: each place\'s points from `places`, then `pointsAfterTable` for every place after them. FIELD_BEATEN: one point per entry finished behind, plus one.'),
  pointsAfterTable: z.number().int().describe('A TABLE profile\'s points for every place after `places`: 5 on Standard, else 0.'),
  places: z.array(PointsProfilePlaceDtoSchema).describe('A TABLE profile\'s places, 1st first; empty for FIELD_BEATEN.'),
  preview: z.array(PointsProfilePlaceDtoSchema).describe('What the first places earn, 1st first, in a field of the list\'s `previewEntryCount`: the settings preview.'),
}).describe('A platform points profile a league can pick: a table of what each finishing place earns in cups and the championship. Profiles never change.');
export type PointsProfileOptionDto = z.infer<typeof PointsProfileOptionDtoSchema>;

/** The two ways a league's points are chosen (#4267), each with its one key: what the settings read answers and their save sends. */
export const PickedPointsShape = {
  pointsSource: z.literal(PointsSource.PROFILE).describe('The league scores on a platform points profile.'),
  platformPointsProfileId: z.uuid().describe('The platform points profile, one of `pointsProfiles` on the championship profiles list.'),
};
export const CustomPointsShape = {
  pointsSource: z.literal(PointsSource.CUSTOM).describe('The league scores on its own points.'),
  customPoints: z.array(z.number().int().min(0).max(CUSTOM_POINTS_MAX)).min(1).max(CUSTOM_POINTS_MAX_PLACES)
    .describe('The league\'s own points, 1st place first, never more for a place than for the one above it; every place after the last earns 0.'),
};
const LeaguePointsDtoSchema = z.discriminatedUnion('pointsSource', [z.object(PickedPointsShape), z.object(CustomPointsShape)])
  .describe('What the league\'s open cups and open championship year score on, in the form the championship settings save takes it.');

const ChampionshipProfileDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The profile\'s key, such as ALL_CONTESTS, which its display strings are keyed by.'),
  counting: z.enum(ChampionshipCounting).describe('Which finishes the championship counts: every contest\'s, or only those of contests that count in a sports league cup.'),
  countedContestCount: z.number().int().describe('How many of the year\'s final contests the championship would count under this profile: the "12" of "12 of 15 contests".'),
}).describe('A championship profile: which finishes the league championship counts. Medals, records and the Hall of Lame count every finish whichever is picked.');
export type ChampionshipProfileDto = z.infer<typeof ChampionshipProfileDtoSchema>;

export const ChampionshipProfilesResponseSchema = z.object({
  pointsProfiles: z.array(PointsProfileOptionDtoSchema).describe('Every platform points profile, by code: what the league can pick in place of its own points.'),
  currentPoints: LeaguePointsDtoSchema,
  championshipProfiles: z.array(ChampionshipProfileDtoSchema).describe('Every championship profile.'),
  finalContestCount: z.number().int().describe('The year\'s final contests that can count in the championship (squares never do): the "15" of "12 of 15 contests".'),
  previewEntryCount: z.number().int().describe('The field each profile\'s preview is scored in, since FIELD_BEATEN\'s points depend on how many entered.'),
  customPointsMaxPlaces: z.number().int().describe(`The most places custom points can list (${String(CUSTOM_POINTS_MAX_PLACES)}); a save with more is refused with 400.`),
  customPointsMax: z.number().int().describe(`The most whole points one place can earn on custom points (${String(CUSTOM_POINTS_MAX)}); a save above it is refused with 400.`),
}).describe('The league\'s choices for its championship settings: the points profiles and championship profiles it can pick, with what each covers this year, the points it is on now, and the bounds custom points must keep.');
export type ChampionshipProfilesResponse = z.infer<typeof ChampionshipProfilesResponseSchema>;

registerSchema('PointsProfilePlaceDto', PointsProfilePlaceDtoSchema);
registerSchema('PointsProfileOptionDto', PointsProfileOptionDtoSchema);
registerSchema('LeaguePointsDto', LeaguePointsDtoSchema);
registerSchema('ChampionshipProfileDto', ChampionshipProfileDtoSchema);
registerSchema('ChampionshipProfilesResponse', ChampionshipProfilesResponseSchema);
registerSchema('ChampionshipSquadDto', ChampionshipSquadDtoSchema);
registerSchema('ChampionshipPlaceDto', ChampionshipPlaceDtoSchema);
registerSchema('ChampionshipStandingRowDto', ChampionshipStandingRowDtoSchema);
registerSchema('ChampionshipTileDto', ChampionshipTileDtoSchema);
registerSchema('ChampionshipDto', ChampionshipDtoSchema);
registerSchema('ChampionshipResponse', ChampionshipResponseSchema);
registerSchema('ChampionshipClosingSlotDto', ChampionshipClosingSlotDtoSchema);
registerSchema('ChampionshipYearWaitingContestDto', ChampionshipYearWaitingContestDtoSchema);
registerSchema('ChampionshipYearAdminDto', ChampionshipYearAdminDtoSchema);
registerSchema('ChampionshipYearAdminListResponse', ChampionshipYearAdminListResponseSchema);
registerSchema('ChampionshipCalendarContestDto', ChampionshipCalendarContestDtoSchema);
registerSchema('ChampionshipCalendarYearDto', ChampionshipCalendarYearDtoSchema);
registerSchema('CurrentChampionshipYearResponse', CurrentChampionshipYearResponseSchema);
registerSchema('ChampionshipCalendarResponse', ChampionshipCalendarResponseSchema);

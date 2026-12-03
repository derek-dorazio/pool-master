/**
 * Pieces every league email's data is built from: how a reader is named, and the links into the
 * web app. One copy, so every email names people and links to a contest the same way.
 */

import {
  buildEventPagePath,
  emailFormatImagePath,
  sportHeaderImagePath,
  type EventPageAddress,
  formatContestTypeName,
  type ContestType,
  type SportEvent,
  type User,
} from '@poolmaster/shared/domain';
import type { EmailContestFormat, EmailEventHeader } from './system-email-templates';

/** The reader's full name, else their username, else their address. */
export function formatUserName(user: Pick<User, 'firstName' | 'lastName' | 'username' | 'email'>): string {
  const fullName = [user.firstName, user.lastName]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ');
  return fullName || user.username || user.email;
}

/** The league's home page. */
export function buildLeagueHomeUrl(appBaseUrl: string, leagueCode: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}/league/${encodeURIComponent(leagueCode)}`;
}

/** Where a league invitation is accepted. */
export function buildLeagueInviteUrl(appBaseUrl: string, inviteCode: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}/invite/${encodeURIComponent(inviteCode)}`;
}

/** Where a co-owner invitation is accepted. */
export function buildSquadOwnerInviteUrl(appBaseUrl: string, inviteCode: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}/team-invite/${encodeURIComponent(inviteCode)}`;
}

/**
 * The contest's page in its league: who has entered while entries are open, and its leaderboard
 * once it is live (#1739). Where every email about a contest sends its reader first.
 */
export function buildContestUrl(appBaseUrl: string, leagueCode: string, contestId: string): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/contests/${encodeURIComponent(contestId)}`;
}

/**
 * The contest's page opened at one entry (#1762): its row opened on the leaderboard, its bracket
 * in its dialog, its boxes marked on a squares board. For an email line that names one of the
 * reader's entries. Before the event starts the page opens only the viewer's own entries.
 */
export function buildContestEntryUrl(appBaseUrl: string, leagueCode: string, contestId: string, entryId: string): string {
  return `${buildContestUrl(appBaseUrl, leagueCode, contestId)}?entry=${encodeURIComponent(entryId)}`;
}

/** One entry's pick screen, where its owner changes it while picks are open. */
export function buildEntryUrl(appBaseUrl: string, leagueCode: string, contestId: string, entryId: string): string {
  return `${buildContestUrl(appBaseUrl, leagueCode, contestId)}/entries/${encodeURIComponent(entryId)}`;
}

/** The league's contests page for its commissioners. */
export function buildLeagueAdminContestsUrl(appBaseUrl: string, leagueCode: string): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/admin/contests`;
}

/** The league's Members and owners page for its commissioners. */
export function buildLeagueMembersAdminUrl(appBaseUrl: string, leagueCode: string): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/admin/teams`;
}

/** The league's Plan page for its commissioners. */
export function buildLeaguePlanUrl(appBaseUrl: string, leagueCode: string): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/admin/plan`;
}

/** Create contest, started on one contest template and one event when given. */
export function buildCreateContestUrl(
  appBaseUrl: string,
  leagueCode: string,
  start: { templateId?: string; sportEventId?: string; startingSlotId?: string } = {},
): string {
  const url = `${buildLeagueAdminContestsUrl(appBaseUrl, leagueCode)}/new`;
  const query = new URLSearchParams();
  if (start.templateId !== undefined) query.set('template', start.templateId);
  if (start.sportEventId !== undefined) query.set('event', start.sportEventId);
  if (start.startingSlotId !== undefined) query.set('slot', start.startingSlotId);
  const search = query.toString();
  return search === '' ? url : `${url}?${search}`;
}

/** An event page, where a fan sees every way to play the event. */
export function buildEventPageUrl(appBaseUrl: string, page: Pick<EventPageAddress, 'sportUrlSegment' | 'urlSegment'>): string {
  return `${appBaseUrl.replace(/\/+$/, '')}${buildEventPagePath(page)}`;
}

/** The league's contest types page, in Commissioner tools (#1392): every way to play its sport leagues offer. */
export function buildLeagueContestTypesUrl(appBaseUrl: string, leagueCode: string): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/admin/contest-types`;
}

/** A sport's picture at the top of an email about one of its events, by the sport's stored URL segment. */
export function buildEmailSportImageUrl(appBaseUrl: string, sportUrlSegment: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}${sportHeaderImagePath(sportUrlSegment)}`;
}

/** The top of an email about `sportEvent`: its sport's picture, its sport league's name ('' for none), its name and start. */
export function buildEmailEventHeader(
  appBaseUrl: string,
  sportEvent: Pick<SportEvent, 'name' | 'startDate' | 'sportUrlSegment'>,
  sportLeagueName: string,
): EmailEventHeader {
  return {
    sportLeagueName,
    eventName: sportEvent.name,
    startsAt: sportEvent.startDate,
    imageUrl: buildEmailSportImageUrl(appBaseUrl, sportEvent.sportUrlSegment),
  };
}

/** A contest's way to play, on its card in a member email. */
export function buildEmailContestFormat(appBaseUrl: string, contestType: ContestType): EmailContestFormat {
  return { name: formatContestTypeName(contestType), imageUrl: buildEmailFormatImageUrl(appBaseUrl, contestType) };
}

/** A way to play's How to Play picture, on its contest type tile. */
export function buildEmailFormatImageUrl(appBaseUrl: string, contestType: ContestType): string {
  return `${appBaseUrl.replace(/\/+$/, '')}${emailFormatImagePath(contestType)}`;
}

/** One contest's commissioner page, where it is opened. */
export function buildContestAdminUrl(appBaseUrl: string, leagueCode: string, contestId: string): string {
  return `${buildLeagueAdminContestsUrl(appBaseUrl, leagueCode)}/${encodeURIComponent(contestId)}`;
}

/** A sport event's root admin page, under its sport's Manage pages (the sport by its stored URL segment). */
export function buildSportEventAdminUrl(appBaseUrl: string, sportEvent: Pick<SportEvent, 'sportUrlSegment' | 'id'>): string {
  return `${appBaseUrl.replace(/\/+$/, '')}/manage/sports/${sportEvent.sportUrlSegment}/events/${encodeURIComponent(sportEvent.id)}`;
}

/** The reader's squad page for one year (#872). */
export function buildSquadYearUrl(appBaseUrl: string, leagueCode: string, year: number): string {
  return `${buildLeagueHomeUrl(appBaseUrl, leagueCode)}/team?year=${String(year)}`;
}

const POINTS_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 0 });

/** Cup and championship points arrive in tenths of a point: 6125 reads "612.5", 6000 reads "600". */
export function formatTenthsOfPoints(tenths: number): string {
  return POINTS_FORMAT.format(tenths / 10);
}

const ORDINAL_SUFFIXES = new Map([[1, 'st'], [2, 'nd'], [3, 'rd']]);

/** A place as a sentence reads it: "6th", or "T2" for a shared 2nd, from whether the place is shared. */
export function formatStandingPlace(row: { position: number; tied: boolean }): string {
  if (row.tied) return `T${String(row.position)}`;
  const lastTwo = row.position % 100;
  const suffix = lastTwo >= 11 && lastTwo <= 13 ? 'th' : ORDINAL_SUFFIXES.get(row.position % 10) ?? 'th';
  return `${String(row.position)}${suffix}`;
}

/**
 * Static data: the plan feature definitions (#4421), one entry per `PlanFeature`, loaded by the static adapter
 * (`staticDefinitionReader`) and read through `PlanFeatureDefinitionReader`. Read `README.md` beside this file
 * before changing it.
 *
 * - Belongs here: a fact that is true of a plan feature itself (its group, the league switch that takes it away).
 * - Does not belong here: anything a root admin, a commissioner or a feed can change while the app
 *   runs (that is a table row or a setting), or words a member reads (display strings).
 * - To add a member: add it to `PlanFeature`, and the compiler asks for its entry here with every fact.
 *   To add a fact: add the field to `PlanFeatureDefinition`, and the compiler asks for it on every entry.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`).
 */
import { PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import type { PlanFeatureDefinition } from '../plan-feature-definition';

export const PLAN_FEATURE_DEFINITIONS = {
  [PlanFeature.EMAIL_CONTEST_OPENED]: {
    code: PlanFeature.EMAIL_CONTEST_OPENED,
    description: 'The email that says a contest is open for entries.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED]: {
    code: PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
    description: 'The email that confirms a member\'s completed entry.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_RESULTS]: {
    code: PlanFeature.EMAIL_CONTEST_RESULTS,
    description: 'The email of a finished contest\'s results.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY]: {
    code: PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
    description: 'The email that says a contest has started, with who entered.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER]: {
    code: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
    description: 'The reminders that go by themselves, before entries close, to members who have not entered a contest.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND]: {
    code: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND,
    description: 'The reminder a commissioner sends by hand to members who have not entered a contest.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_CONTEST_STANDINGS]: {
    code: PlanFeature.EMAIL_CONTEST_STANDINGS,
    description: 'The email of a running contest\'s standings.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_EVENT_COMING_UP]: {
    code: PlanFeature.EMAIL_EVENT_COMING_UP,
    description: 'The email about an event of a favorite sport that is coming up soon.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: true,
  },
  [PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS]: {
    code: PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS,
    description: 'The email about an event of a favorite sport that contests can now be created for.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: true,
  },
  [PlanFeature.EMAIL_CONTEST_NOT_OPEN]: {
    code: PlanFeature.EMAIL_CONTEST_NOT_OPEN,
    description: 'The email that tells commissioners a contest is still not open.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_YEAR_IN_REVIEW]: {
    code: PlanFeature.EMAIL_YEAR_IN_REVIEW,
    description: 'The email that reviews the league\'s finished championship year.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED]: {
    code: PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED,
    description: 'The email that tells commissioners a member joined the league.',
    group: PlanFeatureGroup.EMAILS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.CUP_STANDINGS]: {
    code: PlanFeature.CUP_STANDINGS,
    description: 'The league\'s cups and their standings.',
    group: PlanFeatureGroup.CHAMPIONSHIPS,
    leagueSwitch: 'cupsSwitch',
    sentForFavoriteSports: false,
  },
  [PlanFeature.CHAMPIONSHIP]: {
    code: PlanFeature.CHAMPIONSHIP,
    description: 'The league championship across the year\'s contests.',
    group: PlanFeatureGroup.CHAMPIONSHIPS,
    leagueSwitch: 'championshipSwitch',
    sentForFavoriteSports: false,
  },
  [PlanFeature.TROPHY_SHELF]: {
    code: PlanFeature.TROPHY_SHELF,
    description: 'The league\'s trophies.',
    group: PlanFeatureGroup.CHAMPIONSHIPS,
    leagueSwitch: 'cupsSwitch',
    sentForFavoriteSports: false,
  },
  [PlanFeature.CUP_SETTINGS]: {
    code: PlanFeature.CUP_SETTINGS,
    description: 'Changing which cups the league runs and what they count.',
    group: PlanFeatureGroup.CHAMPIONSHIPS,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.PAST_YEARS]: {
    code: PlanFeature.PAST_YEARS,
    description: 'The championship years the league has closed.',
    group: PlanFeatureGroup.HISTORY,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.ALL_TIME_SUMMARY]: {
    code: PlanFeature.ALL_TIME_SUMMARY,
    description: 'The summary of every year the league has run.',
    group: PlanFeatureGroup.HISTORY,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
  [PlanFeature.RECORD_BOOK]: {
    code: PlanFeature.RECORD_BOOK,
    description: 'The league\'s record book.',
    group: PlanFeatureGroup.HISTORY,
    leagueSwitch: null,
    sentForFavoriteSports: false,
  },
} as const satisfies Record<PlanFeature, PlanFeatureDefinition>;

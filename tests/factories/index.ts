/**
 * Test data factories — helper functions for creating domain objects in tests.
 *
 * Usage:
 *   import { buildLeague, buildMembership } from '../factories';
 *   const league = buildLeague({ name: 'My League' });
 */

import type {
  Contest,
  ContestCoveredSlot,
  League,
  LeagueInvitation,
  LeagueMembership,
  PayoutConfig,
  User,
} from '@poolmaster/shared/domain/types';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../support/points-profiles';
import {
  ParticipantType,
  ScoringFamily,
  LeaguePlan,
  ContestStatus,
  EventEmailDelivery,
  LeagueFeatureSwitch,
  InvitationStatus,
  LeagueIconKey,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  ContestType,
  SeasonSlotStatus,
  SlotKind,
  ProviderCode,
  type SportLeague,
  type SportLeagueProviderMapping,
} from '@poolmaster/shared/domain';

let counter = 0;
function nextId(): string {
  counter += 1;
  return `00000000-0000-0000-0000-${String(counter).padStart(12, '0')}`;
}

export function buildUser(overrides: Partial<User> = {}): User {
  const id = nextId();
  return {
    id,
    email: `user-${id}@example.com`,
    username: `user-${id}`.toLowerCase(),
    firstName: 'User',
    lastName: id,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/**
 * A sport league's selected mapping to a provider's league (#1997): BALLDONTLIE's, by its
 * provider id, unless the overrides say otherwise.
 */
export function buildProviderMapping(overrides: Partial<SportLeagueProviderMapping> = {}): SportLeagueProviderMapping {
  const id = nextId();
  return {
    id,
    providerLeagueId: `provider-league-${id}`,
    providerLeagueCode: 'nba',
    providerLeagueName: 'NBA',
    providerCode: ProviderCode.BALLDONTLIE,
    providerName: 'BALLDONTLIE',
    providerId: 'balldontlie',
    ...overrides,
  };
}

export function buildSportLeague(overrides: Partial<SportLeague> = {}): SportLeague {
  const id = nextId();
  return {
    id,
    sportId: 'sport-golf',
    name: `Sport League ${id}`,
    urlSegment: `sport-league-${id}`,
    displayOrder: null,
    currentSeasonId: null,
    timeZone: 'UTC',
    isActive: true,
    selectedProviderMapping: null,
    autoReleaseDaysBeforeStart: 7,
    platformTierProfileId: '00000000-0000-4000-8000-0000000000a1',
    platformPricingProfileId: '00000000-0000-4000-8000-0000000000b1',
    platformScoringProfileId: null,
    platformRatingProfileId: null,
    playerPlatformTierProfileId: null,
    noun: null,
    participantType: ParticipantType.INDIVIDUAL,
    scoringFamily: ScoringFamily.STROKE_PLAY,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildLeague(overrides: Partial<League> = {}): League {
  const id = nextId();
  return {
    id,
    leagueCode: `LEAGUE${id.slice(-4)}`,
    name: `League ${id}`,
    cupName: `League ${id} Cup`,
    platformPointsProfileId: STANDARD_PROFILE.id,
    platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
    hallOfLameVisible: true,
    plan: LeaguePlan.PLATINUM,
    planRenewsAt: new Date('2027-04-24T12:00:00.000Z'),
    eventEmailDelivery: EventEmailDelivery.PER_EVENT,
    championshipSwitch: LeagueFeatureSwitch.ON,
    cupsSwitch: LeagueFeatureSwitch.ON,
    isActive: true,
    iconKey: LeagueIconKey.TROPHY,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildMembership(overrides: Partial<LeagueMembership> = {}): LeagueMembership {
  return {
    id: nextId(),
    leagueId: 'league-1',
    userId: 'user-1',
    role: LeagueRole.MEMBER,
    status: LeagueMembershipStatus.ACTIVE,
    joinedAt: new Date('2026-01-01'),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildInvitation(overrides: Partial<LeagueInvitation> = {}): LeagueInvitation {
  return {
    id: nextId(),
    leagueId: 'league-1',
    email: 'invitee@example.com',
    inviteCode: `code-${nextId()}`,
    inviteType: InviteType.EMAIL,
    status: InvitationStatus.PENDING,
    maxUses: 1,
    currentUses: 0,
    invitedBy: 'owner-1',
    expiresAt: new Date('2026-02-01'),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** One Season slot a contest covers: a scheduled tournament slot of the REGULAR competition, unless overridden. */
export function buildCoveredSlot(overrides: Partial<ContestCoveredSlot> = {}): ContestCoveredSlot {
  const slotDefinitionId = overrides.slotDefinitionId ?? nextId();
  const seasonSlotId = overrides.seasonSlotId ?? `season-slot-${slotDefinitionId}`;
  return {
    // The contest's own row for the Season slot: what an entry's slot rows point at (#2016).
    contestSeasonSlotId: `contest-slot-${seasonSlotId}`,
    seasonSlotId,
    slotDefinitionId,
    key: 'TOURNAMENT',
    name: null,
    slotKind: SlotKind.TOURNAMENT,
    weekNumber: null,
    status: SeasonSlotStatus.SCHEDULED,
    startsAt: null,
    endsAt: null,
    isTestData: false,
    sportEventId: null,
    competitionCode: 'REGULAR',
    competitionName: null,
    ...overrides,
  };
}

export function buildContest(overrides: Partial<Contest> = {}): Contest {
  return {
    id: nextId(),
    leagueId: 'league-1',
    leagueIsActive: true,
    sportEventIds: [],
    coveredSeasonSlotIds: [],
    coveredSlotDefinitionIds: [],
    coveredSlots: [],
    name: 'Masters Pool 2026',
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    status: ContestStatus.DRAFT,
    contestType: ContestType.TIERED,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildPayoutConfig(overrides: Partial<PayoutConfig> = {}): PayoutConfig {
  return {
    entryFee: 5000,
    prizePool: 50000,
    payoutStructure: [
      { rank: 1, percentage: 60 },
      { rank: 2, percentage: 25 },
      { rank: 3, percentage: 15 },
    ],
    intermediatePrizes: [],
    ...overrides,
  };
}

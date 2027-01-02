/**
 * Response mappers for participants, field rows, field uploads, league invitations and stored
 * picks: dates become ISO strings, a value not there becomes null (or is left out where the
 * schema makes it optional), and nested extensions appear only when the row has them.
 */
import type { SentLeagueInvitation } from '@poolmaster/shared/db';
import type { SportEventParticipant } from '@poolmaster/shared/domain';
import { EmailMessageStatus, EmailSkipReason, InvitationStatus, InviteType } from '@poolmaster/shared/domain';
import { buildInvitation, buildMembership, buildParticipant, buildUser } from '../../factories';
import { mapContestEntryPickRowToDomain, type ContestEntryPickRow } from '../../../packages/core-api/src/mappers/contest-entry-picks.mapper';
import { mapLeagueInvitationListToDto, mapLeagueInvitationToDto, mapLeagueMembershipToDto } from '../../../packages/core-api/src/mappers/leagues-extra.mapper';
import {
  mapSportLeagueParticipantProviderMappingToDto,
  mapSportLeagueParticipantToDto,
} from '../../../packages/core-api/src/mappers/participants.mapper';
import { mapSportEventParticipantToDto } from '../../../packages/core-api/src/mappers/sport-event-participants.mapper';
import type { FieldRowWithHandValues } from '@poolmaster/shared/db';
import { golfRound } from '../../support/golf-rounds';

const created = new Date('2026-01-01T00:00:00.000Z');
const updated = new Date('2026-02-01T00:00:00.000Z');

const scottie = buildParticipant({ id: 'p-scheffler', name: 'Scottie Scheffler', createdAt: created, updatedAt: updated });

describe('participant mappers', () => {
  it('maps a participant with its dates as ISO strings and no injury status, which is retired', () => {
    const dto = mapSportLeagueParticipantToDto(scottie);

    expect(dto).toMatchObject({ id: 'p-scheffler', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' });
    expect(dto).not.toHaveProperty('injuryStatus');
  });

  it('shows a provider mapping with its sport league, participant type, provider row and name, raw feed id and when it was made', () => {
    expect(mapSportLeagueParticipantProviderMappingToDto({
      id: 'm-1', participantId: 'p-scheffler', sportLeagueId: 'league-pga', participantType: 'INDIVIDUAL',
      providerId: 'provider-row-1', providerName: 'BALLDONTLIE', externalId: '46046', mappedAt: created, createdAt: created, updatedAt: created,
    })).toEqual({
      id: 'm-1',
      participantId: 'p-scheffler',
      sportLeagueId: 'league-pga',
      participantType: 'INDIVIDUAL',
      providerId: 'provider-row-1',
      providerName: 'BALLDONTLIE',
      externalId: '46046',
      mappedAt: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('field row mappers', () => {
  const entry: SportEventParticipant = {
    id: 'sep-1',
    sportEventId: 'event-1',
    participantId: 'p-scheffler',
    status: 'ACTIVE',
    createdAt: created,
    updatedAt: updated,
  };

  it('gives a bare field row null ranking, odds, seed, valuation, standing and race, and no rounds', () => {
    const dto = mapSportEventParticipantToDto({ entry, participant: scottie, valuation: null, handValues: { tierOverrideId: null }, standing: null, fieldResults: [], affiliatedWithSportLeague: true, holdsSeat: null });

    expect(dto).toMatchObject({
      id: 'sep-1',
      status: 'ACTIVE',
      ranking: null,
      oddsToWin: null,
      seedNumber: null,
      valuation: null,
      standing: null,
      rounds: [],
      race: null,
      affiliatedWithSportLeague: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('says a field row is in the field while it is ACTIVE and out once withdrawn, eliminated or disqualified, with the answer the pick room gives (#3708)', () => {
    const inField = (status: SportEventParticipant['status']) => mapSportEventParticipantToDto({ entry: { ...entry, status }, participant: scottie, valuation: null, handValues: { tierOverrideId: null }, standing: null, fieldResults: [], affiliatedWithSportLeague: true, holdsSeat: null }).inField;

    expect((['ACTIVE', 'WITHDRAWN', 'ELIMINATED', 'DISQUALIFIED'] as const).map(inField)).toEqual([true, false, false, false]);
  });

  it('nests a scored row\'s valuation with the override holding its tier by hand and where its prices came from, its standing with golf detail and its current round read off its rounds, each round from its FIELD Game side', () => {
    const view: FieldRowWithHandValues = {
      entry: { ...entry, status: 'WITHDRAWN', ranking: 1, oddsToWin: 450, seedNumber: 3 },
      participant: scottie,
      valuation: { id: 'v-1', sportEventSlotId: 'slot-1', sportEventParticipantId: 'sep-1', sportEventSlotTierId: 'tier-a', tierOrderIndex: 0, tierAssignedSource: 'AUTO_ODDS', priceAssignedSource: 'AUTO_ODDS', createdAt: created, updatedAt: updated },
      handValues: { tierOverrideId: 'override-1' },
      standing: { id: 's-1', sportEventParticipantId: 'sep-1', position: 1, displayPosition: 'T1', status: 'ACTIVE', asOf: new Date('2026-04-12T20:00:00.000Z'), total: 276, scoreToPar: -12, createdAt: created, updatedAt: updated },
      // Each golf round is the row's side result in that round's FIELD Game (#2008).
      fieldResults: [
        {
          ...golfRound({ roundNumber: 1, strokes: 68, scoreToPar: -4, completedAt: new Date('2026-04-09T23:00:00.000Z') }),
          sportEventRoundId: 'er-1',
          result: { ...golfRound({ roundNumber: 1, strokes: 68, scoreToPar: -4 }).result, sportEventRoundMatchSideId: 'side-r1' },
        },
        { ...golfRound({ roundNumber: 2, strokes: 33, scoreToPar: -1, thru: 9, status: null }), sportEventRoundId: 'er-2' },
      ],
      affiliatedWithSportLeague: false, holdsSeat: null,
    };

    const dto = mapSportEventParticipantToDto(view);

    expect(dto).toMatchObject({ status: 'WITHDRAWN', ranking: 1, oddsToWin: 450, seedNumber: 3 });
    expect(dto.valuation).toEqual({ id: 'v-1', sportEventTierId: 'tier-a', tierOrderIndex: 0, tierAssignedSource: 'AUTO_ODDS', tierOverrideId: 'override-1', priceAssignedSource: 'AUTO_ODDS' });
    expect(dto.standing).toEqual({
      id: 's-1',
      position: 1,
      displayPosition: 'T1',
      status: 'ACTIVE',
      asOf: '2026-04-12T20:00:00.000Z',
      // The highest round it has a score in, read off its rounds.
      currentRound: 2,
      golf: { eventScoreToPar: -12, eventStrokes: 276 },
    });
    expect(dto.rounds).toEqual([
      // Each round says how it ended in its Game side's own status (null while still being
      // played) and the periods (holes) completed, so THR reads them without re-deriving.
      { id: 'side-r1', sportEventRoundId: 'er-1', roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, completedAt: '2026-04-09T23:00:00.000Z', golf: { strokes: 68, scoreToPar: -4, scoreText: '68' } },
      { id: 'side-2', sportEventRoundId: 'er-2', roundNumber: 2, status: null, periodsCompleted: 9, completedAt: null, golf: { strokes: 33, scoreToPar: -1, scoreText: '-1' } },
    ]);
    // A row scored in rounds is a golfer's: it has no race.
    expect(dto.race).toBeNull();
  });

  it('gives a runner its race from the race\'s one FIELD Game, official once the Game is COMPLETED, and no rounds', () => {
    const dto = mapSportEventParticipantToDto({
      entry,
      participant: scottie,
      valuation: null,
      handValues: { tierOverrideId: null },
      standing: null,
      fieldResults: [{
        sportEventRoundId: 'er-1',
        roundNumber: 1,
        gameStatus: 'COMPLETED',
        gameCompletedAt: null,
        result: { sportEventRoundMatchSideId: 'side-1', sideNumber: 1, score: null, position: 2, startPosition: 5, scoreToPar: null, periodsCompleted: null, status: 'FINISHED', periodScores: [] },
        updatedAt: new Date('2026-04-12T20:00:00.000Z'),
      }],
      affiliatedWithSportLeague: true, holdsSeat: null,
    });

    expect(dto.rounds).toEqual([]);
    expect(dto.race).toEqual({ finishPosition: 2, startPosition: 5, resultStatus: 'FINISHED', isOfficial: true });
  });

  it('gives a standing with no time and no golf totals a null as-of and null golf', () => {
    const dto = mapSportEventParticipantToDto({
      entry,
      participant: scottie,
      valuation: null,
      handValues: { tierOverrideId: null },
      standing: { id: 's-1', sportEventParticipantId: 'sep-1', position: null, displayPosition: null, status: 'ACTIVE', asOf: null, total: null, scoreToPar: null, createdAt: created, updatedAt: updated },
      fieldResults: [],
      affiliatedWithSportLeague: true, holdsSeat: null,
    });

    expect(dto.standing).toMatchObject({ asOf: null, golf: null });
  });

});

describe('league membership and invitation mappers', () => {
  const user = buildUser({ id: 'user-1', email: 'riley@example.test', username: 'riley', firstName: 'Riley', lastName: 'Quinn', createdAt: created });

  it('shows a membership with its dates and the member by id and name only, with no email or account settings', () => {
    const dto = mapLeagueMembershipToDto(buildMembership({ id: 'm-1', joinedAt: created, createdAt: created, updatedAt: updated }), user);

    expect(dto).toMatchObject({ id: 'm-1', role: 'MEMBER', joinedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' });
    expect(dto.user).toEqual({ id: 'user-1', name: 'Riley Quinn' });
  });

  const joinLink = buildInvitation({
    id: 'inv-1',
    email: undefined,
    inviteCode: 'JOIN123',
    inviteType: InviteType.LINK,
    maxUses: 10,
    currentUses: 2,
    invitedBy: 'user-1',
    expiresAt: undefined,
    createdAt: created,
    updatedAt: updated,
  });

  it('gives a join link with no email or expiry, and no email sent, nulls for each', () => {
    expect(mapLeagueInvitationToDto(joinLink, null, new Date())).toMatchObject({
      email: null,
      expiresAt: null,
      emailStatus: null,
      emailSkipReason: null,
      hasEmailProblem: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('names who sent an invitation by id and name only, and nobody once their account is gone', () => {
    const sender = { id: 'user-1', firstName: 'Riley', lastName: 'Quinn', username: 'riley', email: 'riley@example.test' };

    expect(mapLeagueInvitationToDto({ ...joinLink, sender }, null, new Date()).sentBy).toEqual({ id: 'user-1', name: 'Riley Quinn' });
    expect(mapLeagueInvitationToDto({ ...joinLink, invitedBy: null, sender: null }, null, new Date()).sentBy).toBeNull();
  });

  it('shows an accepted email invitation with its address, expiry, status and where its email stands', () => {
    const accepted: SentLeagueInvitation = {
      ...joinLink,
      email: 'sam@example.test',
      inviteType: InviteType.EMAIL,
      status: InvitationStatus.ACCEPTED,
      expiresAt: new Date('2026-03-01T00:00:00.000Z'),
      acceptedAt: new Date('2026-02-15T00:00:00.000Z'),
      acceptedBy: 'user-2',
    };

    expect(mapLeagueInvitationToDto(accepted, { status: EmailMessageStatus.SKIPPED, skipReason: EmailSkipReason.OPTED_OUT }, new Date())).toMatchObject({
      email: 'sam@example.test',
      expiresAt: '2026-03-01T00:00:00.000Z',
      status: InvitationStatus.ACCEPTED,
      emailStatus: 'SKIPPED',
      emailSkipReason: 'OPTED_OUT',
    });
  });

  it.each([
    [EmailMessageStatus.SENT, undefined, false],
    [EmailMessageStatus.DELIVERED, undefined, false],
    [EmailMessageStatus.QUEUED, undefined, false],
    [EmailMessageStatus.BOUNCED, undefined, true],
    [EmailMessageStatus.COMPLAINED, undefined, true],
    [EmailMessageStatus.FAILED, undefined, true],
    [EmailMessageStatus.SKIPPED, EmailSkipReason.SUPPRESSED, true],
    [EmailMessageStatus.SKIPPED, EmailSkipReason.OPTED_OUT, false],
    [EmailMessageStatus.SKIPPED, EmailSkipReason.EMAIL_DISABLED, false],
  ])('says whether an invitation whose email is %s (skip reason %s) has an email problem: %s (#4391)', (status, skipReason, hasEmailProblem) => {
    const invitation: SentLeagueInvitation = { ...joinLink, email: 'sam@example.test', inviteType: InviteType.EMAIL };

    expect(mapLeagueInvitationToDto(invitation, { status, skipReason }, new Date()).hasEmailProblem).toBe(hasEmailProblem);
  });

  it('lists the invitations as read with each state and what it allows as of the read, and passes the join link and the send refusal the service named', () => {
    const asOf = new Date('2026-02-01T00:00:00.000Z');
    const expired: SentLeagueInvitation = { ...joinLink, id: 'link-expired', expiresAt: new Date('2026-01-20T00:00:00.000Z') };

    const response = mapLeagueInvitationListToDto({ invitations: [{ invitation: expired, emailState: null }, { invitation: joinLink, emailState: null }], joinLinkId: joinLink.id, sendRefusal: 'DAILY_LIMIT_REACHED', asOf });

    expect(response.invitations.map((invitation) => [invitation.id, invitation.status, invitation.canAccept, invitation.canResend, invitation.canRevoke]))
      .toEqual([['link-expired', 'EXPIRED', false, false, true], [joinLink.id, 'ACTIVE', true, false, true]]);
    expect(response.joinLinkId).toBe(joinLink.id);
    expect(response.sendRefusal).toBe('DAILY_LIMIT_REACHED');
  });
});

describe('stored pick mapper', () => {
  const row: ContestEntryPickRow = {
    id: 'pick-1',
    entryId: 'entry-1',
    sportEventParticipantId: 'sep-1',
    isAutoPicked: false,
    lineupSlot: null,
    pickSequence: null,
    pickedAt: created,
    createdAt: created,
    updatedAt: updated,
  };

  it('leaves the optional columns a pick does not have undefined', () => {
    expect(mapContestEntryPickRowToDomain(row)).toEqual({
      id: 'pick-1',
      entryId: 'entry-1',
      sportEventParticipantId: 'sep-1',
      isAutoPicked: false,
      lineupSlot: undefined,
      pickSequence: undefined,
      pickedAt: created,
      createdAt: created,
      updatedAt: updated,
    });
  });

  it('carries every optional column a pick has', () => {
    expect(mapContestEntryPickRowToDomain({ ...row, lineupSlot: 1, pickSequence: 7 })).toMatchObject({
      lineupSlot: 1,
      pickSequence: 7,
    });
  });
});

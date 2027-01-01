import { expect } from '@jest/globals';
import { UserDtoSchema } from '@poolmaster/shared/dto';
import { AccountLimit, UserStatus, type User } from '@poolmaster/shared/domain';
import { toUserDto } from '../../../packages/core-api/src/mappers/users.mapper';

const user: User = {
  id: 'user-1',
  email: 'member@example.com',
  username: 'member',
  firstName: 'Morgan',
  lastName: 'Member',
  status: UserStatus.ACTIVE,
  isRootAdmin: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('toUserDto', () => {
  it('answers the zone and locale a member\'s dates are shown in: US Eastern and en-US when the account sets neither', () => {
    const dto = toUserDto(user);

    expect(dto).toMatchObject({ displayTimeZone: 'America/New_York', displayLocale: 'en-US' });
    expect(UserDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('answers the account\'s own zone and English in its locale\'s region', () => {
    expect(toUserDto({ ...user, timezone: 'Europe/Berlin', locale: 'de-DE' })).toMatchObject({ displayTimeZone: 'Europe/Berlin', displayLocale: 'en-DE' });
  });

  it.each([
    [UserStatus.ACTIVE, { accountLimit: null, canInactivate: true, canReactivate: false, canDelete: false }],
    [UserStatus.INACTIVE, { accountLimit: AccountLimit.HIDDEN_FROM_LEAGUES, canInactivate: false, canReactivate: true, canDelete: true }],
    [UserStatus.SUSPENDED, { accountLimit: AccountLimit.HIDDEN_FROM_LEAGUES, canInactivate: false, canReactivate: false, canDelete: true }],
  ])('says what an %s account is limited to, and whether its own user can inactivate, reactivate or delete it', (status, expected) => {
    const dto = toUserDto({ ...user, status });

    expect(dto).toMatchObject(expected);
    expect(UserDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('refuses a user answer that leaves out either resolved field', () => {
    const dto = toUserDto(user);
    const withoutZone: Partial<typeof dto> = { ...dto };
    delete withoutZone.displayTimeZone;
    const withoutLocale: Partial<typeof dto> = { ...dto };
    delete withoutLocale.displayLocale;

    expect(UserDtoSchema.safeParse(withoutZone).success).toBe(false);
    expect(UserDtoSchema.safeParse(withoutLocale).success).toBe(false);
  });
});

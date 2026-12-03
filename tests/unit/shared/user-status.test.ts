import { describe, expect, it } from '@jest/globals';
import { isActiveAccount, isSuspendedAccount, userStatusMoveAllowed, UserStatus } from '../../../packages/shared/domain';

const ALL = Object.values(UserStatus);

describe('who may move an account to which status', () => {
  it('lets a root admin move any account from any status to any other', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        expect(userStatusMoveAllowed({ byRootAdmin: true, from, to })).toBe(true);
      }
    }
  });

  it('lets a member move their own account only between ACTIVE and INACTIVE', () => {
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.ACTIVE, to: UserStatus.INACTIVE })).toBe(true);
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.INACTIVE, to: UserStatus.ACTIVE })).toBe(true);
  });

  it('never lets a member set SUSPENDED or clear it', () => {
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.ACTIVE, to: UserStatus.SUSPENDED })).toBe(false);
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.INACTIVE, to: UserStatus.SUSPENDED })).toBe(false);
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.SUSPENDED, to: UserStatus.ACTIVE })).toBe(false);
    expect(userStatusMoveAllowed({ byRootAdmin: false, from: UserStatus.SUSPENDED, to: UserStatus.INACTIVE })).toBe(false);
  });
});

describe('which accounts count as active and which are locked out', () => {
  it('counts only ACTIVE as active: INACTIVE and SUSPENDED are both left out wherever A9 filters', () => {
    expect(ALL.filter((status) => isActiveAccount({ status }))).toEqual([UserStatus.ACTIVE]);
  });

  it('locks out only SUSPENDED: an INACTIVE account still signs in to come back', () => {
    expect(ALL.filter((status) => isSuspendedAccount({ status }))).toEqual([UserStatus.SUSPENDED]);
  });
});

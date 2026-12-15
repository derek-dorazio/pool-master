import type { CustomerUserDto } from '@/lib/api';
import { enumLabel } from '@poolmaster/contract/display-strings';

/** A user's role as Customers shows it. */
export function customerUserRole(user: Pick<CustomerUserDto, 'isRootAdmin'>): 'Root admin' | 'Member' {
  return user.isRootAdmin ? 'Root admin' : 'Member';
}

/** A user's account status as Customers shows it: Active, Inactive or Suspended. */
export function customerUserStatus(user: Pick<CustomerUserDto, 'status'>): string {
  return enumLabel('UserStatus', user.status);
}

export function customerUserName(user: Pick<CustomerUserDto, 'name'>): string {
  return user.name;
}

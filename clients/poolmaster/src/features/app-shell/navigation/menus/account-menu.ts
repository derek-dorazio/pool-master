import type { Menu } from './menu';

/*
 * My account's menu: what a member sees on each page of their own account. Declared here once; the
 * app shell draws it, and no page passes items or renders navigation.
 *
 * It has no way back: the app bar is the way out.
 */
export const ACCOUNT_MENU: Menu = {
  name: 'page.menus.account',
  entries: [
    {
      id: 'account',
      heading: 'page.menus.account',
      testId: 'account-menu-my-account',
      label: 'page.menus.accountViews',
      items: [
        { page: 'myAccount', testId: 'my-account-tab-profile' },
        { page: 'myAccountPreferences', testId: 'my-account-tab-preferences' },
        { page: 'myAccountSignIn', testId: 'my-account-tab-sign-in' },
        { page: 'myAccountEmails', testId: 'my-account-tab-emails' },
        { page: 'myAccountPayments', testId: 'my-account-tab-payments' },
        { page: 'myAccountAccount', testId: 'my-account-tab-account' },
      ],
    },
  ],
  records: [],
};

import type { ReactNode } from 'react';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { AuthContext, type AuthContextValue } from '@/features/auth/auth-context';

const ROOT_ADMIN: AuthContextValue = {
  isAuthenticated: true,
  isLoading: false,
  isRootAdmin: true,
  user: null,
  clearSession: () => Promise.resolve(),
};

/**
 * Manage's navigation as the app shell draws it for a root admin, for a page test that follows a
 * link in the bar or reads what it marks. Render it inside the test's router, above its routes.
 */
export function ManageShellNavigation({ children }: { children?: ReactNode }) {
  return (
    <AuthContext.Provider value={ROOT_ADMIN}>
      <ShellNavigation />
      {children}
    </AuthContext.Provider>
  );
}

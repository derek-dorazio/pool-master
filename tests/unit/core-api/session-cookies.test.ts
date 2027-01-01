/**
 * #182 — session cookies shipped without `Secure` in every deployed environment.
 *
 * The old check was `process.env.NODE_ENV === 'production'`. Terraform sets
 * `NODE_ENV` to `var.environment`, which variables.tf validates to `qa | staging |
 * prod` — so `'production'` never appeared anywhere and the comparison was false
 * in every deployment.
 *
 * These cases assert against the values the infrastructure ACTUALLY sets. A test
 * written against a plausible-looking `'production'` would have passed while the
 * defect shipped, which is precisely how this survived.
 */

import {
  createSessionCookies,
  parseCookies,
  readAccessCookie,
} from '../../../packages/core-api/src/core/session-cookies';
import type { AppEnvironment } from '../../../packages/core-api/src/core/config';

const TOKENS = {
  accessToken: 'access-token-value',
  refreshToken: 'refresh-token-value',
  csrfToken: 'csrf-token-value',
  accessTokenSeconds: 900,
  refreshTokenSeconds: 604_800,
};

const headersFor = (environment: AppEnvironment) => createSessionCookies(environment).issue(TOKENS);

describe('#182: session cookie Secure attribute', () => {
  // The value Terraform sets today. variables.tf defaults var.environment to "qa"
  // and the only live environment is QA, so this is the case that was broken.
  it.each(['ci', 'qa', 'staging', 'prod'] as const)(
    'rule: sets Secure on all three session cookies in %s',
    (environment) => {
      const headers = headersFor(environment);
      expect(headers).toHaveLength(3);
      for (const header of headers) {
        expect(header).toContain('Secure');
      }
    },
  );

  it.each(['development', 'test'] as const)(
    'rule: omits Secure in %s, so local HTTP development still works',
    (environment) => {
      for (const header of headersFor(environment)) {
        expect(header).not.toContain('Secure');
      }
    },
  );

  it('rule: cleared cookies carry Secure in a deployed environment too', () => {
    for (const header of createSessionCookies('qa').clear()) {
      expect(header).toContain('Secure');
    }
  });

  it('rule: HttpOnly stays on the token cookies and off the CSRF cookie', () => {
    const [access, refresh, csrf] = headersFor('qa');
    expect(access).toContain('HttpOnly');
    expect(refresh).toContain('HttpOnly');
    expect(csrf).not.toContain('HttpOnly');
  });
});

describe('reading the session cookies from a request', () => {
  it('reads the session cookie when another cookie on the request is not valid percent-encoding', () => {
    const header = 'site_tracker=%E0%A4%A; poolmaster_access=token%2Fvalue';

    expect(readAccessCookie(header)).toBe('token/value');
  });

  it('keeps a cookie whose value is not valid percent-encoding as it was sent, instead of throwing', () => {
    expect(parseCookies('discount=100%; theme=dark')).toEqual({ discount: '100%', theme: 'dark' });
  });

  it('keeps an equals sign inside a cookie value and skips an empty segment', () => {
    expect(parseCookies('a=b=c;; d=e')).toEqual({ a: 'b=c', d: 'e' });
  });
});

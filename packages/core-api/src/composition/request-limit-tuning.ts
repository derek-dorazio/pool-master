/**
 * The system config's part for each service that counts tries by name (#4468): which request limit
 * profile each one's tries count against, said once.
 */
import type { SystemTuning } from '../core/config';
import type { EmailChangeUndoServiceDeps } from '../modules/auth/email-change-undo-service';
import type { PasswordResetServiceDeps } from '../modules/auth/password-reset-service';
import type { SignInRateLimitDeps } from '../modules/auth/sign-in-rate-limit';
import type { ClientLogServiceOptions } from '../modules/client-logs/service';
import { RequestLimitProfile } from '../plugins/route-access';

export function signInRateLimitTuning({ requestLimits, requestLimiter }: SystemTuning): Omit<SignInRateLimitDeps, 'now' | 'logger'> {
  return {
    signInsPerAddressPerMinute: requestLimits[RequestLimitProfile.PER_ADDRESS].perMinute,
    signInsPerIdentifierPerMinute: requestLimits[RequestLimitProfile.SENSITIVE].perMinute,
    signUpsPerAddressPerMinute: requestLimits[RequestLimitProfile.SENSITIVE].perMinute,
    idleSweepKeys: requestLimiter.idleSweepKeys,
  };
}

export function passwordResetTuning({ requestLimits, requestLimiter, kept, security }: SystemTuning): Pick<PasswordResetServiceDeps, 'requestsPerMinute' | 'confirmsPerMinute' | 'idleSweepKeys' | 'resetRowKeptDays' | 'passwordHashCost'> {
  return {
    requestsPerMinute: requestLimits[RequestLimitProfile.MAIL_TRIGGER].perMinute,
    confirmsPerMinute: requestLimits[RequestLimitProfile.SENSITIVE].perMinute,
    idleSweepKeys: requestLimiter.idleSweepKeys,
    resetRowKeptDays: kept.operatorRowsDays,
    passwordHashCost: security.passwordHashCost,
  };
}

export function emailChangeUndoTuning({ requestLimits, requestLimiter, kept, security }: SystemTuning): Pick<EmailChangeUndoServiceDeps, 'undosPerMinute' | 'idleSweepKeys' | 'undoRowKeptDays' | 'passwordHashCost'> {
  return {
    undosPerMinute: requestLimits[RequestLimitProfile.SENSITIVE].perMinute,
    idleSweepKeys: requestLimiter.idleSweepKeys,
    undoRowKeptDays: kept.operatorRowsDays,
    passwordHashCost: security.passwordHashCost,
  };
}

export function clientLogTuning({ requestLimits, requestLimiter, bodyBytes }: SystemTuning): Pick<ClientLogServiceOptions, 'rateLimitPerMinute' | 'maxBatchBytes' | 'idleSweepKeys'> {
  return {
    rateLimitPerMinute: requestLimits[RequestLimitProfile.GUARDED].perMinute,
    maxBatchBytes: bodyBytes.small,
    idleSweepKeys: requestLimiter.idleSweepKeys,
  };
}

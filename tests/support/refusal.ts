/**
 * A service refusal as a handler or the global error handler receives it (#2637): its message, its
 * ApiErrorCode and the HTTP status it states. Tests inject one into a fake service, as the
 * services' own error classes stay private to their modules.
 */
export function refusal(code: string, statusCode: number, message: string = code): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

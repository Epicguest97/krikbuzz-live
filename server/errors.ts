export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}
export const badRequest = (m: string) => new HttpError(400, 'bad_request', m);
export const notFound = (m: string) => new HttpError(404, 'not_found', m);
export const conflict = (code: string, m: string) => new HttpError(409, code, m);
export const tooMany = (m: string, retryAfterMs: number) =>
  new HttpError(429, 'rate_limited', m, { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });

import { timingSafeEqual } from 'node:crypto';

export function isAllowedLocalHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const normalized = host.trim().toLowerCase();
  const suffix = port === 80 ? '' : `:${port}`;
  return normalized === `127.0.0.1${suffix}` || normalized === `localhost${suffix}`
    || (port === 80 && (normalized === '127.0.0.1:80' || normalized === 'localhost:80'));
}

export function isAllowedLocalOrigin(origin: string | undefined, allowedOrigins: ReadonlySet<string>): boolean {
  return origin === undefined || allowedOrigins.has(origin);
}

export function hasValidApiToken(authorization: string | undefined, token: string): boolean {
  const actual = Buffer.from(authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function isApplicationJson(contentType: string | undefined): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
}

// FR-RT-047 / FR-UI-015: pure helpers for the request-detail "error details" panel and the
// named upstream identity path (site / account / upstream key).
//
// Self-contained so web/tests can import this module directly under `node --test`. Nothing
// here reads React, i18n or the DOM: callers pass already-localized templates / labels.

export type IdentityRole = 'site' | 'account' | 'token';

export interface EntityIdentity {
  role: IdentityRole;
  /** Trimmed non-empty display name, or null when the backend did not resolve one. */
  name: string | null;
  /** Positive numeric ID, or null when the record has no usable ID. */
  id: number | null;
}

export interface RequestIdentity {
  site: EntityIdentity;
  account: EntityIdentity;
  token: EntityIdentity;
}

export interface CandidateIdentitySource {
  siteId?: number | null;
  siteName?: string | null;
  accountId?: number | null;
  accountName?: string | null;
  tokenId?: number | null;
  tokenName?: string | null;
}

export interface AttemptIdentitySource {
  tokenId?: number | null;
  data?: {
    siteId?: number | null;
    siteName?: string | null;
    accountId?: number | null;
    accountName?: string | null;
    tokenName?: string | null;
  } | null;
}

/**
 * Localized format strings for an identity. The component builds these from literal
 * `t('requests.detail.identity.*')` calls, so the i18n guard can see every key in use.
 */
export interface IdentityTemplates {
  /** Name plus numeric ID, e.g. "{{name}} #{{id}}". */
  named: string;
  /** Fallback when the site name is missing, e.g. "站点 #{{id}}". */
  site: string;
  /** Fallback when the account name is missing. */
  account: string;
  /** Fallback when the upstream key name is missing. */
  token: string;
  /** Shown when neither a name nor a numeric ID exists ("—"). */
  missing: string;
}

function normalizedName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizedId(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const id = Math.trunc(value);
  return id > 0 ? id : null;
}

export function entityIdentity(role: IdentityRole, name: unknown, id: unknown): EntityIdentity {
  return { role, name: normalizedName(name), id: normalizedId(id) };
}

// FR-RT-047: candidate identity comes from the decision snapshot: site/account/token IDs
// and their optional display names live on the same candidate object.
export function candidateIdentity(
  candidate: CandidateIdentitySource | null | undefined,
): RequestIdentity {
  return {
    site: entityIdentity('site', candidate?.siteName, candidate?.siteId),
    account: entityIdentity('account', candidate?.accountName, candidate?.accountId),
    token: entityIdentity('token', candidate?.tokenName, candidate?.tokenId),
  };
}

// FR-RT-032 / FR-RT-047: the upstream key ID lives on the attempt itself, while its name is
// stored on attempt.data. Site and account both live on attempt.data. Never mix the
// account ID with the upstream key ID.
export function attemptIdentity(
  attempt: AttemptIdentitySource | null | undefined,
): RequestIdentity {
  const data = attempt?.data;
  return {
    site: entityIdentity('site', data?.siteName, data?.siteId),
    account: entityIdentity('account', data?.accountName, data?.accountId),
    token: entityIdentity('token', data?.tokenName, attempt?.tokenId),
  };
}

export interface RequestAttemptsSource {
  attempts?: AttemptIdentitySource[] | null;
  data?: { attempts?: AttemptIdentitySource[] | null } | null;
}

// FR-UI-015: the request list's upstream column describes the last actual attempt.
// Candidates alone are not proof of use and must never be presented as the used upstream.
export function requestLastAttempt(
  record: RequestAttemptsSource | null | undefined,
): AttemptIdentitySource | null {
  const attempts = record?.attempts ?? record?.data?.attempts ?? [];
  return attempts.length > 0 ? attempts[attempts.length - 1] : null;
}

// A missing name is not evidence of absence when an ID still identifies the entity.
export function identityHasEvidence(identity: RequestIdentity): boolean {
  return [identity.site, identity.account, identity.token].some(
    (item) => item.name !== null || item.id !== null,
  );
}

function interpolate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match,
  );
}

// FR-RT-047: show the real name plus its numeric ID; fall back per item to the localized
// "站点 #id / 账号 #id / 上游 Key #id" label only when that item has no name.
export function formatIdentity(identity: EntityIdentity, templates: IdentityTemplates): string {
  const id = identity.id === null ? '' : String(identity.id);
  const name = identity.name;
  if (name && id !== '') {
    return interpolate(templates.named, { name, id });
  }
  if (name) return name;
  if (id !== '') {
    const template =
      identity.role === 'site'
        ? templates.site
        : identity.role === 'account'
          ? templates.account
          : templates.token;
    return interpolate(template, { id });
  }
  return templates.missing;
}

export interface FormattedIdentity {
  site: string;
  account: string;
  token: string;
}

export function formatIdentityParts(
  identity: RequestIdentity,
  templates: IdentityTemplates,
): FormattedIdentity {
  return {
    site: formatIdentity(identity.site, templates),
    account: formatIdentity(identity.account, templates),
    token: formatIdentity(identity.token, templates),
  };
}

export function formatIdentityPath(
  identity: RequestIdentity,
  templates: IdentityTemplates,
  separator = ' · ',
): string {
  const parts = formatIdentityParts(identity, templates);
  return [parts.site, parts.account, parts.token].join(separator);
}

// FR-RT-047: errorDetailSource is a closed set of stable backend labels.
export const ERROR_DETAIL_SOURCES = [
  'upstream_http_body',
  'upstream_body_read_error',
  'upstream_stream_event',
  'transport_error',
] as const;

export type ErrorDetailSource = (typeof ERROR_DETAIL_SOURCES)[number];

export interface ErrorDetailFields {
  errorDetail?: string | null;
  errorDetailSource?: string | null;
  errorDetailTruncated?: boolean | null;
  errorCode?: string | null;
}

/** Known source enum value, or null for missing/unknown values (never guess a label). */
export function errorDetailSource(value: unknown): ErrorDetailSource | null {
  if (typeof value !== 'string') return null;
  return (ERROR_DETAIL_SOURCES as readonly string[]).includes(value)
    ? (value as ErrorDetailSource)
    : null;
}

/** Localized source label for a known source; null when the record has no known source. */
export function errorDetailSourceLabel(
  value: unknown,
  labels: Record<ErrorDetailSource, string>,
): string | null {
  const source = errorDetailSource(value);
  return source === null ? null : labels[source];
}

/**
 * FR-RT-047: the raw diagnostic text is returned byte-for-byte (no trim, no whitespace
 * collapsing). A missing or whitespace-only value is absent so the UI never shows an empty
 * block pretending to be an error body.
 */
export function errorDetailText(data: ErrorDetailFields | null | undefined): string | null {
  const raw = data?.errorDetail;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  return raw;
}

/** What the copy button must put on the clipboard: the entire stored raw text (untruncated). */
export function errorDetailCopyText(data: ErrorDetailFields | null | undefined): string | null {
  return errorDetailText(data);
}

/** Only an explicit true marks the stored raw text as a prefix of the original body. */
export function errorDetailIsTruncated(data: ErrorDetailFields | null | undefined): boolean {
  return data?.errorDetailTruncated === true;
}

export type MissingErrorDetailKind = 'upstream_empty_body' | 'not_captured';

/**
 * FR-RT-047: when there is no raw text, distinguish an upstream response with no readable
 * body (the backend still knows the source was the HTTP body) from a legacy record or a
 * gateway-local failure where no raw text was ever captured.
 */
export function missingErrorDetailKind(
  data: ErrorDetailFields | null | undefined,
): MissingErrorDetailKind {
  return data?.errorDetailSource === 'upstream_http_body' ? 'upstream_empty_body' : 'not_captured';
}

export interface AttemptFailureSource extends ErrorDetailFields {
  id?: number | null;
  requestId?: number | null;
  sequence?: number | null;
  status?: string | null;
  data?: ErrorDetailFields | null;
}

/**
 * Failed attempts are what the error panel lists. Succeeded attempts are never listed;
 * an in-flight ("running") attempt is not a failure yet. failed / outcome_unknown /
 * cancelled and missing-or-unknown statuses all surface.
 */
export function isFailedAttempt(attempt: AttemptFailureSource | null | undefined): boolean {
  if (!attempt) return false;
  const status = typeof attempt?.status === 'string' ? attempt.status.trim() : '';
  if (status === 'succeeded') return false;
  if (status === 'running') return false;
  return true;
}

export function failedAttempts<T extends AttemptFailureSource>(
  attempts: T[] | null | undefined,
): T[] {
  return (attempts ?? []).filter(isFailedAttempt);
}

/**
 * FR-RT-047: the raw error block is shown once. A failed request already lists every
 * failed attempt (and its raw text) in the top error panel, so its attempt cards must not
 * repeat up to 64 KiB per attempt. Only when the top panel is hidden — e.g. a switched-away
 * failure inside a succeeded request — does a failed attempt's card render the raw block.
 */
export function attemptCardShowsErrorDetail(
  showErrorPanel: boolean,
  attempt: AttemptFailureSource | null | undefined,
): boolean {
  return !showErrorPanel && isFailedAttempt(attempt);
}

export function normaliseErrorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  return code === '' ? null : code;
}

export interface RequestFailureSource {
  status?: string | null;
  /** Some callers pass the request-level code directly; the record carries it on data. */
  errorCode?: string | null;
  attempts?: AttemptFailureSource[] | null;
  data?: {
    errorCode?: string | null;
    attempts?: AttemptFailureSource[] | null;
  } | null;
}

export function requestAttempts(
  record: RequestFailureSource | null | undefined,
): AttemptFailureSource[] {
  return record?.attempts ?? record?.data?.attempts ?? [];
}

export function requestErrorCode(
  record: RequestFailureSource | null | undefined,
): string | null {
  return normaliseErrorCode(record?.data?.errorCode ?? record?.errorCode);
}

/**
 * FR-RT-047: the prominent top error panel is shown for failing requests. A succeeded
 * request never shows it (a failed attempt that was switched away is still shown inside
 * its attempt card instead, so the request is not misread as failed). A still-running
 * request only shows the panel when failure evidence was already recorded.
 */
export function shouldShowErrorPanel(
  record: RequestFailureSource | null | undefined,
): boolean {
  if (!record) return false;
  const status = typeof record.status === 'string' ? record.status.trim() : '';
  if (status === 'succeeded') return false;
  if (status === 'failed' || status === 'outcome_unknown' || status === 'cancelled') {
    return true;
  }
  if (failedAttempts(requestAttempts(record)).length > 0) return true;
  if (requestErrorCode(record) !== null) return true;
  return status !== 'running';
}

/**
 * The request-level error code only needs its own line when no listed failed attempt
 * already carries the same code (otherwise the attempt row already shows it).
 */
export function unlistedRequestErrorCode(
  record: RequestFailureSource | null | undefined,
  attempts?: AttemptFailureSource[] | null,
): string | null {
  const code = requestErrorCode(record);
  if (code === null) return null;
  const list = attempts ?? requestAttempts(record);
  const listed = failedAttempts(list).some(
    (attempt) => normaliseErrorCode(attempt.data?.errorCode) === code,
  );
  return listed ? null : code;
}

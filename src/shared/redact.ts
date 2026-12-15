/**
 * Secret redaction shared by the Node reporters and the browser viewer.
 *
 * Every string that can carry a credential — console `stdout`/`stderr`,
 * network URLs, cURL exports, attachment previews and AI Fix Prompts — is
 * passed through {@link redactSecrets} before it is written anywhere.
 *
 * The readable prefix is deliberately preserved (`sk_test_••••••••`) so a
 * reviewer can still tell *which* key leaked without the value being usable.
 */

/** The masked suffix appended after a preserved prefix. */
export const MASK = '••••••••';

/** Replaces the value of a `<name>=<value>` query/parameter pair. */
const QUERY_PARAM_PATTERN = /\b(password|passwd|token|api_key|apikey|access_token|secret|auth)\s*=\s*([^\s&"'`]+)/gi;

/** A bearer token, including JWT-shaped payloads. */
const BEARER_PATTERN = /\b(Bearer|Token|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi;

/** A JWT anywhere in the string. */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)*(?:\.[A-Za-z0-9_-]*)?/g;

/** AWS access key IDs and their long-lived secret counterparts. */
const AWS_KEY_ID_PATTERN = /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g;
/**
 * The whole `name=value` pair is captured, not just the value: the generic
 * query-parameter sweep runs last and would otherwise match the `secret` tail
 * of `aws_secret_access_key` and emit `wJalr…=••••••••` — leaking the value.
 */
const AWS_SECRET_PATTERN = /\b(aws_secret_access_key)(\s*[=:]\s*)([^\s&"'`]+)/gi;

/** A Stripe-style or GitHub-style prefixed key, keeping a readable prefix. */
const PREFIXED_KEY_PATTERN = /\b(sk_test|sk_live|pk_live|pk_test|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xoxb|xoxp|rk_live|rk_test)_[A-Za-z0-9_-]{6,}/g;

/**
 * A bare `api_key: <value>` / `client_secret = <value>` style assignment that
 * is not a query parameter — the shape credentials take in log lines and in
 * `key: value` headers.
 */
const ASSIGNMENT_PATTERN =
  /\b(api[_-]?key|client[_-]?secret|secret[_-]?key|access[_-]?key|private[_-]?key|passwd|password)(\s*[=:]\s*)(["']?)([^\s&"'`,;]+)\3/gi;

/** An email address, which is PII even when it is not a credential. */
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/**
 * Masks every credential-looking substring in `input`.
 *
 * Ordering matters: the structural patterns (bearer headers, JWTs, AWS keys,
 * prefixed keys) run before the generic query-parameter sweep.
 *
 * The query sweep is the last resort rather than a competitor, so a value that
 * already carries a mask is left alone. Without that guard the sweep would
 * match the `token=` half of an already-masked `token=sk_test_••••••••` and
 * flatten it to `token=••••••••`, throwing away the one clue that tells a
 * reviewer *which* key leaked.
 */
export function redactSecrets(input: string): string {
  if (!input) {
    return input;
  }

  return input
    .replace(AWS_SECRET_PATTERN, (_match, name: string, separator: string) => `${name}${separator}${MASK}`)
    .replace(BEARER_PATTERN, (_match, scheme: string, value: string) => {
      const prefix = value.startsWith('eyJ') ? 'eyJ' : value.slice(0, 2);

      return `${scheme} ${prefix}${MASK}`;
    })
    .replace(JWT_PATTERN, `eyJ${MASK}`)
    .replace(AWS_KEY_ID_PATTERN, (match) => `${match.slice(0, 4)}${MASK}`)
    .replace(PREFIXED_KEY_PATTERN, (_match, prefix: string) => `${prefix}_${MASK}`)
    .replace(ASSIGNMENT_PATTERN, (match, name: string, separator: string, quote: string, value: string) =>
      value.includes(MASK) ? match : `${name}${separator}${quote}${MASK}${quote}`,
    )
    .replace(QUERY_PARAM_PATTERN, (match, name: string, value: string) =>
      value.includes(MASK) ? match : `${name}=${MASK}`,
    )
    .replace(EMAIL_PATTERN, (match) => {
      const [local = '', domain = ''] = match.split('@');

      return `${local.slice(0, 2)}${MASK}@${domain}`;
    });
}

/** Recursively redacts every string in a JSON-shaped value. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => redactDeep(entry)) as unknown as T;
  }

  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = redactDeep(entry);
    }

    return output as unknown as T;
  }

  return value;
}

/**
 * Redacts a URL while keeping its structure readable — scheme, host and path
 * survive; credential-bearing query parameters do not.
 */
export function redactUrl(url: string): string {
  return redactSecrets(url);
}

/**
 * Redacts a cURL export. cURL commands carry headers and `-d` bodies that are
 * both credential vectors, so the whole command goes through the same sweep.
 */
export function redactCurl(command: string): string {
  return redactSecrets(command);
}

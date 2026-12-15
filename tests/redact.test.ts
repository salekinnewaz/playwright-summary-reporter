import { describe, expect, it } from 'vitest';

import { MASK, redactCurl, redactDeep, redactSecrets, redactUrl } from '../src/shared/redact';

describe('redactSecrets', () => {
  it('keeps the readable prefix of a Stripe-style test key', () => {
    const redacted = redactSecrets('key=sk_test_51FAKE999SECRET1234567890');

    expect(redacted).toBe(`key=sk_test_${MASK}`);
    expect(redacted).not.toContain('51FAKE999');
  });

  it('keeps the readable prefix of a live publishable key', () => {
    expect(redactSecrets('pk_live_abcdef123456')).toBe(`pk_live_${MASK}`);
  });

  it('keeps the readable prefix of a GitHub token', () => {
    expect(redactSecrets('ghp_abcdefghijklmnop')).toBe(`ghp_${MASK}`);
  });

  it('masks a JWT while preserving its eyJ prefix', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig';
    const redacted = redactSecrets(jwt);

    expect(redacted).toBe(`eyJ${MASK}`);
    expect(redacted).not.toContain('hbGciOiJIUzI1NiIs');
  });

  it('masks a bearer token without leaking its body', () => {
    const redacted = redactSecrets('Authorization: Bearer abcdefghijklmnop');

    expect(redacted).toBe(`Authorization: Bearer ab${MASK}`);
  });

  it('masks a bearer JWT as a JWT, not as a two-character prefix', () => {
    const redacted = redactSecrets('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig');

    expect(redacted).toBe(`Bearer eyJ${MASK}`);
  });

  it('masks an AWS access key id but keeps its four-character prefix', () => {
    expect(redactSecrets('AKIAIOSFODNN7EXAMPLE')).toBe(`AKIA${MASK}`);
  });

  it('masks a named query parameter', () => {
    expect(redactSecrets('/login?token=abc123&next=/home')).toBe(`/login?token=${MASK}&next=/home`);
  });

  it('masks a password assignment', () => {
    expect(redactSecrets('password=hunter2')).toBe(`password=${MASK}`);
  });

  it('masks an explicit AWS secret assignment', () => {
    expect(redactSecrets('aws_secret_access_key=wJalrXUtnFEMI')).toBe(`aws_secret_access_key=${MASK}`);
  });

  it('prefers the structured pattern over the generic query sweep', () => {
    // `token=sk_test_…` must keep the informative `sk_test_` shape rather than
    // degrading to a bare `token=••••••••`.
    expect(redactSecrets('token=sk_test_abcdef123')).toBe(`token=sk_test_${MASK}`);
  });

  it('leaves ordinary text untouched', () => {
    const clean = 'expected 3 items but received 2 after 1200ms';

    expect(redactSecrets(clean)).toBe(clean);
  });

  it('returns an empty string unchanged', () => {
    expect(redactSecrets('')).toBe('');
  });

  it('masks every occurrence, not just the first', () => {
    const redacted = redactSecrets('sk_test_aaaaaaaaaa and sk_test_bbbbbbbbbb');

    expect(redacted).toBe(`sk_test_${MASK} and sk_test_${MASK}`);
  });
});

describe('redactUrl', () => {
  it('keeps the structure readable and masks the credential', () => {
    expect(redactUrl('https://api.example.com/v1/orders?access_token=abc123')).toBe(
      `https://api.example.com/v1/orders?access_token=${MASK}`,
    );
  });
});

describe('redactCurl', () => {
  it('masks a header credential in a cURL export', () => {
    const redacted = redactCurl(`curl -H "Authorization: Bearer abcdefghijkl" https://example.com`);

    expect(redacted).not.toContain('abcdefghijkl');
    expect(redacted).toContain('curl -H');
  });

  it('masks a credential in a cURL body', () => {
    const redacted = redactCurl(`curl -d '{"secret":"sk_test_abcdef123"}' https://example.com`);

    expect(redacted).not.toContain('sk_test_abcdef123');
  });
});

describe('redactDeep', () => {
  it('redacts strings nested in objects and arrays', () => {
    const redacted = redactDeep({
      stdout: 'using sk_test_abcdef123',
      requests: [{ url: 'https://example.com?token=xyz789' }],
      count: 3,
      ok: true,
      missing: null,
    });

    expect(redacted.stdout).toBe(`using sk_test_${MASK}`);
    expect(redacted.requests[0]?.url).toBe(`https://example.com?token=${MASK}`);
    expect(redacted.count).toBe(3);
    expect(redacted.ok).toBe(true);
    expect(redacted.missing).toBeNull();
  });

  it('leaves a plain string redacted in place', () => {
    expect(redactDeep('ghp_abcdefghijklmnop')).toBe(`ghp_${MASK}`);
  });
});

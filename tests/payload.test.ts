import { describe, expect, it } from 'vitest';

import { serializeForScript } from '../src/shared/payload';

/**
 * The two sequences that can terminate or comment out a `<script>` block
 * regardless of JSON quoting.
 */
const SCRIPT_BREAKERS = ['</script', '<!--', '<script'];

describe('serializeForScript', () => {
  it('round-trips a payload unchanged', () => {
    const payload = {
      title: 'Nightly Regression',
      tests: [{ title: 'a › b', duration: 1_234 }],
      nested: { deep: { deeper: [1, null, true, 'x'] } },
    };

    expect(JSON.parse(serializeForScript(payload))).toEqual(payload);
  });

  it('neutralises a closing script tag in a test title', () => {
    const serialised = serializeForScript({ title: '</script><script>alert(1)</script>' });

    expect(serialised).not.toContain('</script');
    expect(serialised).not.toContain('<script');
    expect(JSON.parse(serialised).title).toBe('</script><script>alert(1)</script>');
  });

  it('neutralises an HTML comment opener', () => {
    // `<!--` inside a script block starts a legacy comment in some parsers, so
    // the rest of the payload would silently stop executing.
    const serialised = serializeForScript({ note: '<!-- x -->' });

    expect(serialised).not.toContain('<!--');
    expect(JSON.parse(serialised).note).toBe('<!-- x -->');
  });

  it('escapes the JavaScript line terminators that break a string literal', () => {
    // U+2028 and U+2029 are line terminators to a JavaScript parser but legal
    // inside a JSON string, so a raw one turns valid JSON into a syntax error.
    const serialised = serializeForScript({ a: 'x\u2028y', b: 'x\u2029y' });

    expect(serialised).not.toContain('\u2028');
    expect(serialised).not.toContain('\u2029');
    expect(JSON.parse(serialised)).toEqual({ a: 'x\u2028y', b: 'x\u2029y' });
  });

  it('escapes every injection vector anywhere in the payload, not just the title', () => {
    const payload = {
      tests: [
        {
          title: 'safe',
          error: 'expected </script> to be visible',
          stdout: '<!-- comment -->',
          attachments: [{ name: '</script>.png' }],
        },
      ],
      globalErrors: ['<script>alert(1)</script>'],
    };

    const serialised = serializeForScript(payload);

    for (const breaker of SCRIPT_BREAKERS) {
      expect(serialised).not.toContain(breaker);
    }

    expect(JSON.parse(serialised)).toEqual(payload);
  });

  it('survives a real script block', () => {
    // The serialised string is embedded verbatim between `=` and `;`, so the
    // only proof that it is inert is a real parse of the resulting block. A
    // local object stands in for `window`, which Node does not provide.
    const payload = { evil: '</script><img src=x onerror=alert(1)>' };
    const block = `var scope = {}; scope.data = ${serializeForScript(payload)}; return scope.data;`;
    const evaluated = new Function(block) as () => unknown;

    expect(evaluated()).toEqual(payload);
  });

  it('leaves ordinary text alone', () => {
    const serialised = serializeForScript({ a: 'plain text', b: 'a > b' });

    // `>` is escaped too, so the output must still be *valid JSON* — escaping
    // more than strictly necessary is fine, losing data is not.
    expect(JSON.parse(serialised)).toEqual({ a: 'plain text', b: 'a > b' });
  });

  it('keeps a masked secret masked', () => {
    const serialised = serializeForScript({ stdout: 'key=sk_test_\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' });

    expect(JSON.parse(serialised).stdout).toContain('sk_test_');
  });
});

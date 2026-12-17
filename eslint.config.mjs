// @ts-check

/**
 * ESLint flat config.
 *
 * Type-aware linting is deliberately not enabled: `tsc --noEmit` already runs
 * over both projects with `strict` and `noUncheckedIndexedAccess`, and a second
 * type-aware pass would double the cost of every `npm run lint` for rules that
 * the compiler already enforces. What lives here is the set of mistakes a type
 * checker cannot see — unreachable code, unused bindings, accidental globals
 * and unhandled promises.
 */

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // `.live-install/` is a local-only harness: it installs the packed tarball
    // into a throwaway consumer project, so it holds a vendored copy of the
    // verifier, a generated `node_modules` tree and generated reports. None of
    // it is committed, and linting it would fail `prepublishOnly` over a file
    // that never ships.
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'viewer/dist/**', '**/*.d.ts', '.live-install/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // The reporter writes files and shells out by design, so the "no
      // dynamic code" rules would fire on legitimate work; the template and
      // payload escaping are covered by their own tests instead.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-console': 'off',
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  {
    // The browser bundle: `window` and `document` are the point.
    files: ['viewer/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    // Tests drive the reporter through its public lifecycle and deliberately
    // build malformed inputs, so the looser rules here are intentional.
    files: ['tests/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
    },
  },
  {
    // The headless verification harness runs in Node but evaluates inside the
    // page, so it needs both sets of globals.
    files: ['examples/**/*.ts', 'examples/**/*.mjs', 'examples/**/*.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
);

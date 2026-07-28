import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    // Build output and runtime artifacts - none of them are part of the
    // maintained source tree.
    ignores: [
      'node_modules/',
      'dist/',
      'logs/',
      'assets/',
    ],
  },
  {
    files: ['src/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      ...js.configs.recommended.rules,
      // The codebase deliberately drops values it does not need: bare `catch {}`
      // on best-effort paths, and `_`-prefixed bindings where a signature forces
      // a parameter the body will not read.
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
      // `catch {}` is the codebase's standing idiom for best-effort work (logging,
      // tray, cleanup) that must never break the path it sits on. The intent is
      // documented by the comment above each site, not by a no-op body.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];

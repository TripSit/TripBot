// ESLint flat config. Replaces .eslintrc/.eslintignore (airbnb-base + airbnb-typescript/base + SonarJS),
// which ESLint 10 no longer reads. eslint-config-airbnb-extended is the maintained flat-config port of the
// Airbnb rules: it uses @stylistic for formatting rules, eslint-plugin-import-x for import rules and
// eslint-plugin-n for Node rules, so inline directives name those rules `@stylistic/...`, `import-x/...`
// and `n/...`.
//
// The rule set is kept equivalent to what the old config enforced. SonarJS 4's recommended set is much
// larger than 0.25's, so the old SonarJS rules are listed explicitly; rules the Airbnb port adds beyond
// airbnb-base/airbnb-typescript are switched off below, by name. Adopting any of them is a separate change.
import { configs, plugins } from 'eslint-config-airbnb-extended';
import { createNodeResolver } from 'eslint-plugin-import-x';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';

const tsFiles = ['**/*.ts', '**/*.cts', '**/*.mts'];

// Type-checked against tsconfig.vitest.json instead of tsconfig.json, which excludes them.
const testFiles = [
  'src/vitest/**/*.ts',
  'src/discord/tests/**/*.ts',
  'src/global/tests/**/*.ts',
  'src/irc/tests/**/*.ts',
  'src/docker/tests/**/*.ts',
  '**/*.test.ts',
  'vitest.config.mts',
];

export default [
  {
    name: 'tripbot/ignores',
    ignores: [
      '**/archive/**',
      '**/generated/**',
      '**/legacy/**',
      '**/src/matrix/**',
      '**/src/telegram/**',
      '**/build/**',
      '**/coverage/**',
      '**/@prisma-moodle/**',
      '**/placeholder/**',
      '**/__tests__editreply_/**',
      '**/__tests__integration__/**',
      '**/__tests__modals__/**',
      '**/__tests__send__/**',
      '**/__tests__todo__/**',
      'src/discord/tests/*.test.ts',
      // Linted with its own config (.github/scripts/eslint.config.mjs) by the "Lint delivery controls" CI step.
      '.github/**',
      // Outside the old `eslint --ext .ts,.js` scope and never linted; bringing it under lint is separate work.
      'scripts/verify-guest-webchat.cjs',
    ],
  },
  {
    name: 'tripbot/linter-options',
    // ESLint 8 did not report unused disable directives; ESLint 9 started warning about them by default.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },

  // Airbnb base (JS) and Airbnb TypeScript rules.
  plugins.stylistic,
  plugins.importX,
  plugins.node,
  ...configs.base.recommended,
  plugins.typescriptEslint,
  ...configs.base.typescript,

  {
    // The SonarJS 0.25 "recommended" rules. no-one-iteration-loop was dropped from SonarJS; the core
    // no-unreachable-loop rule (enabled by the Airbnb config) covers it.
    name: 'tripbot/sonarjs',
    plugins: { sonarjs },
    rules: {
      'sonarjs/cognitive-complexity': 'error',
      'sonarjs/max-switch-cases': 'error',
      'sonarjs/no-all-duplicated-branches': 'error',
      'sonarjs/no-collapsible-if': 'error',
      'sonarjs/no-collection-size-mischeck': 'error',
      'sonarjs/no-duplicate-string': 'error',
      'sonarjs/no-duplicated-branches': 'error',
      'sonarjs/no-element-overwrite': 'error',
      'sonarjs/no-empty-collection': 'error',
      'sonarjs/no-extra-arguments': 'error',
      'sonarjs/no-gratuitous-expressions': 'error',
      'sonarjs/no-identical-conditions': 'error',
      'sonarjs/no-identical-expressions': 'error',
      'sonarjs/no-identical-functions': 'error',
      'sonarjs/no-ignored-return': 'error',
      'sonarjs/no-nested-switch': 'error',
      'sonarjs/no-nested-template-literals': 'error',
      'sonarjs/no-redundant-boolean': 'error',
      'sonarjs/no-redundant-jump': 'error',
      'sonarjs/no-same-line-conditional': 'error',
      'sonarjs/no-small-switch': 'error',
      'sonarjs/no-unused-collection': 'error',
      'sonarjs/no-use-of-empty-return-value': 'error',
      'sonarjs/no-useless-catch': 'error',
      'sonarjs/non-existent-operator': 'error',
      'sonarjs/prefer-immediate-return': 'error',
      'sonarjs/prefer-object-literal': 'error',
      'sonarjs/prefer-single-boolean-return': 'error',
      'sonarjs/prefer-while': 'error',
    },
  },

  {
    // The Airbnb port sets parserOptions (ecmaVersion 2018, sourceType module), which take precedence over
    // languageOptions when the parser is called, so set both.
    name: 'tripbot/language-options',
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.node, ...globals.es2021 },
      parserOptions: { ecmaVersion: 2022 },
    },
  },
  {
    // As in .eslintrc: plain JS is CommonJS ("type" is unset in package.json) and parsed as a script, so
    // `strict` requires its 'use strict' pragma.
    name: 'tripbot/javascript-source-type',
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: { sourceType: 'script', parserOptions: { sourceType: 'script' } },
  },
  {
    // The resolver airbnb-typescript configured: Node resolution with TypeScript extensions. The port's
    // TypeScript resolver also follows the tsconfig path aliases (@discord/*, @global/*, ...), which makes
    // import-x/no-cycle walk the whole module graph: a full lint took about 3x as long and 2 GB more memory,
    // enough to exhaust the default heap in the pre-commit hook.
    name: 'tripbot/import-resolver',
    files: tsFiles,
    settings: {
      'import-x/resolver-next': [createNodeResolver({
        extensions: ['.ts', '.cts', '.mts', '.d.ts', '.js', '.cjs', '.mjs', '.json'],
      })],
    },
  },
  {
    name: 'tripbot/type-information',
    files: tsFiles,
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    name: 'tripbot/type-information/tests',
    files: testFiles,
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.vitest.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    // Where the port's defaults differ from airbnb-base 15, keep airbnb-base's setting.
    name: 'tripbot/airbnb-base-parity',
    rules: {
      // Node rules from airbnb-base (rules/node.js); n/no-deprecated-api replaces no-buffer-constructor.
      'n/global-require': 'error',
      'n/no-deprecated-api': 'error',
      'n/no-new-require': 'error',
      'n/no-path-concat': 'error',
      // Replaces the deprecated no-new-object rule airbnb-base enabled.
      'no-object-constructor': 'error',
      '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
      '@stylistic/max-statements-per-line': 'off',
      'import-x/default': 'off',
      'import-x/namespace': 'off',
      // ESLint 9 changed this default from true (every loop) to "allExceptWhileTrue".
      'no-constant-condition': ['warn', { checkLoops: 'all' }],
      // noUselessIndex is new in the port.
      'import-x/no-useless-path-segments': ['error', { commonjs: true }],
      // Not in airbnb-base 15.
      'import-x/no-empty-named-blocks': 'off',
      'import-x/no-rename-default': 'off',
      'prefer-object-has-own': 'off',
    },
  },
  {
    name: 'tripbot/airbnb-base-parity/javascript',
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    rules: {
      // airbnb-base: error (the port warns). ESLint 9 changed the caughtErrors default from "none" to "all".
      'no-unused-vars': ['error', {
        vars: 'all', args: 'after-used', ignoreRestSiblings: true, caughtErrors: 'none',
      }],
    },
  },
  {
    name: 'tripbot/airbnb-typescript-parity',
    files: tsFiles,
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {
        vars: 'all', args: 'after-used', ignoreRestSiblings: true, caughtErrors: 'none',
      }],
      // airbnb-typescript 18 enabled these extension rules; the port leaves them to the compiler.
      '@typescript-eslint/no-dupe-class-members': 'error',
      '@typescript-eslint/no-redeclare': 'error',
      // airbnb-typescript leaves this to the TypeScript compiler.
      'import-x/no-unresolved': 'off',
      // Not in airbnb-typescript 18.
      '@stylistic/member-delimiter-style': 'off',
      '@stylistic/type-annotation-spacing': 'off',
      '@stylistic/type-generic-spacing': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/ban-tslint-comment': 'off',
      '@typescript-eslint/class-literal-property-style': 'off',
      '@typescript-eslint/consistent-indexed-object-style': 'off',
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-confusing-non-null-assertion': 'off',
      '@typescript-eslint/no-duplicate-enum-values': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-extra-non-null-assertion': 'off',
      '@typescript-eslint/no-for-in-array': 'off',
      '@typescript-eslint/no-inferrable-types': 'off',
      '@typescript-eslint/no-misused-new': 'off',
      '@typescript-eslint/no-mixed-enums': 'off',
      '@typescript-eslint/no-namespace': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-unnecessary-parameter-property-assignment': 'off',
      '@typescript-eslint/no-unnecessary-qualifier': 'off',
      '@typescript-eslint/no-unnecessary-template-expression': 'off',
      '@typescript-eslint/no-unnecessary-type-arguments': 'off',
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      '@typescript-eslint/no-unnecessary-type-constraint': 'off',
      '@typescript-eslint/no-unsafe-declaration-merging': 'off',
      '@typescript-eslint/no-unsafe-enum-comparison': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/no-unsafe-unary-minus': 'off',
      '@typescript-eslint/no-wrapper-object-types': 'off',
      '@typescript-eslint/prefer-as-const': 'off',
      '@typescript-eslint/prefer-find': 'off',
      '@typescript-eslint/prefer-function-type': 'off',
      '@typescript-eslint/prefer-namespace-keyword': 'off',
      '@typescript-eslint/triple-slash-reference': 'off',
    },
  },

  {
    // TripBot's own settings, carried over from .eslintrc.
    name: 'tripbot/rules',
    rules: {
      // This enforces strict checks on .js files, it's not necessary for .ts files
      // https://www.w3schools.com/js/js_strict.asp
      strict: ['error', 'global'],
      // Removes () around single parameter arrow functions
      '@stylistic/arrow-parens': ['error', 'as-needed'],
      // This is a personal preference to enforce good code
      '@typescript-eslint/no-non-null-assertion': 'warn',
      // Enforce max line length of 120
      '@stylistic/max-len': ['warn', { code: 120 }],
      // Allow allow any on objects, require definition of types
      '@typescript-eslint/no-explicit-any': 'warn',
      // The following will show up as errors, just want to get this pushed for now
      'sonarjs/cognitive-complexity': ['warn', 50],
    },
  },
  {
    name: 'tripbot/tests',
    files: testFiles,
    rules: {
      'import-x/no-extraneous-dependencies': ['error', { devDependencies: true }],
    },
  },
  {
    name: 'tripbot/vitest-config',
    files: ['vitest.config.mts'],
    rules: {
      // This file is a genuine ES module (Vite/Vitest config); the CJS 'use strict'
      // pragma this rule wants doesn't apply.
      strict: 'off',
    },
  },
];

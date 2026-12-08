import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettier from 'eslint-config-prettier/flat'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default defineConfig([
  globalIgnores([
    'dist/**',
    'dist-desktop/**',
    'src-tauri/target/**',
    'src-tauri/gen/**',
    'coverage/**',
    '.vitest/**',
    'test-results/**',
    'playwright-report/**',
    '.pwa-test-builds/**',
    'release/**',
  ]),
  {
    files: ['**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['supabase/functions/**/index.mjs'],
    languageOptions: { globals: { Deno: 'readonly' } },
  },
  {
    files: [
      'prototypes/media-01/{app,probe}.mjs',
      'prototypes/audio-01/{app,audio,storage,probe}.mjs',
      'native-tests/*.mjs',
    ],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['prototypes/audio-01/sw.mjs'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['src/**/*.tsx'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
  },
  prettier,
])

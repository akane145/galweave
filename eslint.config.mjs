import globals from 'globals';
import sveltePlugin from 'eslint-plugin-svelte';

const unusedVarsOptions = {
  args: 'after-used',
  argsIgnorePattern: '^_',
  caughtErrors: 'none',
  ignoreRestSiblings: true,
  varsIgnorePattern: '^_',
};

const svelteRunesGlobals = {
  $state: 'readonly',
  $derived: 'readonly',
  $effect: 'readonly',
  $props: 'readonly',
  $bindable: 'readonly',
  $inspect: 'readonly',
  $host: 'readonly',
};

export default [
  {
    ignores: [
      'dist/**',
      'dist-single/**',
      'release-v*/**',
      'node_modules/**',
      'src-tauri/target/**',
      'src-tauri/gen/**',
    ],
  },
  ...sveltePlugin.configs['flat/recommended'],
  // 前端源码：JS / Svelte Runes 模块 / Web Worker
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.worker,
        ...svelteRunesGlobals,
        __GALWEAVE_NO_MT__: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', unusedVarsOptions],
    },
  },
  // Svelte 组件
  {
    files: ['src/**/*.svelte'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...svelteRunesGlobals,
        __GALWEAVE_NO_MT__: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', unusedVarsOptions],
    },
  },
  // Node 侧：单测、构建脚本、配置文件
  {
    files: [
      'tests/**/*.mjs',
      'scripts/**/*.mjs',
      'scripts/**/*.js',
      'vite.config.js',
      'svelte.config.js',
      '*.config.mjs',
    ],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', unusedVarsOptions],
    },
  },
];

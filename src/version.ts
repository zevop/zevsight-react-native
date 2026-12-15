declare const __ZS_VERSION__: string;

/** package.json's version, put in at build time (tsup and vitest define it). */
export const VERSION: string = typeof __ZS_VERSION__ === 'string' ? __ZS_VERSION__ : '0.0.0';

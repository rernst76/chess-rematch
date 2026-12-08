declare const __APP_VERSION__: string;

/** Root package.json `version`, baked in at build time (plan U.1). The Worker reports the same value. */
export const APP_VERSION: string = __APP_VERSION__;

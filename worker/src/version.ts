import pkg from '../../package.json' with { type: 'json' };

/** The release version (root package.json), baked in at build (plan U.1). The PWA bakes in the same value (spec §11.5). */
export const APP_VERSION: string = pkg.version;

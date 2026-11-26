const sourceCondition = "@sendwich/source";

/** @typedef {Readonly<Record<string, string>>} Fields */
/** @typedef {Readonly<Record<string, Fields>>} Entries */
/** @typedef {{ readonly dependencies?: Fields, readonly devDependencies?: Fields, readonly exports?: Entries, readonly imports?: Entries, readonly scripts?: Fields }} Manifest */

/** @param {Entries | undefined} entries */
const withoutSourceCondition = (entries) =>
  entries === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(entries).map(([entry, conditions]) => [
          entry,
          Object.fromEntries(
            Object.entries(conditions).filter(
              ([condition]) => condition !== sourceCondition
            )
          ),
        ])
      );

/** @param {Fields | undefined} dependencies */
const asCaretRanges = (dependencies) =>
  dependencies === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(dependencies).map(([name, version]) => [
          name,
          /^\d/u.test(version) ? `^${version}` : version,
        ])
      );

/** @param {Manifest} manifest */
const publishable = (manifest) => {
  const { devDependencies: _dev, scripts: _scripts, ...published } = manifest;

  return {
    ...published,
    dependencies: asCaretRanges(manifest.dependencies),
    exports: withoutSourceCondition(manifest.exports),
    imports: withoutSourceCondition(manifest.imports),
  };
};

export const hooks = { beforePacking: publishable };

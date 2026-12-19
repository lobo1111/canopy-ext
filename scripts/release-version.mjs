const STABLE = /^\d+\.\d+\.\d+$/;
const TAG = /^v\d+\.\d+\.\d+$/;

function parts(version) {
  return version.split('.').map(Number);
}

/** Stable x.y.z only. Returns -1, 0, or 1. */
export function compareSemver(a, b) {
  if (!STABLE.test(a) || !STABLE.test(b)) {
    throw new Error('compareSemver requires stable semver');
  }
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Release publishes the unpublished stable package.json version.
 * Intermediate Feature to VSIX versions need not have GitHub releases.
 */
export function selectReleaseVersion(packageVersion, lastPublishedTag) {
  if (!STABLE.test(packageVersion)) {
    throw new Error('package.json version must be stable semver');
  }
  if (!lastPublishedTag) {
    throw new Error('No prior release tag found to base notes on');
  }
  if (!TAG.test(lastPublishedTag)) {
    throw new Error(`Unexpected last tag ${lastPublishedTag}`);
  }
  const published = lastPublishedTag.slice(1);
  const cmp = compareSemver(packageVersion, published);
  if (cmp === 1) return packageVersion;
  if (cmp === 0) {
    throw new Error(
      `No unpublished Feature to VSIX version: package.json ${packageVersion} matches last published ${lastPublishedTag}`,
    );
  }
  throw new Error(`package.json ${packageVersion} is behind last published ${lastPublishedTag}`);
}

/**
 * Advisories that do not reach the release installed.
 *
 * An advisory names a range of releases. Now and then the range takes in one
 * that never had the vulnerable code. Such a release is written down in
 * `.dependency-security-exceptions.json`, under `notAffected`, with what was
 * read to know it. The entry holds for those exact versions and that advisory
 * only: another version installed, or another advisory on the same package,
 * is reported as any other.
 */

const REQUIRED = ['package', 'advisoryId', 'versions', 'reason', 'reviewedBy'];

/** Whether what `npm audit --json` printed is a report, not an error. */
export function isAuditReport(output) {
  const { vulnerabilities } = output ?? {};
  return (
    typeof vulnerabilities === 'object' &&
    vulnerabilities !== null &&
    output.error === undefined
  );
}

/** Why an entry cannot be used, or null. */
export function invalidNotAffected(entry) {
  const missing = REQUIRED.find((field) => !entry?.[field]);
  if (missing) {
    return `"notAffected" entry for "${entry?.package || 'unknown'}" has no "${missing}"`;
  }
  if (!/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(entry.advisoryId)) {
    return `"${entry.advisoryId}" is not a GitHub advisory id`;
  }
  const { versions } = entry;
  if (
    !Array.isArray(versions) ||
    versions.length === 0 ||
    !versions.every((version) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version))
  ) {
    return `"notAffected" entry for "${entry.package}" needs exact versions, not a range`;
  }
  return null;
}

/**
 * The packages of an `npm audit` report with nothing left to report, once the
 * advisories that do not reach what is installed are taken away: the package
 * the advisory is about, and those reported only because they depend on it.
 *
 * @param vulnerabilities `vulnerabilities` of the report, by package.
 * @param lockPackages `packages` of the workspace's lockfile, by location.
 * @param notAffected the valid `notAffected` entries.
 */
export function clearedPackages(vulnerabilities, lockPackages, notAffected) {
  const advisoryCleared = (name, { url }) => {
    const entry = notAffected.find(
      (item) =>
        item.package === name && url?.split('/').pop() === item.advisoryId,
    );
    const nodes = vulnerabilities[name].nodes ?? [];
    return (
      entry !== undefined &&
      nodes.length > 0 &&
      nodes.every((node) =>
        entry.versions.includes(lockPackages[node]?.version),
      )
    );
  };

  // Every advisory a package is reported for, its own and those of what it
  // depends on. Packages can depend on each other in a circle.
  const nothingLeft = (name) => {
    const seen = new Set([name]);
    let advisories = 0;
    for (const at of seen) {
      const via = vulnerabilities[at]?.via ?? [];
      if (via.length === 0) return false;
      for (const item of via) {
        if (typeof item === 'string') {
          seen.add(item);
        } else {
          if (!advisoryCleared(at, item)) return false;
          advisories += 1;
        }
      }
    }
    return advisories > 0;
  };
  return new Set(Object.keys(vulnerabilities).filter(nothingLeft));
}

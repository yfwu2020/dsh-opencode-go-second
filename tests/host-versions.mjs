import semver from 'semver';

// DSH's npm "latest" tag can lag behind releases marked "next".
// Probe the newest stable and RC even if outside our declared range.
export function selectHosts(versions, scheduled = false) {
  const releases = versions.filter(v => typeof v === 'string' &&
    /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(v) && semver.valid(v) &&
    semver.gte(v, '0.2.1-rc.1')).sort(semver.rcompare);
  if (!releases.length) throw new Error('npm returned no eligible DSH releases');
  const fixed = scheduled ? [] : ['0.2.1-rc.1', '0.2.2-rc.1', '0.3.0-rc.1', '0.4.0-rc.1'];
  return [...new Set([...fixed, releases.find(v => !semver.prerelease(v)),
    releases.find(v => semver.prerelease(v))].filter(Boolean))];
}

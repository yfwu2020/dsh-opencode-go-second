import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import semver from 'semver';

test('npm host constraints accept every supported prerelease line and reject unsupported hosts',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  const ranges={dsh:pkg.engines.dsh,...Object.fromEntries(Object.entries(pkg.peerDependencies).filter(([name])=>name.startsWith('@deepseek-ai/dsh-')))};
  for(const [name,range] of Object.entries(ranges)) {
    for(const version of ['0.2.1-rc.1','0.2.1-rc.2','0.2.1','0.2.2-rc.1','0.2.2-rc.5','0.2.2'])assert.ok(semver.satisfies(version,range),`${name} rejects supported host ${version}`);
    for(const version of ['0.2.0-rc.2','0.2.3-rc.1','0.2.3'])assert.ok(!semver.satisfies(version,range),`${name} accepts unsupported host ${version}`);
  }
});

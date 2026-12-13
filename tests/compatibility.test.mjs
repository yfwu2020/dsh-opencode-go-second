import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import semver from 'semver';

const manifest = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const pkg = manifest('../package.json');

test('npm and DSH accept supported releases and reject untested version lines', () => {
  const ranges = { dsh: pkg.engines.dsh, ...pkg.peerDependencies };
  for (const [name, range] of Object.entries(ranges)) {
    if (name === '@deepseek-ai/schemastery') continue;
    for (const includePrerelease of [false, true]) {
      for (const version of ['0.2.1-rc.1','0.2.1-rc.2','0.2.1','0.2.2-rc.1','0.2.2-rc.5','0.2.2','0.3.0-rc.1','0.3.0']) {
        assert.ok(semver.satisfies(version, range, { includePrerelease }), `${name} rejects supported host ${version}`);
      }
      for (const version of ['0.2.0-rc.2','0.2.3-rc.1','0.2.3','0.3.0-beta.1','0.3.1-rc.1','0.3.1']) {
        assert.ok(!semver.satisfies(version, range, { includePrerelease }), `${name} accepts unsupported host ${version}`);
      }
    }
  }
});

test('the installed host and each peer meet the published plugin requirements', () => {
  for (const [name, range] of Object.entries(pkg.peerDependencies)) {
    const { version } = manifest(`../node_modules/${name}/package.json`);
    assert.ok(semver.satisfies(version, range), `${name}@${version} outside ${range}`);
    if (name === '@deepseek-ai/dsh-llm') {
      assert.ok(semver.satisfies(version, pkg.engines.dsh, { includePrerelease: true }));
    }
  }
});

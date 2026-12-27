import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import semver from 'semver';
import { selectHosts } from './host-versions.mjs';
import { Context } from '@deepseek-ai/cordis';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import * as plugin from '../index.mjs';

const manifest = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const pkg = manifest('../package.json');
const route = 'opencode-go-second';
const raw = { providers: { [route]: { apiKeyEnv: 'GO_TEST_REF', models: [{ id: 'deepseek-v4.1-flash' }] } } };

test('known npm prereleases and future DSH 0.x hosts pass admission without exemptions', () => {
  const ranges = { dsh: pkg.engines.dsh, ...pkg.peerDependencies };
  for (const [name, range] of Object.entries(ranges)) {
    if (name === '@deepseek-ai/schemastery') continue;
    for (const version of ['0.2.1-rc.1','0.2.1','0.2.2-rc.5','0.3.0-rc.1','0.4.0-rc.1','0.4.0','0.5.0','0.10.3']) {
      assert.ok(semver.satisfies(version, range), `${name} rejects ${version}`);
    }
    // The desktop preflight uses includePrerelease even for new patch/minor lines.
    for (const version of ['0.4.1-rc.1','0.5.0-rc.1','0.10.3-rc.2']) {
      assert.ok(semver.satisfies(version, range, { includePrerelease: true }), `${name} rejects ${version}`);
    }
    for (const version of ['0.2.0-rc.2','0.2.1-alpha.1','1.0.0-rc.1','1.0.0']) {
      assert.ok(!semver.satisfies(version, range, { includePrerelease: true }), `${name} accepts ${version}`);
    }
  }
});

test('the installed host and each peer meet desktop requirements', () => {
  for (const [name, range] of Object.entries(pkg.peerDependencies)) {
    const { version } = manifest(`../node_modules/${name}/package.json`);
    assert.ok(semver.satisfies(version, range, { includePrerelease: true }), `${name}@${version} outside ${range}`);
    if (name === '@deepseek-ai/dsh-llm') {
      assert.ok(semver.satisfies(version, pkg.engines.dsh, { includePrerelease: true }));
      if (process.env.DSH_TEST_VERSION) assert.equal(version, process.env.DSH_TEST_VERSION);
    }
  }
});

test('real Cordis and LLM services register, list and unload the second route', async t => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  root.provide('credentials');
  root.set('credentials', { resolve: async ref => {
    assert.equal(ref, 'GO_TEST_REF');
    return { value: 'test-only' };
  } });
  const llm = new LlmRuntime(root);
  const scope = root.plugin({
    name: plugin.name, inject: plugin.inject,
    apply(ctx) { plugin.apply(ctx, plugin.Config(structuredClone(raw)), { cacheFile: null }); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await llm.listModels(route)).map(m => m.id), ['deepseek-v4.1-flash']);
  assert.equal(llm.listConfigurableProviders().find(p => p.provider === route)?.settingsNs, plugin.name);
  assert.equal(typeof llm.registerModelDiscovery, 'function');
  await scope.dispose();
  assert.equal(llm.listProviders().length, 0);
  assert.equal(llm.listConfigurableProviders().length, 0);
});

function host() {
  const warnings = [], routes = [];
  const ctx = {
    fiber: {}, logger: { warn: message => warnings.push(message) },
    on() {}, inject() {}, get: key => key === 'credentials' ? { resolve: async () => ({value:'test-only'}) } : undefined,
    llm: { registerAdapter(ids) { routes.push(...ids); return { replace() {} }; } },
  };
  return { ctx, warnings, routes };
}

test('a missing required service stops registration with an actionable error', () => {
  for (const [remove, message] of [
    [ctx => { delete ctx.llm.registerAdapter; }, /llm.registerAdapter/],
    [ctx => { ctx.get = () => ({}); }, /credentials.resolve/],
  ]) {
    const { ctx, routes } = host();
    remove(ctx);
    assert.throws(() => plugin.apply(ctx, plugin.Config(raw), { cacheFile: null }), message);
    assert.deepEqual(routes, []);
  }
});

test('optional settings and discovery changes do not prevent chat registration', () => {
  const { ctx, routes, warnings } = host();
  plugin.apply(ctx, plugin.Config(raw), { cacheFile: null });
  assert.deepEqual(routes, [route]);
  assert.match(warnings.join(' '), /registerConfigurableProviders/);
  assert.match(warnings.join(' '), /registerModelDiscovery/);
});


test('release tracking chooses the newest stable and RC numerically and never silently skips an empty registry', () => {
  const versions = ['0.0.1-rc.1', '0.4.0-rc.1', '0.10.0-rc.10', '0.10.0-rc.3', '0.9.1', '0.11.0-alpha.1', '0.4.1'];
  assert.deepEqual(selectHosts(versions, true), ['0.9.1', '0.10.0-rc.10']);
  assert.deepEqual(selectHosts(['0.4.0-rc.1']), ['0.2.1-rc.1', '0.2.2-rc.1', '0.3.0-rc.1', '0.4.0-rc.1']);
  assert.deepEqual(selectHosts(['1.0.0-rc.1'], true), ['1.0.0-rc.1']);
  assert.throws(() => selectHosts([], true), /no eligible/);
});

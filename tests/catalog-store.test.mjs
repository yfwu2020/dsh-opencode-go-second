import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalogStore } from '../catalog-store.mjs';
import { secondGoModels } from '../catalog.mjs';
import { buildProfiles } from '../profiles.mjs';

const route = 'opencode-go-second';
const googleId = 'gemini-4-argon-contributor', catId = 'cat-jam-free';
const metadata = { npm: '@ai-sdk/openai-compatible', models: {
  [googleId]: { id: googleId, name: 'Gemini 4 Argon Contributor', provider: { npm: '@ai-sdk/google' }, reasoning: true, temperature: false,
    reasoning_options: [{ type: 'effort', values: ['low','medium','high'] }], modalities: { input: ['text','image','audio','pdf'] }, limit: { context: 1048576, output: 65536 } },
  [catId]: { id: catId, name: 'Cat Jam Free', reasoning: true, interleaved: { field: 'reasoning_content' },
    reasoning_options: [{ type: 'effort', values: ['low','medium','high','xhigh','max'] }], modalities: { input: ['text'] }, limit: { context: 262144, output: 131072 } },
} };
test('new metadata becomes callable and survives restart without caching credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(),'go-catalog-')); const file = join(dir,'catalog.json');
  const requests = [];
  const fetcher = async (url, options) => { requests.push({ url, options }); return new Response(JSON.stringify({ 'opencode-go': metadata })); };
  try {
    const store = createCatalogStore({ file, fetcher });
    await store.refresh([...secondGoModels.keys(), googleId, catId]);
    assert.equal(requests[0].url, 'https://models.dev/api.json');
    assert.ok(!requests[0].options?.headers?.authorization);
    assert.equal(store.models.get(googleId).api, 'google-generative-ai');
    assert.equal(store.models.get(googleId).baseUrl, 'https://opencode.ai/inference/go/v1');
    assert.deepEqual(store.models.get(googleId).input, ['text','image']);
    assert.equal(store.models.get(catId).compat.requiresReasoningContentOnAssistantMessages, true);
    assert.equal(store.models.get(catId).thinkingLevelMap.max, 'max');
    const restored = createCatalogStore({ file, fetcher });
    const profile = buildProfiles({ [route]: { apiKeyEnv: 'SECOND_TEST_REF', models: [{ id: googleId }, { id: catId }] } }, restored.models).get(route);
    assert.deepEqual(profile.piProvider.getModels().map(m => m.id), [googleId,catId]);
    assert.ok(!readFileSync(file,'utf8').includes('SECOND_TEST_REF'));
    const before = [...restored.models.keys()];
    assert.deepEqual(await restored.refresh(['unverified-new-model']), []);
    assert.deepEqual([...restored.models.keys()], before);
  } finally { rmSync(dir,{ recursive:true,force:true }); }
});

test('missing, invalid, non-chat and unsupported metadata do not block valid new models or pollute the cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'go-partial-')), file = join(dir, 'catalog.json');
  const chat = { name: 'Verified Chat', modalities: { input: ['text'], output: ['text'] }, limit: { context: 4096, output: 1024 } };
  const published = { npm: '@ai-sdk/openai-compatible', models: {
    'valid-chat': chat,
    'invalid-chat': { ...chat, limit: { context: 0, output: 1024 } },
    'embedding-model': { ...chat, modalities: { input: ['text'], output: ['embedding'] } },
    'future-model': { ...chat, provider: { npm: '@ai-sdk/unknown-future-protocol' } },
  } };
  try {
    const store = createCatalogStore({ file, fetcher: async () => new Response(JSON.stringify({ 'opencode-go': published })) });
    const found = await store.refresh(['missing-model', 'invalid-chat', 'embedding-model', 'future-model', 'valid-chat', 'deepseek-v4.1-flash']);
    assert.deepEqual(found.map(model => model.id), ['valid-chat', 'deepseek-v4.1-flash']);
    assert.equal(store.models.get('valid-chat').api, 'openai-completions');
    assert.equal(store.models.get('valid-chat').maxTokens, 1024);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(saved.models), ['valid-chat']);
    const restored = createCatalogStore({ file });
    assert.equal(restored.models.get('valid-chat').contextWindow, 4096);
    for (const id of ['missing-model', 'invalid-chat', 'embedding-model', 'future-model']) assert.equal(restored.models.has(id), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('failed cache persistence cannot activate a partially refreshed catalog', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'go-persist-'));
  writeFileSync(join(dir, 'blocked'), 'not a directory');
  const file = join(dir, 'blocked', 'catalog.json');
  const store = createCatalogStore({ file, fetcher: async () => new Response(JSON.stringify({ 'opencode-go': metadata })) });
  try {
    await assert.rejects(() => store.refresh([googleId]), error => ['ENOTDIR', 'EEXIST'].includes(error.code));
    assert.equal(store.models.has(googleId), false);
    assert.equal(store.models.has('deepseek-v4.1-flash'), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('transport failure and cancellation still leave the live catalog unchanged', async () => {
  const offline = createCatalogStore({ file: null, fetcher: async () => { throw Error('offline'); } });
  await assert.rejects(() => offline.refresh([googleId]), /offline/);
  assert.equal(offline.models.has(googleId), false);
  const abort = new AbortController();
  const cancelled = createCatalogStore({ file: null, fetcher: async () => {
    abort.abort();
    return new Response(JSON.stringify({ 'opencode-go': metadata }));
  } });
  await assert.rejects(() => cancelled.refresh([googleId], abort.signal), { name: 'AbortError' });
  assert.equal(cancelled.models.has(googleId), false);
});

test('refreshing metadata cannot reduce capabilities of an already usable model', async () => {
  const id='deepseek-v4.1-flash', old=secondGoModels.get(id);
  const catalog=createCatalogStore({file:null,fetcher:async()=>new Response(JSON.stringify({'opencode-go':{npm:'@ai-sdk/openai-compatible',models:{[id]:{name:'Changed',modalities:{input:['text']},limit:{context:10000,output:1000}}}}}))});
  await catalog.refresh([id]);
  assert.deepEqual(catalog.models.get(id),old);
});

test('saved new models wait for manual metadata recovery when cache is missing', () => {
  const config = { [route]: { apiKeyEnv: 'SECOND_TEST_REF', models: [{ id: catId }] } };
  const profiles = buildProfiles(config, secondGoModels, { allowMissingMetadata: true });
  assert.deepEqual(profiles.get(route).piProvider.getModels(), []);
  assert.throws(() => buildProfiles(config, secondGoModels), /No verified Go protocol metadata/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoSpecializedClient } from '../specialized.mjs';
const signal = () => new AbortController().signal;
const question = { name: 'urgent', type: 'noul', instructions: 'Is this urgent?' };
const json = data => Response.json(data);

// Regressions: wrong endpoint/model/key, fabricated answers or vectors, and unbounded or uncancellable calls.
test('all decision IDs use the Go System One endpoint and the current second credential', async () => {
  let key = 'test-second-key', calls = 0;
  const client = createGoSpecializedClient({ resolveKey: async () => key, fetcher: async (url, init) => {
    assert.equal(url, 'https://opencode.ai/inference/go/systemone/v1/systemone');
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${key}`);
    assert.match(new Headers(init.headers).get('user-agent'), /dsh-opencode-go-second/);
    const body = JSON.parse(init.body);
    assert.equal(body.state, 'Payments failed.');
    assert.deepEqual(body.questions, { urgent: { type: 'noul', instructions: 'Is this urgent?' } });
    calls++;
    return json({ model: body.model, answers: { urgent: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 8 } });
  }});
  for (const model of ['jev-1.14', 'gemini-decision-1', 'gpt-6-luna-decision']) {
    const result = await client.decide({ model, state: 'Payments failed.', questions: [question] }, signal());
    assert.equal(result.model, model);
    assert.equal(result.answers.urgent.noul, 0.9);
    key = 'test-rotated-key';
  }
  assert.equal(calls, 3);
});

test('choice and score questions preserve criteria and validate matching answers', async () => {
  const client = createGoSpecializedClient({ resolveKey: async () => 'test-key', fetcher: async (_url, init) => {
    const q = JSON.parse(init.body).questions;
    assert.deepEqual(q.kind.criteria, { bug: 'A defect', request: 'A request' });
    assert.deepEqual(q.quality.criteria, ['Poor', 'Fair', 'Good']);
    return json({ answers: { kind: { type: 'choice', choice: 'bug', confidence: 0.8 }, quality: { type: 'score', score: 1.5 } } });
  }});
  const result = await client.decide({ model:'jev-1.14', state:'Example', questions:[
    { name:'kind', type:'choice', instructions:'Classify', choices:[{value:'bug',description:'A defect'},{value:'request',description:'A request'}] },
    { name:'quality', type:'score', instructions:'Rate', levels:['Poor','Fair','Good'] },
  ]}, signal());
  assert.equal(result.answers.kind.choice, 'bug');
  assert.equal(result.answers.quality.score, 1.5);
});

test('all embedding IDs validate and reorder vectors by input index', async () => {
  const client = createGoSpecializedClient({ resolveKey: async () => 'test-key', fetcher: async (url, init) => {
    assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/embeddings');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-key');
    const body = JSON.parse(init.body);
    assert.equal(body.encoding_format, 'float');
    assert.deepEqual(body.input, ['alpha','beta']);
    return json({ data:[{index:1,embedding:[0,1]},{index:0,embedding:[1,0]}],usage:{prompt_tokens:2} });
  }});
  for (const model of ['text-embedding-3-small','qwen3-embedding-8b','gemini-embedding-2']) {
    const result = await client.embed({model,input:['alpha','beta']},signal());
    assert.deepEqual(result.vectors,[[1,0],[0,1]]);
    assert.equal(result.dimensions,2);
  }
});

test('similarity uses one same-model batch and returns scores in descending order with original indices', async () => {
  let calls=0;
  const client=createGoSpecializedClient({resolveKey:async()=>'test-key',fetcher:async(_url,init)=>{
    calls++;
    assert.deepEqual(JSON.parse(init.body).input,['query','opposite','close','exact']);
    return json({data:[{index:0,embedding:[1,0]},{index:1,embedding:[-1,0]},{index:2,embedding:[1,1]},{index:3,embedding:[1,0]}]});
  }});
  const result=await client.similarity({model:'qwen3-embedding-8b',query:'query',candidates:['opposite','close','exact']},signal());
  assert.deepEqual(result.matches.map(x=>x.index),[2,1,0]);
  assert.equal(result.matches[0].score,1);
  assert.ok(Math.abs(result.matches[1].score-Math.SQRT1_2)<1e-10);
  assert.equal(result.matches[2].score,-1);
  assert.equal(calls,1);
});

test('invalid models, inputs and questions fail before credential resolution or network access', async () => {
  const client=createGoSpecializedClient({resolveKey:async()=>assert.fail('must not resolve'),fetcher:async()=>assert.fail('must not fetch')});
  for (const args of [
    {model:'gpt-6-luna',state:'x',questions:[question]},
    {model:'jev-1.14',state:'',questions:[question]},
    {model:'jev-1.14',state:'x',questions:[question,question]},
    {model:'jev-1.14',state:'x',questions:[{...question,type:'choice'}]},
    {model:'jev-1.14',state:'x',questions:[{...question,type:'score',levels:['only one']}]},
  ]) await assert.rejects(client.decide(args,signal()),/模型|内容|问题|选项|等级/);
  for(const args of [{model:'jev-1.14',input:['x']},{model:'text-embedding-3-small',input:[]},{model:'qwen3-embedding-8b',input:['']},{model:'gemini-embedding-2',input:['x'],dimensions:0}])
    await assert.rejects(client.embed(args,signal()),/模型|文本|维度/);
});

test('malformed vectors and decision answers never become successful tool results', async () => {
  let response;
  const client=createGoSpecializedClient({resolveKey:async()=>'test-key',fetcher:async()=>json(response)});
  for(const data of [[],[{index:0,embedding:[1]},{index:0,embedding:[2]}],[{index:0,embedding:[1]},{index:1,embedding:[1,2]}],[{index:0,embedding:[0,0]},{index:1,embedding:[1,0]}]]) {
    response={data};
    await assert.rejects(client.embed({model:'qwen3-embedding-8b',input:['a','b']},signal()),/响应/);
  }
  for(const answer of [undefined,{type:'noul',noul:2},{type:'choice',choice:'yes'}]) {
    response={answers:{urgent:answer}};
    await assert.rejects(client.decide({model:'jev-1.14',state:'x',questions:[question]},signal()),/响应/);
  }
});

test('errors never echo credentials or upstream response text and calls are not automatically retried', async () => {
  let calls=0;
  const secret='test-private-credential';
  const client=createGoSpecializedClient({resolveKey:async()=>secret,fetcher:async()=>{
    calls++; return new Response(secret,{status:429});
  }});
  await assert.rejects(client.embed({model:'qwen3-embedding-8b',input:['a']},signal()),e=>/429/.test(e.message)&&!e.message.includes(secret));
  assert.equal(calls,1);
  const broken=createGoSpecializedClient({resolveKey:async()=>secret,fetcher:async()=>{throw Error(secret)}});
  await assert.rejects(broken.embed({model:'qwen3-embedding-8b',input:['a']},signal()),e=>!e.message.includes(secret));
});

test('cancellation prevents dispatch and interrupts a stalled response body', async () => {
  const controller=new AbortController();controller.abort();
  const client=createGoSpecializedClient({resolveKey:async()=>assert.fail('must not resolve')});
  await assert.rejects(client.embed({model:'qwen3-embedding-8b',input:['a']},controller.signal));
  const stalled=createGoSpecializedClient({resolveKey:async()=>'test-key',timeoutMs:20,fetcher:async()=>new Response(new ReadableStream({start(){},cancel(){}}))});
  await assert.rejects(stalled.embed({model:'qwen3-embedding-8b',input:['a']},signal()),/超时|取消/);
});

test('recognized upstream restrictions become actionable errors without echoing arbitrary server text',async()=>{
  for(const [body,expected] of [
    [{error:{type:'RegionError',message:'This model is not available in your country'}},/地区/],
    [{error:{type:'server_error',message:'Upstream request failed: Endpoint is unavailable.'}},/上游接口当前不可用/],
  ]) {
    const client=createGoSpecializedClient({resolveKey:async()=>'test-key',fetcher:async()=>new Response(JSON.stringify(body),{status:403})});
    await assert.rejects(client.embed({model:'text-embedding-3-small',input:['a']}),expected);
  }
});

test('oversized requests and responses are bounded and stalled fetches time out',async()=>{
  const args={model:'qwen3-embedding-8b',input:Array(16).fill('a'.repeat(32768))};
  const client=createGoSpecializedClient({resolveKey:async()=>assert.fail('must not resolve')});
  await assert.rejects(client.embed(args),/过大/);
  const large=createGoSpecializedClient({resolveKey:async()=>'test-key',fetcher:async()=>new Response(' '.repeat(4*1024*1024+1))});
  await assert.rejects(large.embed({model:'qwen3-embedding-8b',input:['a']}),/过大/);
  const stalled=createGoSpecializedClient({resolveKey:async()=>'test-key',timeoutMs:10,fetcher:async()=>new Promise(()=>{})});
  await assert.rejects(stalled.embed({model:'qwen3-embedding-8b',input:['a']}),/超时/);
});

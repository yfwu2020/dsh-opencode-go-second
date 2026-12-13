import assert from 'node:assert/strict';
import test from 'node:test';
import { registerGoSpecializedTools } from '../specialized-tools.mjs';
import { createGoSpecializedClient } from '../specialized.mjs';
import { apply } from '../index.mjs';

function mountTools(client) {
  const tools = new Map(), disposers = [];
  registerGoSpecializedTools({ tools: { register(definition) {
    tools.set(definition.name, definition);
    return () => tools.delete(definition.name);
  } }, effect(register) { disposers.push(register()); } }, client);
  return { tools, dispose: () => disposers.forEach(dispose => dispose?.()) };
}

test('registered tools expose structured decision/vector results and concise native rendering', async () => {
  const requests=[];
  const client=createGoSpecializedClient({resolveKey:async()=>'test-second-key',fetcher:async(url,init)=>{
    requests.push({url,auth:new Headers(init.headers).get('authorization')});
    return Response.json(url.endsWith('systemone') ? {answers:{urgent:{type:'noul',noul:0.9}}} : {data:[{index:0,embedding:[1,0]},{index:1,embedding:[0,1]}]});
  }});
  const mounted=mountTools(client);
  assert.deepEqual([...mounted.tools.keys()],['opencode_go_decide','opencode_go_embed','opencode_go_similarity']);
  const exec={signal:new AbortController().signal};
  const decide=mounted.tools.get('opencode_go_decide');
  const result=await decide.execute({model:'jev-1.14',state:'urgent',questions:[{name:'urgent',type:'noul',instructions:'Urgent?'}]},exec);
  assert.equal(result.answers.urgent.noul,0.9);
  assert.match(decide.output.render({},result)[0].text,/urgent/);
  const embedded=await mounted.tools.get('opencode_go_embed').execute({model:'qwen3-embedding-8b',input:['a','b']},exec);
  assert.deepEqual(embedded.vectors,[[1,0],[0,1]]);
  assert.ok(mounted.tools.get('opencode_go_embed').output.render({},embedded)[0].text.length<500);
  const sorted=await mounted.tools.get('opencode_go_similarity').execute({model:'text-embedding-3-small',query:'a',candidates:['b']},exec);
  assert.equal(sorted.matches[0].score,0);
  assert.ok(requests.every(r=>r.auth==='Bearer test-second-key'));
  mounted.dispose();assert.equal(mounted.tools.size,0);
});

test('tool validation and caller cancellation prevent any external request',async()=>{
  const mounted=mountTools(createGoSpecializedClient({resolveKey:async()=>assert.fail('must not resolve')}));
  const definition=mounted.tools.get('opencode_go_decide');
  await assert.rejects(definition.execute({model:'unknown',state:'a',questions:[]},{signal:new AbortController().signal}));
  const controller=new AbortController();controller.abort();
  await assert.rejects(mounted.tools.get('opencode_go_embed').execute({model:'qwen3-embedding-8b',input:['a']},{signal:controller.signal}));
});

test('plugin optionally registers tools and reads live second credential references without changing chat selection',async()=>{
  let raw={'opencode-go-second':{apiKeyEnv:'GO_SECOND_TEST',models:[{id:'gpt-6-luna'}]}};
  const injected=[],seen=[],definitions=[];
  const child={tools:{register:d=>{definitions.push(d);return()=>{}}},effect:fn=>fn()};
  const ctx={fiber:{entry:{options:{id:'second'}}},logger:{warn(){}},on(){},
    inject:async(deps,fn)=>{injected.push(deps);if(deps.includes('tools'))await fn(child)},
    get:name=>name==='credentials'?{resolve:async ref=>{seen.push(ref);return {value:'test-'+ref}}}:undefined,
    llm:{registerAdapter:()=>({replace(){}}),registerConfigurableProviders:()=>({replace(){}}),registerModelDiscovery(){}},
  };
  apply(ctx,{providers:{get:()=>raw}},{cacheFile:null});
  // Optional Cordis injection is asynchronous, as is the dynamic tools import.
  for(let i=0;i<40 && !definitions.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(injected.some(deps=>deps.includes('tools')));
  assert.equal(definitions.length,3);
  const saved=globalThis.fetch;
  globalThis.fetch=async(_url,init)=>{
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer test-'+raw['opencode-go-second'].apiKeyEnv);
    return Response.json({data:[{index:0,embedding:[1,0]}]});
  };
  try {
    const args={model:'gemini-embedding-2',input:['example']};
    await definitions[1].execute(args,{signal:new AbortController().signal});
    raw={...raw,'opencode-go-second':{...raw['opencode-go-second'],apiKeyEnv:'GO_SECOND_ROTATED'}};
    await definitions[1].execute(args,{signal:new AbortController().signal});
    assert.deepEqual(seen,['GO_SECOND_TEST','GO_SECOND_ROTATED']);
    assert.deepEqual(raw['opencode-go-second'].models,[{id:'gpt-6-luna'}]);
  } finally {globalThis.fetch=saved}
});

test('real Cordis tool registry disposes all specialized tools when the plugin context unloads',async()=>{
  const {Context}=await import('@deepseek-ai/cordis');
  const {default:ToolsService}=await import('@deepseek-ai/dsh-tools');
  const ctx=new Context();ctx.provide('systemPrompt');ctx.systemPrompt={tools:()=>()=>{}};
  const tools=new ToolsService(ctx);
  if (typeof tools.setRoot === 'function') {
    const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline');
    tools.setRoot(new NativeToolRegistry());
  }
  const names = () => (tools.getAll?.() ?? tools.schemas()).map(tool => tool.name);
  const scope = ctx.plugin({
    name: 'go-tools-test',
    apply(child) {
      registerGoSpecializedTools(child,createGoSpecializedClient({resolveKey:async()=>'test-key'}));
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(names(),['opencode_go_decide','opencode_go_embed','opencode_go_similarity']);
  await scope.dispose();
  assert.deepEqual(names(),[]);
  await ctx.fiber.dispose();
});

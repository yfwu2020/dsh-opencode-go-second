import metadata from './package.json' with { type: 'json' };

export const DECISION_MODELS = ['jev-1.14', 'gemini-decision-1', 'gpt-6-luna-decision'];
export const EMBEDDING_MODELS = ['text-embedding-3-small', 'qwen3-embedding-8b', 'gemini-embedding-2'];
class GoToolError extends Error {}
const fail = message => { throw new GoToolError(message); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 32768;
const probability = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const dimensions = value => value === undefined || (Number.isSafeInteger(value) && value > 0 && value <= 4096);
const usage = value => Object.fromEntries(Object.entries(record(value) ? value : {}).filter(([key, item]) =>
  ['input_tokens', 'output_tokens', 'prompt_tokens', 'total_tokens', 'cost'].includes(key) && typeof item === 'number' && Number.isFinite(item) && item >= 0));
function httpFailure(status, data) {
  const error = data?.error;
  const message = typeof error?.message === 'string' ? error.message : '';
  // Translate known categories only; arbitrary upstream text can contain secrets.
  const reason = error?.type === 'RegionError' || /not available in your country/i.test(message) ? '该模型不支持当前请求所在地区。' :
    /endpoint is unavailable/i.test(message) ? '该模型的上游接口当前不可用。' :
    error?.type === 'EntitlementError' ? '当前密钥没有可用的 Go 订阅权限。' : '请检查权限、额度和输入限制。';
  fail(`Go 模型服务返回 HTTP ${status}；${reason}`);
}

function decisionRequest(args) {
  if (!DECISION_MODELS.includes(args?.model)) fail('请选择支持的 Go 决策模型。');
  if (!text(args.state)) fail('待判断内容不能为空，且不能超过 32768 个字符。');
  if (!Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 32) fail('请提供 1–32 个问题。');
  const seen = new Set();
  const questions = args.questions.map(question => {
    if (!record(question) || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(question.name) || seen.has(question.name) || !text(question.instructions)) fail('问题名称需唯一，且每个问题都需要说明。');
    seen.add(question.name);
    const out = { type: question.type, instructions: question.instructions };
    if (question.type === 'choice') {
      if (!Array.isArray(question.choices) || question.choices.length < 2 || question.choices.length > 32 ||
          question.choices.some(choice => !record(choice) || !text(choice.value) || choice.value.length > 128 || !text(choice.description)) ||
          new Set(question.choices.map(choice => choice.value)).size !== question.choices.length) fail('选择题需要 2–32 个不重复的选项及说明。');
      out.criteria = Object.fromEntries(question.choices.map(choice => [choice.value, choice.description]));
    } else if (question.type === 'score') {
      if (!Array.isArray(question.levels) || question.levels.length < 2 || question.levels.length > 10 || question.levels.some(level => !text(level))) fail('评分题需要按从低到高排列的 2–10 个等级。');
      out.criteria = [...question.levels];
    } else if (question.type !== 'noul') fail('问题类型必须为 noul、choice 或 score。');
    return [question.name, out];
  });
  return { model: args.model, state: args.state, questions: Object.fromEntries(questions) };
}

function embeddingRequest(args) {
  if (!EMBEDDING_MODELS.includes(args?.model)) fail('请选择支持的 Go 向量模型。');
  if (!Array.isArray(args.input) || args.input.length < 1 || args.input.length > 16 || args.input.some(value => !text(value))) fail('请提供 1–16 条非空文本，每条最多 32768 个字符。');
  if (!dimensions(args.dimensions)) fail('向量维度必须为 1–4096 的整数；省略时使用模型默认值。');
  return { model: args.model, input: [...args.input], encoding_format: 'float', ...(args.dimensions === undefined ? {} : { dimensions: args.dimensions }) };
}

function decisionResult(data, body) {
  if (!record(data?.answers)) fail('决策模型响应缺少有效答案。');
  const answers = Object.fromEntries(Object.entries(body.questions).map(([name, question]) => {
    const answer = data.answers[name];
    if (!record(answer) || answer.type !== question.type) fail('决策模型响应的答案类型不匹配。');
    const out = { type: question.type };
    if (question.type === 'noul') {
      if (!probability(answer.noul)) fail('决策模型响应包含无效概率。');
      out.noul = answer.noul;
    } else if (question.type === 'choice') {
      if (typeof answer.choice !== 'string' || !Object.hasOwn(question.criteria, answer.choice)) fail('决策模型响应包含未知选项。');
      out.choice = answer.choice;
    } else {
      if (typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > question.criteria.length - 1) fail('决策模型响应包含无效评分。');
      out.score = answer.score; out.levels = question.criteria;
    }
    if (answer.confidence !== undefined) {
      if (!probability(answer.confidence)) fail('决策模型响应包含无效置信度。');
      out.confidence = answer.confidence;
    }
    if (record(answer.probabilities)) {
      const allowed = question.type === 'choice' ? Object.keys(question.criteria) : question.type === 'score' ? question.criteria.map((_, index) => String(index)) : ['true', 'false'];
      const pairs = Object.entries(answer.probabilities);
      if (pairs.some(([key, value]) => !allowed.includes(key) || !probability(value))) fail('决策模型响应包含无效选项概率。');
      out.probabilities = Object.fromEntries(pairs);
    }
    return [name, out];
  }));
  return { model: body.model, answers, usage: usage(data.usage) };
}

function embeddingResult(data, body) {
  if (!Array.isArray(data?.data) || data.data.length !== body.input.length) fail('向量模型响应数量与输入不匹配。');
  const vectors = new Array(body.input.length); let size;
  for (const row of data.data) {
    const vector = row?.embedding;
    if (!Number.isSafeInteger(row?.index) || row.index < 0 || row.index >= vectors.length || vectors[row.index] ||
        !Array.isArray(vector) || !vector.length || vector.length > 4096 || vector.some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
        !vector.some(value => value !== 0) || (size !== undefined && vector.length !== size) ||
        (body.dimensions !== undefined && vector.length !== body.dimensions)) fail('向量模型响应包含无效维度、索引或数值。');
    size = vector.length; vectors[row.index] = vector;
  }
  return { model: body.model, dimensions: size, vectors, usage: usage(data.usage) };
}

// Scale before normalizing to avoid overflow with otherwise finite vectors.
function unit(vector) {
  const scale = Math.max(...vector.map(Math.abs));
  const scaled = vector.map(value => value / scale);
  const norm = Math.hypot(...scaled);
  return scaled.map(value => value / norm);
}

export function createGoSpecializedClient({ resolveKey, fetcher = (...args) => fetch(...args), timeoutMs = 60000 }) {
  async function post(path, body, callerSignal) {
    const encoded = JSON.stringify(body);
    if (Buffer.byteLength(encoded) > 256 * 1024) fail('请求内容过大，请减少文本或问题数量。');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    let reader, response, rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = () => reject(new GoToolError('Go 工具调用已取消或超时。')); });
    signal.addEventListener('abort', rejectAbort, { once: true });
    const wait = promise => Promise.race([promise, aborted]);
    try {
      if (signal.aborted) fail('Go 工具调用已取消或超时。');
      const key = await wait(Promise.resolve().then(resolveKey));
      if (signal.aborted) fail('Go 工具调用已取消或超时。');
      if (typeof key !== 'string' || !key.trim()) fail('请先配置 OpenCode Go · 2 的 API 密钥。');
      response = await wait(fetcher(`https://opencode.ai/inference/go/${path}`, {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': `dsh-opencode-go-second/${metadata.version}` }, body: encoded,
      }));
      reader = response.body?.getReader();
      if (!reader) {
        if (!response.ok) httpFailure(response.status);
        fail('Go 模型服务返回了空响应。');
      }
      const chunks = []; let length = 0;
      for (;;) {
        const { value, done } = await wait(reader.read());
        if (done) break;
        length += value.byteLength;
        if (!response.ok && length > 8192) break;
        if (length > 4 * 1024 * 1024) fail('Go 模型响应过大，请减少输入数量或向量维度。');
        chunks.push(value);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch {
        if (!response.ok) httpFailure(response.status);
        fail('Go 模型服务返回了无效 JSON 响应。');
      }
      if (!response.ok) httpFailure(response.status, data);
      return data;
    } catch (error) {
      if (signal.aborted) fail('Go 工具调用已取消或超时。');
      if (error instanceof GoToolError) throw error;
      fail('Go 工具请求失败，请检查第二套密钥和网络连接。');
    } finally {
      clearTimeout(timer); signal.removeEventListener('abort', rejectAbort);
      if (reader) void reader.cancel().catch(() => {});
      else if (response?.body) void response.body.cancel().catch(() => {});
    }
  }
  const embed = async (args, signal) => {
    const body = embeddingRequest(args);
    return embeddingResult(await post('openai/v1/embeddings', body, signal), body);
  };
  return {
    async decide(args, signal) {
      const body = decisionRequest(args);
      return decisionResult(await post('systemone/v1/systemone', body, signal), body);
    },
    embed,
    async similarity(args, signal) {
      if (!text(args?.query) || !Array.isArray(args.candidates) || args.candidates.length < 1 || args.candidates.length > 15) fail('请提供查询文本和 1–15 条候选文本。');
      const result = await embed({ model: args.model, input: [args.query, ...args.candidates], dimensions: args.dimensions }, signal);
      const [query, ...candidates] = result.vectors.map(unit);
      const matches = candidates.map((vector, index) => ({ index, text: args.candidates[index], score: Math.max(-1, Math.min(1, vector.reduce((sum, value, i) => sum + value * query[i], 0))) }));
      matches.sort((a, b) => b.score - a.score || a.index - b.index);
      return { model: args.model, matches, usage: result.usage };
    },
  };
}

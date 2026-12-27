// Resolve exports by capability. A moved named export must not break module
// linking before we can diagnose it or keep unrelated chat features running.
import * as credentials from '@deepseek-ai/dsh-credentials';
import * as llm from '@deepseek-ai/dsh-llm';
import * as pi from '@deepseek-ai/dsh-llm-pi-ai';

export function requireMethod(value, name) {
  if (typeof value !== 'function') {
    throw new Error(`OpenCode Go · 2 缺少 DSH 接口 ${name}，请检查插件与 DSH 的兼容性。`);
  }
  return value;
}

export const Config = requireMethod(pi.Config, 'dsh-llm-pi-ai.Config');
export const PiAiAdapter = requireMethod(pi.PiAiAdapter, 'dsh-llm-pi-ai.PiAiAdapter');
export const LlmError = requireMethod(llm.LlmError, 'dsh-llm.LlmError');
export const resolveRetryPolicy = requireMethod(llm.resolveRetryPolicy, 'dsh-llm.resolveRetryPolicy');
export const { attributionHeaders, resolveImageAttachmentAccess } = llm;

// DSH 0.3 moved normalization from dsh-llm to dsh-credentials. Never skip
// validation or fall back to another provider's credentials.
const normalize = requireMethod(typeof credentials.normalizeApiKey === 'function'
  ? credentials.normalizeApiKey : llm.normalizeApiKey, 'normalizeApiKey');

export function checkedApiKey(raw) {
  if (typeof raw === 'string') {
    const result = normalize(raw);
    if (result?.ok === true && typeof result.value === 'string' && /^[\x21-\x7e]+$/.test(result.value)) return result.value;
  }
  throw new LlmError('OpenCode Go · 2 的 API 密钥为空或包含无效字符，请在模型设置中检查。', 'INVALID_CREDENTIAL');
}

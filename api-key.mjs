import * as credentials from '@deepseek-ai/dsh-credentials';
import * as llm from '@deepseek-ai/dsh-llm';

// DSH 0.3 moved key validation from dsh-llm to dsh-credentials.
// Named imports of version-specific exports would fail before registration.
const normalize = credentials.normalizeApiKey ?? llm.normalizeApiKey;

export function checkedApiKey(raw) {
  if (typeof raw === 'string') {
    const result = normalize(raw);
    if (result.ok) return result.value;
  }
  throw new llm.LlmError('OpenCode Go · 2 的 API 密钥为空或包含无效字符，请在模型设置中检查。', 'INVALID_CREDENTIAL');
}

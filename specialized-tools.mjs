import { defineTool } from '@deepseek-ai/dsh-tools';
import { DECISION_MODELS, EMBEDDING_MODELS } from './specialized.mjs';

const string = description => ({ type: 'string', required: true, description });
const strings = description => ({ type: 'array', items: { type: 'string' }, required: true, description });
const model = values => ({ type: 'string', enum: values, required: true, description: 'Exact Go model ID. Uses only the OpenCode Go · 2 credential.' });
const dims = { type: 'integer', description: 'Optional vector dimensions, 1–4096; omit to use the model default. The chosen model must support this size.' };
const content = value => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
const output = render => ({ schema: { type: 'json' }, render });

export function registerGoSpecializedTools(ctx, client) {
  const definitions = [
    defineTool({
      name: 'opencode_go_decide',
      description: 'Use an OpenCode Go decision model to evaluate supplied text with typed yes/no (noul), classification (choice), or rubric score questions. Available models: Jev 1.14, Gemini Decision 1, GPT 6 Luna Decision. Returns probabilities/choices/scores, not generated prose. Text only; 1–32 questions. Use when requested or useful for explicit classification/scoring work. This is a metered API call using the second Go account.',
      parameters: {
        model: model(DECISION_MODELS), state: string('Text to judge, 1–32768 characters. Send only the content relevant to these questions.'),
        questions: { type: 'array', required: true, description: '1–32 independent questions with unique names.', items: {
          type: 'object', additionalProperties: false, properties: {
            name: string('Unique answer key, starting with a letter, followed by letters/digits/underscores; at most 64 characters.'),
            type: { type: 'string', required: true, enum: ['noul', 'choice', 'score'] },
            instructions: string('The specific question or grading instruction.'),
            choices: { type: 'array', description: 'Required only for choice: 2–32 distinct options.', items: {
              type: 'object', additionalProperties: false, properties: { value: string('Option identifier.'), description: string('What counts as this option.') },
            } },
            levels: { type: 'array', items: { type: 'string' }, description: 'Required only for score: 2–10 descriptions ordered from lowest to highest. Returned scores use indices 0 through length−1 and can be fractional.' },
          },
        } },
      },
      output: output((_args, value) => content(value)),
      isConcurrencySafe: () => true,
      execute: (args, exec) => client.decide(args, exec.signal),
    }),
    defineTool({
      name: 'opencode_go_embed',
      description: 'Generate embeddings for 1–16 texts using OpenAI text-embedding-3-small, Qwen3 Embedding 8B, or Gemini Embedding 2 through the second OpenCode Go account. Returns numeric vectors in the structured result for programmatic use (PTC can consume them directly). For comparing/ranking texts, prefer opencode_go_similarity. Text only. Metered API call; no storage or indexing is performed.',
      parameters: {
        model: model(EMBEDDING_MODELS), input: strings('1–16 nonempty texts; at most 32768 characters each.'), dimensions: dims,
        includeVectors: { type: 'boolean', description: 'Also print full vectors into chat. Omit unless the user explicitly needs raw coordinates; this can produce a large response.' },
      },
      output: output((args, value) => content(args.includeVectors ? value : { model: value.model, count: value.vectors.length, dimensions: value.dimensions, usage: value.usage, note: '向量已返回到结构化结果；在 PTC 中可直接读取 vectors。需要在聊天中查看原始数值时设置 includeVectors: true。' })),
      isConcurrencySafe: () => true,
      execute: (args, exec) => client.embed(args, exec.signal),
    }),
    defineTool({
      name: 'opencode_go_similarity',
      description: 'Compare a query with 1–15 candidate texts using one batch of embeddings from the chosen second-account Go model. Returns cosine scores sorted descending, original zero-based indices and candidate text. Scores range from −1 to 1 and are similarities, not probabilities. Use for semantic matching and ranking supplied text; no filesystem access, persistent knowledge base or cross-model vector comparison. Text only, metered API call.',
      parameters: { model: model(EMBEDDING_MODELS), query: string('Query text, at most 32768 characters.'), candidates: strings('1–15 nonempty candidate texts, each at most 32768 characters.'), dimensions: dims },
      output: output((_args, value) => content({ ...value, matches: value.matches.map(match => ({ ...match, text: match.text.length > 300 ? match.text.slice(0, 300) + '…' : match.text })) })),
      isConcurrencySafe: () => true,
      execute: (args, exec) => client.similarity(args, exec.signal),
    }),
  ];
  for (const definition of definitions) ctx.effect(() => ctx.tools.register(definition));
}

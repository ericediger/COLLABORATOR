import { providerEffort } from '../public/models.js';
const str = { type: 'string' };
const arr = items => ({ type: 'array', items });
const obj = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const en = values => ({ type: 'string', enum: values });
export const responseSchema = obj({
  draft: str, summary: str, strengths: arr(str), limitations: arr(str),
  recommendations: arr(obj({ issue: str, passage: str, change: str, requirement: str, priority: en(['required', 'optional']) })),
  dispositions: arr(obj({ recommendationId: str, decision: en(['accept', 'partial', 'reject']), reason: str, action: str })),
  proposals: arr(obj({ text: str, scope: en(['both', 'A', 'B']), rationale: str })),
  confirmations: arr(obj({ itemId: str, version: { type: 'integer' }, decision: en(['accept', 'reject']), reason: str })),
  captainCall: { anyOf: [obj({ question: str, reason: str, blocking: { type: 'boolean' }, position: str, options: arr(str) }), { type: 'null' }] }
});

export function assertSchema(value, schema = responseSchema, path = 'response') {
  if (schema.anyOf) {
    if (!schema.anyOf.some(option => { try { assertSchema(value, option, path); return true; } catch { return false; } })) throw new Error(`${path} has an invalid shape`);
    return;
  }
  if (schema.type === 'null') { if (value !== null) throw new Error(`${path} must be null`); return; }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
    value.forEach((item, i) => assertSchema(item, schema.items, `${path}[${i}]`)); return;
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object`);
    for (const key of schema.required) if (!(key in value)) throw new Error(`${path}.${key} is missing`);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new Error(`${path}.${key} is not allowed`);
      assertSchema(value[key], schema.properties[key], `${path}.${key}`);
    }
    return;
  }
  if (schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type) throw new Error(`${path} must be ${schema.type}`);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path} has an invalid value`);
}

export function validateOutput(output, stage, context) {
  assertSchema(output);
  if (['draft', 'revise1', 'revise2'].includes(stage) && !output.draft.trim() && !output.captainCall?.blocking) throw new Error('A complete draft is required');
  if (stage === 'compare' && !output.summary.trim()) throw new Error('The adviser must provide an assessment');
  if (stage === 'revise1' && !output.captainCall?.blocking) {
    const expected = context.peerReview.recommendations.map(r => r.id).sort();
    const actual = output.dispositions.map(d => d.recommendationId).sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('Every peer recommendation requires exactly one disposition');
    if (output.dispositions.some(d => !d.reason.trim() || !d.action.trim())) throw new Error('Each disposition needs a reason and resulting action');
  }
  const seen = new Set();
  for (const vote of output.confirmations) {
    const item = context.plan?.find(p => p.id === vote.itemId && p.version === vote.version);
    if (!item || seen.has(item.id) || !vote.reason.trim()) throw new Error('Confirmation references an unknown, stale, duplicate, or unexplained plan item');
    seen.add(item.id);
  }
  if (output.captainCall && (!output.captainCall.question.trim() || !output.captainCall.reason.trim())) throw new Error('A captain’s call needs a precise question and reason');
  return output;
}

export const emptyOutput = () => ({ draft: '', summary: '', strengths: [], limitations: [], recommendations: [], dispositions: [], proposals: [], confirmations: [], captainCall: null });

export function cleanInstructions(value) {
  if (typeof value !== 'string') throw new Error('Shared system instructions must be text');
  return value.trim();
}

export function cleanConfig(input, { allowLegacyProvider = false } = {}) {
  const text = (value, max, name) => {
    if (typeof value !== 'string' || value.length > max) throw new Error(`${name} must be text, at most ${max.toLocaleString()} characters`);
    return value.trim();
  };
  const number = (value, min, max, fallback) => {
    const n = value === undefined ? fallback : Number(value);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`A numeric setting must be between ${min} and ${max}`);
    return n;
  };
  const unrestricted = input.unrestricted === true;
  const config = {
    unrestricted,
    mode: input.mode ?? null,
    maxRounds: number(input.maxRounds, 1, 10, 3),
    webResearch: input.webResearch === true,
    title: text(input.title, 160, 'Title'), brief: text(input.brief, unrestricted ? Infinity : 150000, 'Brief'),
    instructions: text(input.instructions ?? '', unrestricted ? Infinity : 30000, 'Instructions'), references: text(input.references ?? '', unrestricted ? Infinity : 250000, 'References'),
    criteria: text(input.criteria ?? '', unrestricted ? Infinity : 30000, 'Criteria'),
    cycles: number(input.cycles, 1, 2, 2), discussionTurns: number(input.discussionTurns, 2, 3, 3),
    maxCalls: unrestricted ? null : number(input.maxCalls, 6, 100, 24), maxOutputTokens: unrestricted ? null : number(input.maxOutputTokens, 1024, 32000, 8192),
    costLimit: !unrestricted && input.costLimit ? number(input.costLimit, 0.01, 10000) : null,
    autoCheckpoint: input.autoCheckpoint === true, demo: input.demo === true, models: {}
  };
  if (config.mode !== null && !['quick','thorough'].includes(config.mode)) throw new Error('Choose Quick bounce or Thorough review');
  if (config.mode === 'quick' && (config.references || input.fileIds?.length || config.webResearch)) throw new Error('Quick bounce uses the prompt only. Use Thorough review for reference material or documents.');
  if (!config.title || !config.brief) throw new Error('Title and brief are required');
  for (const key of ['cycles','discussionTurns','maxRounds','maxCalls','maxOutputTokens']) if (config[key] !== null && !Number.isInteger(config[key])) throw new Error(`${key} must be a whole number`);
  for (const actor of ['A', 'B', 'C']) {
    const model = input.models?.[actor];
    if (!model && actor === 'C') { config.models.C = null; continue; }
    if (config.demo) { config.models[actor] = { provider: 'demo', model: 'practice', inputRate: 0, outputRate: 0, contextChars: 500000 }; continue; }
    if (!model || !['openai', 'anthropic', ...(allowLegacyProvider ? ['google'] : [])].includes(model.provider)) throw new Error(`Choose OpenAI or Anthropic for ${actor}. Gemini is reserved for the facilitator.`);
    const id = text(model.model, 150, 'Model ID');
    if (!/^[a-zA-Z0-9._:-]+$/.test(id)) throw new Error(`Enter a valid API model ID for ${actor}`);
    const effort = model.effort ?? 'default';
    if (!['default','quick','balanced','deep','xhigh','max'].includes(effort)) throw new Error('Invalid reasoning setting');
    providerEffort({ provider: model.provider, model: id, effort });
    config.models[actor] = { provider: model.provider, model: id, effort,
      inputRate: model.inputRate === '' || model.inputRate == null ? null : number(model.inputRate, 0, 10000),
      outputRate: model.outputRate === '' || model.outputRate == null ? null : number(model.outputRate, 0, 10000),
      contextChars: unrestricted ? null : number(model.contextChars, 10000, 2000000, 180000) };
  }
  if (config.costLimit && Object.values(config.models).filter(Boolean).some(m => m.inputRate == null || m.outputRate == null)) throw new Error('Enter input and output prices for each selected model before setting a spending limit');
  return config;
}

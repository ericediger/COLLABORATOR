// Standard USD per million tokens, checked December 15, 2026. User rates take precedence.
const extendedEfforts = ['default', 'quick', 'balanced', 'deep', 'xhigh', 'max'];
const standard = { efforts: extendedEfforts, quickEffort: 'low', inputRate: 8, outputRate: 40 };
export const modelCatalog = [
  { ...standard, provider: 'openai', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', description: 'Flagship reasoning and analysis' },
  { provider: 'openai', id: 'gpt-6-astra', name: 'GPT-6 Astra', description: 'Complex reasoning and demanding work', efforts: ['default','quick','balanced','deep'], quickEffort: 'low' },
  { provider: 'openai', id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', description: 'General professional work', efforts: ['default','quick','balanced','deep'], quickEffort: 'none' },
  { provider: 'openai', id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', description: 'Balanced capability and efficiency', efforts: ['default','quick','balanced','deep'], quickEffort: 'none' },
  { provider: 'openai', id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', description: 'Lightweight ideas and cost-sensitive work', efforts: ['default','quick','balanced','deep'], quickEffort: 'none' },
  { ...standard, provider: 'anthropic', id: 'claude-fable-5-2', name: 'Claude Fable 5.2', description: 'Adaptive thinking is always on' },
  { provider: 'anthropic', id: 'claude-fable-5-1', name: 'Claude Fable 5.1', description: 'Demanding reasoning; thinking stays enabled', efforts: ['default','quick','balanced','deep'], quickEffort: 'low' },
  { provider: 'anthropic', id: 'claude-opus-5', name: 'Claude Opus 5', description: 'Complex professional work', efforts: ['default','quick','balanced','deep'], quickEffort: 'low' },
  { provider: 'anthropic', id: 'claude-sonnet-5', name: 'Claude Sonnet 5', description: 'Responsive everyday writing and idea exchange', efforts: ['default','quick','balanced','deep'], quickEffort: 'low' }
];
export const effortLabels = { default: 'Provider default', quick: 'Quick · less reasoning', balanced: 'Balanced', deep: 'Deep', xhigh: 'Extra', max: 'Max' };
export function modelInfo(provider, id) {
  return modelCatalog.find(m => m.provider === provider && m.id === id);
}
export function providerEffort(model) {
  const effort = model.effort || 'default';
  if (effort === 'default') return null;
  const info = modelInfo(model.provider, model.model);
  if (!info?.efforts.includes(effort)) throw new Error('This model does not support the selected reasoning setting. Choose Provider default.');
  return { quick: info.quickEffort, balanced: 'medium', deep: 'high', xhigh: 'xhigh', max: 'max' }[effort];
}
const preferredPair = () => ({
  A: { provider: 'openai', model: 'gpt-6.3-astra', effort: 'max' },
  B: { provider: 'anthropic', model: 'claude-fable-5-2', effort: 'xhigh' },
  C: null
});
export const runPresets = {
  quick: { mode: 'quick', cycles: 1, models: preferredPair() },
  deep: { mode: 'thorough', cycles: 2, models: preferredPair() }
};

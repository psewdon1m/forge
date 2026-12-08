import { completedOllamaText, inspectLocalOllamaModel, postOllamaJson, validLocalOllamaName } from './ollama-local.mjs';

const outputTokens = 96;
const rule = 'Choose the reading order for the two approved facts. Put the fact with the greatest immediate value for the reader first. Return a JSON array containing the two supplied fact tokens exactly once each. Preserve their values. Do not add language or other facts. If equally important, put processing status first.';

export function orderableSemanticFacts(document) {
  return document?.receiptConfirmed === true && ['complete', 'pending', 'declined'].includes(document.processing) &&
    ['ru', 'en'].includes(document.language);
}

export async function suggestSemanticOrder(port, model, document, signal) {
  if (!validLocalOllamaName(model) || !orderableSemanticFacts(document)) {
    throw new Error('A confirmed local model and two approved facts are required.');
  }
  // Build the entire model input from closed enums. Source material and private review are outside this API.
  const facts = ['processing-status:' + document.processing, 'receipt-confirmation:true'];
  const format = { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string', enum: facts } };
  const messages = [{ role: 'system', content: rule }, { role: 'user', content: JSON.stringify({ language: document.language, facts }) }];
  const info = await postOllamaJson(port, '/api/show', { model },
    AbortSignal.any([signal, AbortSignal.timeout(5000)]), 262_144);
  const modelContext = inspectLocalOllamaModel(info, outputTokens, 2048);
  const inputBytes = Buffer.byteLength(JSON.stringify({ messages, format }));
  if (inputBytes > modelContext.limit) throw new Error('The local model context is too small.');
  const response = await postOllamaJson(port, '/api/chat', {
    model, messages, format, stream: false, think: false,
    options: { temperature: 0, num_predict: outputTokens, num_ctx: modelContext.context },
  }, signal, 8192);
  const text = completedOllamaText(response, model);
  const unsupported = () => Object.assign(new Error('The local model did not return the exact approved facts.'), { code: 'UNSUPPORTED_CLAIM' });
  if (typeof text !== 'string' || Buffer.byteLength(text) > 512 ||
      (response.done_reason != null && response.done_reason !== 'stop')) throw unsupported();
  let order;
  try { order = JSON.parse(text); }
  catch { throw unsupported(); }
  if (!Array.isArray(order) || order.length !== facts.length || !facts.every(fact => order.includes(fact))) {
    throw unsupported();
  }
  return order[0] === facts[0] ? 'processing-first' : 'receipt-first';
}

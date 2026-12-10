import { createHash } from 'node:crypto';
import { postLoopback } from './loopback-http.mjs';

const defaultPort = 11434;
const modelId = /^[a-z0-9][a-z0-9._-]*(?::[a-z0-9._-]+)?$/i;

export function localOllamaPort(fixturePort) {
  return Number.isInteger(fixturePort) && fixturePort > 0 && fixturePort <= 65535 ? fixturePort : defaultPort;
}

export function validLocalOllamaName(model) {
  return typeof model === 'string' && model.length <= 120 && modelId.test(model) && !/(?:[-:]cloud)(?:[-:]|$)/i.test(model);
}

export async function postOllamaJson(port, route, input, signal, bytes) {
  const body = Buffer.from(JSON.stringify(input));
  const raw = await postLoopback(port, route, [body], 'application/json', signal, bytes);
  return JSON.parse(raw.toString('utf8'));
}

export function inspectLocalOllamaModel(info, outputTokens, messageLimit) {
  if (!info || info.remote_model || info.remote_host || info.details?.family === 'cloud' ||
      typeof info.template !== 'string' || !Array.isArray(info.capabilities) || !info.capabilities.includes('completion')) {
    throw new Error('Choose an installed local Ollama text model');
  }
  const modelInfo = info.model_info;
  const arch = modelInfo?.['general.architecture'];
  const context = modelInfo?.[arch + '.context_length'];
  if (typeof arch !== 'string' || !Number.isSafeInteger(context) || context < 1024) {
    throw new Error('Ollama did not report its input context size');
  }
  const padding = 512 + Buffer.byteLength(info.template) * 2;
  const limit = Math.min(messageLimit, context - outputTokens - padding);
  return { limit, context: limit + padding + outputTokens,
    digest: createHash('sha256').update(JSON.stringify([info.modified_at, arch, context, info.template, info.details])).digest('hex') };
}

export function completedOllamaText(response, model) {
  const tag = name => (name.includes(':') ? name : name + ':latest').toLowerCase();
  const toolCalls = response?.message?.tool_calls;
  if (typeof response?.model !== 'string' || tag(response.model) !== tag(model) || response.done !== true ||
      response.message?.role !== 'assistant' || (toolCalls != null && (!Array.isArray(toolCalls) || toolCalls.length !== 0))) {
    return undefined;
  }
  return response.message.content;
}

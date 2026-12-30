import { randomUUID } from 'node:crypto';
import { writeProjectHistory } from './project-history.mjs';

// Only fixed labels and counters leave the workspace. Never copy an IPC payload, URL or error text.
const labels = new Map(
  Object.entries({
    aiProfile: 'AI · Change initial project profile',
    aiInstall: 'AI · Set up offline components',
    aiCheck: 'AI · Check connection',
    aiLogin: 'AI · Sign in to client',
    aiDisconnect: 'AI · Disconnect client',
    aiStart: 'AI · Start managed Qwen',
    aiStop: 'AI · Stop managed Qwen',
    aiDevelopment: 'Development · Change processing settings',
    aiSource: 'Development · Add sources',
    aiAttach: 'Development · Attach source files',
    aiRemove: 'Development · Remove source',
    aiRefresh: 'Development · Request URL refresh',
    aiPolicy: 'AI · Change source sharing',
    aiRevoke: 'AI · Revoke source access',
    aiPurge: 'AI · Purge source',
    aiLive: 'Development · Publish Live revision',
    aiResume: 'Development · Resume saved signal',
    aiRag: 'RAG · Change indexing settings',
    aiIndex: 'RAG · Update index',
    aiExport: 'RAG · Export notebook package',
    aiImport: 'RAG · Import notebook result',
    aiEdge: 'RAG · Review graph relation',
    aiFinding: 'Research · Save finding revision',
    aiMeasure: 'Research · Measure evidence',
    aiExtract: 'Research · Extract evidence',
    aiResearch: 'Research · Answer from sources',
    aiAgent: 'Agent · Answer in project',
    aiBranch: 'AI · Create branch or transfer result',
    aiPublish: 'AI · Publish selected result',
    aiAccess: 'Agent · Change tool permissions',
    aiRoot: 'Agent · Grant directory',
    aiForget: 'Agent · Forget directory',
    aiToolRead: 'Agent · Read project file',
    aiToolList: 'Agent · List project files',
    aiToolWrite: 'Agent · Write project file',
    aiToolWeb: 'Agent · Open public page',
    aiToolSearch: 'Agent · Search web',
    aiToolCommand: 'Agent · Run command',
    aiToolPython: 'Agent · Run isolated Python',
    aiToolMcp: 'Agent · Call Forge MCP',
    aiProject: 'Project Settings · Update project policy',
    aiRebuild: 'Project Settings · Rebuild indexes',
    aiClear: 'Project Settings · Clear cache',
    aiIntegrity: 'Project Settings · Check storage',
    aiCancel: 'AI · Request cancellation',
    aiHistory: 'AI · Write project history',
    aiStorage: 'AI · Open project storage',
  })
);
const quiet = new Set(['aiToolList', 'aiToolRead', 'aiIntegrity', 'aiStorage', 'aiHistory']);
const results = {
  success: 'Success',
  warning: 'Completed with gaps',
  denied: 'Denied',
  error: 'Failed',
  canceled: 'Canceled',
};
export const canceled = Symbol('canceled');
export const connectionActions = new Map(
  Object.entries({
    defaults: 'aiProfile',
    install: 'aiInstall',
    probe: 'aiCheck',
    login: 'aiLogin',
    disable: 'aiDisconnect',
    start: 'aiStart',
    stop: 'aiStop',
  })
);
export const workspaceActions = new Map(
  Object.entries({
    add: 'aiSource',
    pick: 'aiSource',
    drop: 'aiSource',
    attach: 'aiAttach',
    remove: 'aiRemove',
    refresh: 'aiRefresh',
    resume: 'aiResume',
    policy: 'aiPolicy',
    revoke: 'aiRevoke',
    purge: 'aiPurge',
    export: 'aiExport',
    import: 'aiImport',
    edge: 'aiEdge',
    finding: 'aiFinding',
    measure: 'aiMeasure',
    branch: 'aiBranch',
    modelBranch: 'aiBranch',
    publish: 'aiPublish',
    root: 'aiRoot',
    forget: 'aiForget',
    rebuild: 'aiRebuild',
    clear: 'aiClear',
    check: 'aiIntegrity',
    cancel: 'aiCancel',
  })
);
export const toolActions = new Map(
  Object.entries({
    read: 'aiToolRead',
    list: 'aiToolList',
    write: 'aiToolWrite',
    web: 'aiToolWeb',
    search: 'aiToolSearch',
    command: 'aiToolCommand',
    python: 'aiToolPython',
    mcp: 'aiToolMcp',
  })
);
export function failureOutcome(error) {
  if (error?.name === 'AbortError') return 'canceled';
  return /Local Only|outside current selection|isolation is unverified|protected path|read-only session|grant expired|action is disabled|not allowed|access ended|permission denied/i.test(
    error?.message
  )
    ? 'denied'
    : 'error';
}
export async function observeActivity(audit, fields, run) {
  if (!audit || !fields.operation) {
    const value = await run();
    return value === canceled ? undefined : value;
  }
  const started = Date.now();
  let outcome = 'error';
  try {
    const value = await run();
    outcome =
      value === canceled
        ? 'canceled'
        : fields.operation === 'aiToolMcp' && value?.isError
          ? 'error'
          : fields.operation === 'aiIntegrity' && (value.database !== 'ok' || value.faults.length)
            ? 'warning'
            : 'success';
    return value === canceled ? undefined : value;
  } catch (error) {
    outcome = failureOutcome(error);
    throw error;
  } finally {
    await audit({ ...fields, outcome, duration: Date.now() - started });
  }
}
export async function recordActivity(
  diagnostics,
  root,
  {
    projectId,
    nodeId,
    operation,
    correlationId = randomUUID(),
    outcome = 'success',
    duration,
    revision,
    completed,
    failed,
    client,
    trigger,
  }
) {
  const label = labels.get(operation);
  if (!label || !Object.hasOwn(results, outcome)) return;
  const agent = trigger === 'agent';
  const context = { projectId, nodeId, correlationId };
  await diagnostics.aiActivity({
    ...context,
    operation,
    outcome,
    duration,
    revision,
    completed,
    failed,
    trigger: agent ? 'agent' : undefined,
  });
  if (!root || quiet.has(operation)) return;
  const actor =
    agent && ['Local', 'Codex', 'Antigravity'].includes(client)
      ? 'Agent (' + client + ')'
      : agent
        ? 'Agent'
        : ['aiLive', 'aiIndex'].includes(operation)
          ? 'Forge'
          : 'User';
  try {
    await writeProjectHistory(root, {
      event: 'ai',
      reason: 'AI Workspace',
      label,
      result: results[outcome] + (Number.isSafeInteger(revision) ? ' · r' + revision : ''),
      pulse: correlationId,
      activatedBy: actor,
    });
  } catch {
    await diagnostics.aiActivity({ ...context, operation: 'aiHistory', outcome: 'error' });
  }
}

import { writeProjectHistory } from './project-history.mjs';

const operations = {
  local: ['inspectLinkLocal', 'Check links locally'],
  visit: ['inspectLinkPage', 'Inspect page in an isolated session'],
  catalog: ['inspectLinkCatalog', 'Compare with Mozilla add-on catalog'],
  repository: ['inspectLinkRepository', 'Inspect public GitHub repository'],
  qr: ['inspectLinkQr', 'Read QR code locally'],
  clear: ['clearLinkReport', 'Clear link report'],
  read: ['readLinkReport', 'Read saved link report'],
};

export async function recordLinkActivity(diagnostics, directory, { projectId, nodeId, action, rows = [],
  runId, started, client, automatic = false, errorCode, outcome }) {
  const [operation, label] = operations[action];
  const blocked = rows.some(row => row.level === 'red');
  const warning = rows.some(row => row.level === 'yellow');
  const incomplete = rows.some(row => row.coverage === 'Incomplete' ||
    row.detail?.coverage.some(step => step.state !== 'complete'));
  if (!errorCode && !outcome) {
    if (rows.some(row => row.detail?.coverage.some(step => step.reason === 'route_unverified'))) errorCode = 'LINK_ROUTE_UNVERIFIED';
    else if (blocked) errorCode = 'LINK_BLOCKED';
    else if (incomplete) errorCode = 'LINK_INCOMPLETE';
    else if (warning) errorCode = 'LINK_WARNING';
  }
  const status = outcome ?? (errorCode ? 'warning' : 'success');
  const event = { projectId, nodeId, operation, outcome: status, errorCode, runId, started,
    agent: !!client, count: rows.length };
  void diagnostics.linkActivity(event);
  if (!directory || action === 'read') return;
  const reason = client ? 'Agent' : automatic ? 'Automatic' : 'Manual';
  const result = [status, errorCode, rows.length + ' links'].filter(Boolean).join(' · ');
  try {
    await writeProjectHistory(directory, {
      event: 'link-inspection-' + action, reason, label, result, pulse: runId,
      activatedBy: client ? 'Agent (' + client + ')' : 'User',
    });
  } catch {
    void diagnostics.linkActivity({ ...event, outcome: 'warning', errorCode: 'LINK_HISTORY_FAILED' });
    return 'Forge could not write this Link Inspection entry to project history.';
  }
}

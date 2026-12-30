import { execFile } from 'node:child_process';
import { link, lstat, mkdtemp, open, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { projectFolder } from './project-history.mjs';

const run = promisify(execFile);
const history = `READ FIRST — Project work journals

Start one journal per substantial goal, such as implementing a feature.
Use .history/YYYY-MM-DD-short-goal.md with the UTC start date and a short
lowercase, hyphenated description. Example: .history/2026-12-10-image-import.md

Reuse the goal's journal for small tasks, follow-ups and related changes.
A single chat can cover several goals. Several agents can share one goal.
Before writing, check for an existing journal. Append each complete entry
in one operation, coordinating concurrent writers. Preserve earlier entries.
Keep credentials, private keys and sensitive data out of the journal.

Example entry — replace every field with the actual details.
Use an ISO 8601 UTC timestamp with milliseconds. Identify the agent and
chat ID, or a session or run ID when a chat ID is unavailable. Record the
requester as the user, the delegating agent or the automation and its ID.

## 2026-12-10T17:39:14.324Z
Agent: Codex (chat: example-chat-01)
Goal: Support image imports from the clipboard.
Requested by: User
Work: Added PNG decoding and tested a clipboard paste on Space.
Outcome: The image appeared on Space. JPEG testing remains open.
`;

const documents = {
  history: ['.history/00-READ-FIRST.txt', history],
  readme: ['README.md', `# Example project

Describe the project, its audience and the problem it solves.

## Getting started

List the prerequisites, then explain how to set up and run the project.

## Verification

Describe how to run the checks and what a successful result looks like.

## Contributing

Link to the contribution guidelines and explain how to report issues.
`],
  agents: ['AGENTS.md', `# Agent instructions

## Work journal

All agents must keep a work journal in \`.history\`. Read [the journal guide](.history/00-READ-FIRST.txt) before starting work. If the guide is missing, ask the project owner to create it using **Project Setup → History example**.

Use one \`.history/YYYY-MM-DD-short-goal.md\` file per substantial goal. Reuse it across related tasks and chats. Coordinate with other agents and append complete entries without replacing earlier work.

Record the UTC timestamp, agent name and chat or run ID, goal, requester, work performed and outcome. Include verification and any remaining work. Keep secrets and private keys out of the journal.

## Principles

### 1. Structural Backbone

System must have a clear, predictable structure integrating all elements. Structure organizes work, defines relationships, enables navigation, and reduces chaos.

### 2. Trace-Reversible Workflow

All actions must be reversible and non-destructive. Preserving history allows rollback, safe experimentation, and controlled evolution.

### 3. Absolute Transparency

Actions, decisions, and changes must be visible. Logs, versioning, and comments expose system state and logic, improving trust and auditability.

### 4. Non-Monolithic Modularity

System consists of independent modules with single responsibilities. Modules must be replaceable, testable in isolation, and scalable without affecting others.

### 5. Defined Terms First

All concepts must be defined before use. Shared definitions eliminate ambiguity and ensure precise communication.

### 6. Automate Everything

Repetitive or risk-prone operations should be automated to reduce errors, stabilize workflows, and increase efficiency.

### 7. Roadmap Checkpoints

Work progresses through stages separated by validation checkpoints that fix progress and allow safe rollback.

### 8. Two-Way Verification

Every artifact requires input validation (before work) and output validation (before completion) to prevent error accumulation and ensure quality.

### 9. Intent Before Implementation

Understand the actual objective, requirements, and constraints before beginning implementation. Resolve ambiguity before committing to consequential design decisions.

### 10. Root Cause First

Investigate and identify the underlying cause of a problem before implementing a solution. Avoid treating symptoms alone.

### 11. Minimal Sufficient Complexity

Introduce only the complexity necessary to satisfy established requirements. Avoid speculative features and premature abstraction.

### 12. Single Source of Truth

Avoid unnecessary duplication of logic, configuration, and data. Maintain authoritative sources to prevent inconsistency and drift.

### 13. Independent Review

Critical decisions and implementations must undergo independent evaluation. Separate creation from review where practical.

### 14. Test Before Implementation

Define expected behavior and measurable acceptance criteria before implementation. Where practical, establish failing tests before writing functional code.

### 15. Proportional Rigor

Scale planning, documentation, testing, and review according to the complexity, uncertainty, and risk of the task. Avoid unnecessary procedural overhead.
`],
};

async function createDocument(file, text) {
  const handle = await open(file, 'wx', 0o600);
  try {
    try { await handle.writeFile(text, 'utf8'); }
    finally { await handle.close(); }
  } catch (error) {
    await unlink(file);
    throw error;
  }
}

async function secureWindowsDirectory(directory) {
  const system = path.join(process.env.SystemRoot, 'System32');
  const options = { windowsHide: true, timeout: 10000 };
  const { stdout } = await run(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const sid = stdout.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error('Missing user SID');
  const icacls = path.join(system, 'icacls.exe');
  await run(icacls, [directory, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], options);
  return async key => {
    // OpenSSH sets its own ACL, including SYSTEM and Administrators.
    await run(icacls, [key, '/inheritance:r', '/grant:r', '*' + sid + ':F'], options);
    await run(icacls, [key, '/remove:g', '*S-1-5-18', '*S-1-5-32-544'], options);
  };
}

async function createKeys(directory, name) {
  const target = path.join(directory, name);
  for (const file of [target, target + '.pub']) {
    const existing = await lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) throw Object.assign(new Error('Key already exists'), { code: 'EEXIST' });
  }
  const staging = await mkdtemp(path.join(directory, '.forge-key-'));
  const key = path.join(staging, 'key');
  try {
    const windows = process.platform === 'win32';
    const restrictKey = windows ? await secureWindowsDirectory(staging) : undefined;
    const executable = windows ? path.join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh-keygen.exe') : 'ssh-keygen';
    await run(executable, ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', key], { windowsHide: true, timeout: 15000 });
    await restrictKey?.(key);
    // Hard links publish without replacing a file created during generation.
    await link(key + '.pub', target + '.pub');
    try { await link(key, target); }
    catch (error) {
      await unlink(target + '.pub');
      throw error;
    }
  } finally {
    await unlink(key).catch(() => {});
    await unlink(key + '.pub').catch(() => {});
    await rmdir(staging).catch(() => {});
  }
}

export async function setupProject(root, action, name) {
  const ssh = action === 'ssh';
  if (ssh && (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name))) {
    return { error: 'Choose a valid key name using letters, digits, hyphens or underscores.' };
  }
  if (!ssh && !Object.hasOwn(documents, action)) return { error: 'Unknown setup action.' };
  const [relative, text] = ssh ? ['.ssh/' + name] : documents[action];
  const label = ssh ? relative + ' and ' + relative + '.pub' : relative;
  try {
    const folder = ssh ? '.ssh' : action === 'history' ? '.history' : undefined;
    const directory = folder ? await projectFolder(root, folder) : root;
    if (ssh) await createKeys(directory, name);
    else await createDocument(path.join(directory, path.basename(relative)), text);
    return { message: 'Created ' + label };
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'EISDIR') {
      return { conflict: true, error: (ssh ? 'A key already exists in this pair. ' : 'File already exists. ') + label + ' — nothing was overwritten.' };
    }
    return { error: ssh ? 'Could not create the pair. Check OpenSSH, folder access and file system support.' :
      'Could not create ' + label + '. Check project folder access.' };
  }
}

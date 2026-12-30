import { createServer } from 'node:net';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile, rename, unlink, readFile } from 'node:fs/promises';
import { writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';

const maxBytes = 1024 * 1024;
const profileTools = ['get_settings', 'set_settings', 'agent_logs', 'components', 'remove_template'];
const projectSwitches = ['restore_project', 'activate_project'];
const tools = new Set([
  ...projectSwitches, 'merge_project', 'export_node', 'directory_action', 'git', 'site_action',
  ...profileTools, 'project_history', 'check_link', 'analyze_node', 'add_reference', 'draw_arrow', 'canvas_action', 'copy_selection',
  'preview_image', 'read_text', 'edit_text', 'list_templates', 'save_template', 'archive_project', 'save_project',
  'list_projects', 'create_project', 'open_project', 'close_project', 'import_files',
  'get_project', 'describe_nodes', 'inspect_node', 'project_setup', 'configure_ai', 'open_canvas', 'fit_all', 'space_action',
  'validate_graph', 'apply_graph', 'cancel_graph', 'edit_python', 'editor_action', 'run_workflow', 'stop_terminal', 'run_pipeline_batch',
]);
const failure = message => ({ error: message });

export class AgentBridge {
  #pipe = '\\\\.\\pipe\\forge-' + randomUUID();
  #token = randomBytes(32).toString('hex');
  #requests = new Map();
  #grants = new Map();
  #approvals = new Map();
  #epoch = 0;
  #directory;
  #accessFile;
  #server = createServer(socket => this.#accept(socket));
  #file;
  #project;
  #active;
  #ask;
  #send;
  #audit;

  constructor(profile, ask, send, audit = () => {}) {
    this.#audit = audit;
    this.#directory = path.join(profile, 'MCP');
    this.#accessFile = path.join(this.#directory, 'access.json');
    this.#file = path.join(profile, 'forge-mcp.json');
    this.#ask = ask;
    this.#send = send;
  }

  async start(installClient) {
    await mkdir(this.#directory, { recursive: true });
    const launcher = path.join(this.#directory, 'forge-mcp.mjs');
    const staged = launcher + '.' + randomUUID();
    await installClient(staged);
    await rename(staged, launcher);
    const saved = await readFile(this.#accessFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    // An unreadable grant must never authorize a client.
    let grants;
    try { grants = JSON.parse(saved); } catch { grants = {}; }
    for (const client of ['Codex', 'Antigravity', 'Local']) {
      if (/^[a-f0-9]{64}$/.test(grants?.[client])) {
        this.#grants.set(client, grants[client]);
        if (grants[client + 'Workflow'] === grants[client]) this.#grants.set(client + 'Workflow', grants[client]);
      }
    }
    await new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(this.#pipe, resolve);
    });
    const temp = this.#file + '.' + randomUUID();
    await writeFile(temp, JSON.stringify({ pipe: this.#pipe, token: this.#token }), { flag: 'wx', mode: 0o600 });
    await rename(temp, this.#file);
  }

  async close() {
    this.#reset();
    this.#server.close();
    const file = await readFile(this.#file, 'utf8').catch(() => '');
    if (file.includes(this.#pipe)) await unlink(this.#file).catch(() => {});
  }

  bind(project) {
    if (this.#project !== project) this.#reset(project ? ['open_project', 'create_project', ...projectSwitches] : ['close_project']);
    this.#project = project;
  }

  #save(grants) {
    const temp = this.#accessFile + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(Object.fromEntries(grants)), { flag: 'wx', mode: 0o600 });
    renameSync(temp, this.#accessFile);
    this.#grants = grants;
    this.#send({ kind: 'permissions' });
  }

  permissions() {
    return ['Codex', 'Antigravity', 'Local'].map(client => ({
      client, access: this.#grants.has(client), workflows: this.#grants.has(client + 'Workflow'),
      running: [...this.#requests.values()].some(request => request.client === client && request.name === 'run_workflow'),
    }));
  }

  revoke(client, workflowsOnly = false) {
    if (!client) {
      const granted = this.permissions().filter(item => item.access);
      this.#save(new Map());
      this.#reset();
      for (const item of granted) this.#audit(item.client, 'Revoke', 'success');
      return;
    }
    if (!['Codex', 'Antigravity', 'Local'].includes(client)) throw new Error('Unknown agent.');
    const grants = new Map(this.#grants);
    grants.delete(client + 'Workflow');
    if (!workflowsOnly) {
      grants.delete(client);
      for (const identity of this.#approvals.keys()) {
        if (identity.startsWith(client)) this.#approvals.delete(identity);
      }
    }
    this.#save(grants);
    this.#audit(client, workflowsOnly ? 'ResetWorkflow' : 'Revoke', 'success');
    for (const [id, request] of this.#requests) {
      if (request.client === client && (!workflowsOnly || request.name === 'run_workflow')) this.#cancel(id);
    }
    if (!workflowsOnly) this.#send({ kind: 'revoke', client });
  }

  #reset(keep = []) {
    this.#epoch++;
    this.#approvals.clear();
    for (const [id, request] of this.#requests) {
      if (!keep.includes(request.name)) this.#cancel(id);
    }
    this.#send({ kind: 'revoke' });
  }

  #cancel(id) {
    const request = this.#requests.get(id);
    if (!request) return;
    request.controller?.abort();
    this.#send({ kind: 'cancel', id });
    this.reply(id, failure('Agent access ended or the operation was canceled.'));
  }

  signal(id) {
    return this.#requests.get(id)?.controller?.signal;
  }

  client(id) {
    return this.#requests.get(id)?.client;
  }

  authorized(id, name) {
    return this.#requests.get(id)?.name === name;
  }

  workflowPermission(id, remember = false) {
    const request = this.#requests.get(id);
    if (request?.name !== 'run_workflow' || this.#grants.get(request.client) !== request.fingerprint) return false;
    if (remember) this.#save(new Map(this.#grants).set(request.client + 'Workflow', request.fingerprint));
    return this.#grants.get(request.client + 'Workflow') === request.fingerprint;
  }

  reply(id, result) {
    const pending = this.#requests.get(id);
    if (!pending) return;
    this.#requests.delete(id);
    clearTimeout(pending.timer);
    if (this.#active === id) this.#active = undefined;
    if (pending.name === 'run_workflow') this.#send({ kind: 'permissions' });
    pending.finish(result);
  }

  #accept(socket) {
    let bytes = Buffer.alloc(0);
    let id;
    socket.setTimeout(15000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { if (id) this.#cancel(id); });
    socket.on('data', part => {
      if (id || bytes.length + part.length > maxBytes) return socket.destroy();
      bytes = Buffer.concat([bytes, part]);
      if (!bytes.includes(10)) return;
      socket.setTimeout(0);
      id = randomUUID();
      let input;
      try { input = JSON.parse(bytes.toString('utf8')); } catch { return socket.destroy(); }
      if (typeof input?.token !== 'string' || input.token.length !== this.#token.length ||
          !/^[0-9a-f]+$/.test(input.token) || !timingSafeEqual(Buffer.from(input.token), Buffer.from(this.#token))) {
        return socket.destroy();
      }
      void this.#dispatch(id, input, socket).then(result => socket.end(JSON.stringify(result) + '\n'))
        .catch(() => socket.end(JSON.stringify(failure('The Forge window is unavailable.')) + '\n'));
    });
  }

  async #approve(client, project, fingerprint, epoch, approval) {
    const title = await this.#ask(client, project);
    if (!title || epoch !== this.#epoch || !approval.sockets.size) return false;
    const id = randomUUID();
    approval.id = id;
    const reply = await new Promise(finish => {
      const timer = setTimeout(() => this.#cancel(id), 120000);
      this.#requests.set(id, { finish, timer, name: 'permission', client });
      if (this.#send({ kind: 'permission', id, client, title }) === false) this.#cancel(id);
    });
    if (reply?.allowed !== true || epoch !== this.#epoch || !approval.sockets.size) {
      this.#audit(client, 'Access', 'denied');
      return false;
    }
    const grants = new Map(this.#grants);
    grants.delete(client + 'Workflow');
    this.#save(grants.set(client, fingerprint));
    this.#audit(client, 'Access', 'success');
    return true;
  }

  async #dispatch(id, { client, name, args, session, key }, socket) {
    if (name === 'git' || !tools.has(name) || !/^[a-f0-9-]{36}$/.test(session) || !['Codex', 'Antigravity', 'Local'].includes(client) ||
        !args || typeof args !== 'object' || Array.isArray(args)) return failure('Invalid MCP request.');
    const project = this.#project;
    const opening = ['open_project', 'create_project'].includes(name);
    const global = ['get_project', 'list_projects', 'list_templates', ...profileTools, ...projectSwitches].includes(name);
    if (!project && !global && !opening) return failure('Open a Forge project first.');
    if (project && opening) return failure('Create projects from Home in an empty window.');
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return failure('Invalid client identity.');
    const fingerprint = createHash('sha256').update(key).digest('hex');
    const epoch = this.#epoch;
    if (this.#grants.get(client) !== fingerprint) {
      if (name !== 'get_project') return failure('Call get_project to request access.');
      const identity = client + fingerprint;
      let approval = this.#approvals.get(identity);
      if (!approval) {
        approval = { sockets: new Set() };
        approval.result = this.#approve(client, project, fingerprint, epoch, approval).finally(() => {
          if (this.#approvals.get(identity) === approval) this.#approvals.delete(identity);
        });
        this.#approvals.set(identity, approval);
      }
      approval.sockets.add(socket);
      const disconnect = () => {
        approval.sockets.delete(socket);
        if (!approval.sockets.size && approval.id) this.#cancel(approval.id);
      };
      socket.once('close', disconnect);
      const allowed = await approval.result;
      socket.off('close', disconnect);
      if (!allowed || epoch !== this.#epoch || socket.destroyed) return failure('Access declined.');
    }
    if (this.#grants.get(client) !== fingerprint) return failure('Agent access ended.');
    if (!global && !opening && args.projectId !== project) return failure('The active project changed. Read it again.');
    if (name === 'stop_terminal' && (this.#requests.get(this.#active)?.session !== session ||
        this.#requests.get(this.#active)?.name !== 'run_workflow')) return failure('No workflow from this session is active.');
    const exclusive = [...projectSwitches, 'project_setup', 'configure_ai', 'merge_project', 'export_node', 'directory_action', 'git', 'site_action', 'set_settings', 'remove_template', 'analyze_node', 'add_reference', 'draw_arrow', 'canvas_action', 'copy_selection', 'save_project', 'archive_project', 'save_template', 'edit_text', 'close_project', 'space_action', 'fit_all', 'open_project', 'edit_python', 'editor_action', 'create_project',
      'import_files', 'open_canvas', 'apply_graph', 'run_workflow', 'run_pipeline_batch'].includes(name);
    if (exclusive && this.#active) return failure('Another agent operation is running.');
    if (exclusive) this.#active = id;
    return new Promise(finish => {
      const timer = setTimeout(() => this.#cancel(id), ['run_workflow', 'import_files', 'run_pipeline_batch', 'components', 'analyze_node'].includes(name) ? 3600000 : 120000);
      this.#requests.set(id, { finish, timer, name, client, fingerprint, session, controller: new AbortController() });
      if (name === 'run_workflow') this.#send({ kind: 'permissions' });
      if (this.#send({ kind: 'request', id, name, args, client, session, projectId: project ?? '' }) === false) {
        this.reply(id, failure('Forge is starting. Retry after the window opens.'));
      }
    });
  }
}

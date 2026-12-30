import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Preview } from './agent-viewport';
import { visibleSpaceNode } from '../../apps/desktop/space-visibility.mjs';
import { buildPlan, describe, projectSetupActions, readGraph, type AgentEvent, type AgentPermission, type AgentPlan, type AgentRequest, type AgentSurface } from './agent-graph';
import type { ProjectView } from './project-api';
import { analyze, arrowChange, canvasAction, copySelection, fileOperation, inspectData, profileAction, value } from './agent-operations';
import { ProjectDialog } from './project-chrome';
import './agent-bridge.css';

type Context = {
  projectId: string; canvasId?: string; revision: number; busy: boolean;
  tabs: { id: string; title: string }[];
  openBackground: (id: string) => Promise<{ id: string; title: string }>;
  surface: (view: ProjectView) => Promise<AgentSurface>;
  sync: (view: ProjectView, selected: Set<string>) => void;
  setBusy: (busy: boolean) => void;
  open: (id: string) => void;
  adopt: (view: ProjectView) => void;
  fit: () => void;
  clear: () => void;
  action: (change: import('./project-api').ProjectChange, requestId: string) => Promise<boolean>;
  batch: (id: string, agentRequestId?: string) => Promise<boolean>;
  refreshSettings: () => Promise<void>;
  refreshTemplates: () => void;
  save: () => Promise<boolean>;
  saveTemplate: (id: string, title: string) => Promise<import('./project-api').GroupTemplate | undefined>;
  status: Map<string, import('./workflow-controls').WorkflowStatus>;
};

async function agentImage(src: string) {
  const image = new Image();
  if (!src.startsWith('data:')) image.crossOrigin = 'anonymous';
  image.src = src;
  await image.decode();
  const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot render the image preview.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, png: canvas.toDataURL().split(',')[1] };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to complete the agent request.';
}

export function AgentBridge({ context, preview, setPreview }: {
  context: Context; preview: Preview | undefined; setPreview: (preview?: Preview) => void;
}) {
  const latest = useRef(context);
  const plans = useRef(new Map<string, AgentPlan>());
  const pending = useRef<{ id: string; plan: AgentPlan; cancel: AbortController } | null>(null);
  const [client, setClient] = useState('');
  const [permissions, setPermissions] = useState<AgentPermission[]>([]);
  useLayoutEffect(() => {
    latest.current = context;
    const active = pending.current;
    if (active && (active.plan.canvasId !== context.canvasId || active.plan.envelope.projectId !== context.projectId ||
        active.plan.envelope.baseRevision !== context.revision || context.busy)) active.cancel.abort();
  }, [context]);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    const stored = plans.current;
    const cancel = () => pending.current?.cancel.abort();
    function check(plan?: AgentPlan) {
      const current = latest.current;
      if (!current.canvasId || current.busy) throw new Error('Open Space, Schematic or Pipeline and finish any pending edits.');
      if (plan && (current.projectId !== plan.envelope.projectId || current.canvasId !== plan.canvasId ||
        current.revision !== plan.envelope.baseRevision)) throw new Error('The canvas changed. Call get_project and validate again.');
    }
    async function apply(event: AgentRequest, plan: AgentPlan) {
      const controller = new AbortController();
      pending.current = { id: event.id, plan, cancel: controller };
      const total = plan.nodes.length + plan.links.length;
      const pause = (ms: number) => new Promise<void>(resolve => {
        const finish = () => {
          window.clearTimeout(timer);
          controller.signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = window.setTimeout(finish, ms);
        controller.signal.addEventListener('abort', finish, { once: true });
        if (controller.signal.aborted) finish();
      });
      const started = performance.now();
      try {
        for (let count = 1; count <= total; count++) {
          check(plan);
          if (controller.signal.aborted) throw new Error('The preview was canceled.');
          setPreview({ plan, count, client: event.client });
          await pause(Math.min(320, Math.max(45, 5000 / total)));
        }
        // Keep even a one-item preview available long enough to review and stop.
        await pause(Math.max(850, 2500 - (performance.now() - started)));
        check(plan);
        if (controller.signal.aborted) throw new Error('The preview was canceled.');
        pending.current = null;
        const reply = await api!.apply({ ...plan.envelope, agentRequestId: event.id });
        if (!reply.ok) throw new Error(reply.error.message);
        const fresh = await api!.view({ renderEditorOutputs: false });
        if (fresh.ok && latest.current.projectId === fresh.value.space.projectId &&
            latest.current.revision <= fresh.value.revision) latest.current.sync(fresh.value, new Set(plan.selected));
        return { revision: reply.value.revision, ids: plan.ids, replacedLinks: plan.displaced,
          warning: fresh.ok ? reply.warning : 'Saved. Reopen the project to refresh the view.' };
      } finally {
        pending.current = null;
        setPreview(undefined);
      }
    }
    async function handle(event: AgentRequest) {
      const { args, name, session } = event;
      if (latest.current.projectId !== event.projectId) throw new Error('The active project changed.');
      setClient(event.client);
      if (['get_settings', 'set_settings', 'agent_logs', 'components', 'remove_template'].includes(name)) {
        const result = await profileAction(api!, event);
        if (name === 'set_settings') await latest.current.refreshSettings();
        return result;
      }
      if (name === 'list_templates') {
        const result = await api!.listTemplates();
        if (!result.ok) throw new Error(result.error.message);
        return { templates: result.value.map(({ id, name, canvas, files, components, inputs }) => ({ id, name, canvas, files, components, inputs })) };
      }
      if (name === 'list_projects') {
        const result = await api!.recent(false);
        if (!result.ok) throw new Error(result.error.message);
        return { projects: result.value.map(({ id, title, openedAt }) => ({ id, title, openedAt })),
          tabs: latest.current.tabs.map(({ id, title }) => ({ id, title, active: id === event.projectId })) };
      }
      if (name === 'stop_terminal') {
        if (!args.nodeId) throw new Error('Choose a Terminal.');
        const result = await api!.stopTerminal({ projectId: event.projectId, nodeId: args.nodeId });
        if (!result.ok) throw new Error(result.error.message);
        return { stopped: result.value };
      }
      if (name === 'restore_project') {
        if (latest.current.busy || !args.archive || !args.parent) throw new Error('Provide the archive and parent folder.');
        const restored = value(await api!.agentRestore({ agentRequestId: event.id, archive: args.archive, parent: args.parent, documentation: args.documentation === true }));
        if (!restored) throw new Error('Restore canceled.');
        latest.current.adopt(restored);
        return { projectId: restored.space.projectId, title: restored.space.title, revision: restored.revision, missing: restored.missingAssets };
      }
      if (name === 'activate_project') {
        if (latest.current.busy || !args.nodeId) throw new Error('Choose a recent project.');
        const current = latest.current;
        const tab = current.tabs.find(item => item.id === args.nodeId);
        if (args.background) {
          const item = tab ?? await current.openBackground(args.nodeId);
          return { projectId: item.id, title: item.title, active: item.id === event.projectId };
        }
        const opened = value(tab ? await api!.activate(tab.id) : await api!.openRecent(args.nodeId));
        latest.current.adopt(opened);
        return { projectId: opened.space.projectId, title: opened.space.title, revision: opened.revision };
      }
      if (!event.projectId) {
        if (name === 'get_project') return { canvas: 'home', projectId: null };
        if (latest.current.busy) throw new Error('Wait for the current project operation.');
        if (name === 'open_project' && args.directory) {
          const opened = await api!.agentOpen({ id: event.id, directory: args.directory });
          if (!opened.ok) throw new Error(opened.error.message);
          latest.current.adopt(opened.value);
          return { projectId: opened.value.space.projectId, revision: opened.value.revision, title: opened.value.space.title };
        }
        if (name !== 'create_project' || latest.current.busy || !args.parent || !args.title) throw new Error('Open a project first.');
        const created = await api!.agentCreate({ id: event.id, title: args.title, parent: args.parent });
        if (!created.ok) throw new Error(created.error.message);
        latest.current.adopt(created.value);
        return { projectId: created.value.space.projectId, revision: created.value.revision, title: created.value.space.title };
      }
      if (name === 'cancel_graph') {
        const plan = stored.get(args.planId!);
        const running = pending.current?.plan;
        if (running?.session === session && running.planId === args.planId) { cancel(); return { canceled: true }; }
        if (plan?.session === session) return { canceled: stored.delete(plan.planId) };
        return { canceled: false };
      }
      check();
      if (name === 'apply_graph') {
        const plan = stored.get(args.planId!);
        if (!plan || plan.session !== session || plan.expires < Date.now()) throw new Error('Plan expired. Validate again.');
        check(plan);
        stored.delete(plan.planId);
        return apply(event, plan);
      }
      const reply = await api!.view({ renderEditorOutputs: false });
      if (!reply.ok) throw new Error(reply.error.message);
      const current = latest.current;
      if (reply.value.space.projectId !== event.projectId || current.revision !== reply.value.revision) {
        throw new Error('The project is updating. Retry get_project.');
      }
      if (name !== 'get_project' && name !== 'describe_nodes' && args.revision !== reply.value.revision) {
        throw new Error('The revision changed. Read the project again.');
      }
      const hidden = new Set(reply.value.space.nodes.filter(node => !visibleSpaceNode(node)).map(node => node.id));
      const action = args.action;
      if (args.ids?.some(id => hidden.has(id)) || hidden.has(args.nodeId ?? '') || hidden.has(args.canvasId ?? '') ||
          (action && 'id' in action && hidden.has(action.id ?? '')) ||
          (action && 'ids' in action && Array.isArray(action.ids) && action.ids.some(id => hidden.has(id)))) {
        throw new Error('Choose an available node.');
      }
      if (name === 'configure_ai' || (name === 'inspect_node' && reply.value.space.nodes.some(node =>
        node.id === args.nodeId && node.content.kind === 'portal' &&
        ['forge.development', 'forge.rag', 'forge.study', 'forge.agent', 'forge.project-settings'].includes(node.content.typeId)))) {
        const data = value(await api!.ai({ op: name === 'inspect_node' ? 'agentInspect' : 'agentConfigure',
          projectId: event.projectId, revision: args.revision, id: args.nodeId, agentRequestId: event.id,
          setting: args.setting, value: args.value }));
        return { id: args.nodeId, kind: (await current.surface(reply.value)).cards.get(args.nodeId ?? '')?.kind, data };
      }
      if (name === 'project_setup') {
        const action = projectSetupActions.find(item => item === args.operation);
        if (current.canvasId !== 'space' || !args.nodeId || !action) throw new Error('Choose a Project Setup document on Space.');
        const result = await api!.projectSetup({ projectId: event.projectId, nodeId: args.nodeId, action, agentRequestId: event.id });
        return { message: value(result), warning: result.ok ? result.warning : undefined };
      }
      if (name === 'merge_project') {
        if (!args.directory) throw new Error('Choose a project folder.');
        const merged = value(await api!.merge({ projectId: event.projectId, baseRevision: reply.value.revision, directory: args.directory, agentRequestId: event.id }));
        if (!merged) throw new Error('Merge canceled.');
        current.sync(merged, new Set());
        return { revision: merged.revision };
      }
      if (name === 'project_history') return { revisions: value(await api!.history()) };
      if (name === 'check_link') return profileAction(api!, event);
      if (name === 'draw_arrow') {
        if (current.canvasId !== 'space') throw new Error('Open Space to draw an arrow.');
        const change = arrowChange(event, reply.value);
        if (!await current.action(change, event.id)) throw new Error('Could not save the arrow.');
        return { nodeId: change.kind === 'add' ? change.node.id : args.nodeId, revision: latest.current.revision };
      }
      if (name === 'save_project') {
        if (!await current.save()) throw new Error('Could not save the project.');
        return { revision: latest.current.revision };
      }
      if (name === 'archive_project') {
        const archive = await api!.archive({ projectId: event.projectId, baseRevision: reply.value.revision, agentRequestId: event.id });
        if (!archive.ok) throw new Error(archive.error.message);
        return { archive: archive.value, warning: archive.warning };
      }
      if (name === 'save_template') {
        if (current.canvasId !== 'space' || !args.title?.trim() || !args.nodeId) throw new Error('Choose a group and a template name.');
        const saved = await current.saveTemplate(args.nodeId, args.title.trim());
        if (!saved) throw new Error('Could not save the template.');
        return { id: saved.id, name: saved.name, files: saved.files, components: saved.components };
      }
      if (name === 'close_project') {
        if (reply.value.temporary) throw new Error('Save the draft in Forge before closing it.');
        const closed = await api!.close();
        if (!closed.ok) throw new Error(closed.error.message);
        current.clear();
        return { closed: true };
      }
      if (name === 'fit_all') {
        if (current.canvasId !== 'space') throw new Error('Open Space first.');
        current.fit();
        return { canvasId: 'space' };
      }
      if (name === 'run_pipeline_batch') {
        if (!args.nodeId || !reply.value.space.nodes.some(node => node.id === args.nodeId &&
            node.content.kind === 'portal' && node.content.typeId === 'forge.pipeline')) throw new Error('Choose a Pipeline node.');
        if (!await current.batch(args.nodeId, event.id)) throw new Error('The Pipeline batch failed. Check the input and component requirements.');
        return { revision: latest.current.revision, nodeId: args.nodeId };
      }
      if (name === 'space_action') {
        const action = args.action;
        if (current.canvasId !== 'space' || !action || !['undo', 'redo', 'groupSelection', 'ungroup', 'renameGroup',
          'deleteSelection', 'disconnect', 'resizeNode', 'setSpaceColors', 'setPaletteColors', 'editChecklist', 'editCalendar', 'setMetadataData',
          'renameProject', 'setSpaceColor', 'insertTemplate', 'setDirectoryFolder', 'setDirectoryExclusion',
          'editDataset', 'editResearch', 'editGallery', 'editSources', 'editTypingTrainer',
          'editWorkflow', 'restoreRevision', 'moveSelection', 'resizeGroup'].includes(action.kind)) {
          throw new Error('Choose a supported action on Space.');
        }
        if ('ids' in action && (!Array.isArray(action.ids) || !action.ids.length || action.ids.length > 100 ||
          action.ids.some(id => !reply.value.space.nodes.some(node => node.id === id)))) throw new Error('Choose up to 100 Space nodes.');
        if (action.kind === 'editChecklist' && (!Array.isArray(action.items) || action.items.length > 100)) throw new Error('Provide up to 100 tasks.');
        if (action.kind === 'editCalendar' && (!Array.isArray(action.entries) || action.entries.length > 100)) throw new Error('Provide up to 100 calendar entries.');
        if (action.kind === 'insertTemplate' && ![action.position?.x, action.position?.y].every(Number.isFinite)) throw new Error('Choose a template position.');
        if (action.kind === 'renameProject' && !action.title?.trim()) throw new Error('Name the project.');
        if (action.kind === 'editSources') {
          for (const link of action.links) {
            const check = value(await api!.checkLink({ projectId: event.projectId, address: link.url, sourceId: action.id }));
            if (check.level !== 'green') throw new Error('Review the link in Forge before adding it.');
          }
        }
        if (action.kind === 'editWorkflow' && Object.keys(action.config).some(key => /proxy|path|secret|token|password|credential/i.test(key))) {
          throw new Error('Use Forge for private connection settings.');
        }
        if (!await current.action(action, event.id)) throw new Error('The action was not saved.');
        return { revision: latest.current.revision };
      }
      if (name === 'open_canvas') {
        if (!args.canvasId) throw new Error('Choose a canvas ID.');
        current.open(args.canvasId);
        return { canvasId: args.canvasId };
      }
      if (name === 'import_files') {
        if (current.canvasId !== 'space' || !args.paths || ![args.x ?? 0, args.y ?? 0].every(Number.isFinite)) throw new Error('Import files on Space.');
        const target = args.nodeId && (await current.surface(reply.value)).cards.get(args.nodeId)?.kind;
        if (args.nodeId && !['layout', 'gallery', 'scheme'].includes(target ?? '')) throw new Error('Choose a Framework, Gallery or Schematic.');
        current.setBusy(true);
        try {
          const result = await api!.importAssets({ projectId: event.projectId, baseRevision: reply.value.revision,
            layoutId: target === 'layout' ? args.nodeId : undefined, galleryId: target === 'gallery' ? args.nodeId : undefined,
            schemeId: target === 'scheme' ? args.nodeId : undefined,
            operationId: crypto.randomUUID(), position: { x: args.x ?? 0, y: args.y ?? 0 }, agentImport: { id: event.id, paths: args.paths } });
          if (!result.ok || !result.value) throw new Error(result.ok ? 'Import canceled.' : result.error.message);
          const fresh = await api!.view({ renderEditorOutputs: false });
          if (!fresh.ok || fresh.value.space.projectId !== event.projectId) throw new Error('Refresh Space to see imported files.');
          current.sync(fresh.value, new Set(result.value.items.flatMap(item => item.nodeId ? [item.nodeId] : [])));
          return { revision: result.value.revision, items: result.value.items.map(item => ({
            nodeId: item.nodeId, assetId: item.asset?.assetId, versionId: item.asset?.versionId, name: item.name, format: item.asset?.format, bytes: item.asset?.bytes, error: item.message,
          })) };
        } finally { current.setBusy(false); }
      }
      const surface = await current.surface(reply.value);
      if (['directory_action', 'export_node', 'git', 'site_action'].includes(name)) {
        const result = await fileOperation(api!, surface, event);
        if (name === 'site_action' && result && typeof result === 'object' && 'revision' in result) {
          const fresh = value(await api!.view({ renderEditorOutputs: false }));
          if (fresh.space.projectId === event.projectId) current.sync(fresh, new Set());
        }
        return result;
      }
      if (name === 'add_reference') {
        if (surface.kind !== 'space' || !Number.isFinite(args.x) || !Number.isFinite(args.y)) throw new Error('Choose a position on Space.');
        const node = surface.create('referenceMonitor', { x: args.x!, y: args.y! });
        if (!await current.action({ kind: 'add', node }, event.id)) throw new Error('Could not create the reference chart.');
        return { nodeId: node.id, revision: latest.current.revision };
      }
      if (name === 'copy_selection') {
        if (surface.id !== args.canvasId || !['duplicate', 'from_space', 'to_space'].includes(args.operation ?? '')) throw new Error('Check the active canvas and operation.');
        const change = copySelection(surface, event);
        if (!await current.action(change, event.id)) throw new Error('The copy was rejected.');
        return { revision: latest.current.revision, canvasId: change.kind === 'paste' ? 'space' : surface.id };
      }
      if (name === 'canvas_action') {
        if (args.canvasId !== surface.id) throw new Error('The active canvas changed.');
        const result = await canvasAction(api!, surface, event);
        if (!('kind' in result)) return result;
        if (!await current.action(result, event.id)) throw new Error('The canvas edit was rejected.');
        return { revision: latest.current.revision, canvasId: surface.id };
      }
      if (name === 'analyze_node') {
        const kind = surface.cards.get(args.nodeId!)?.kind;
        if (!kind) throw new Error('Select an existing analysis node.');
        const { audioScopeKind } = await import('./space-audio-scopes');
        if (audioScopeKind(kind)) {
          const source = surface.audioSources.get(args.nodeId!);
          if (!source) throw new Error('Connect one audio or video file to the monitor.');
          const { analyzeAudio } = await import('./agent-operations');
          return analyzeAudio(api!, source, kind, args);
        }
        const { scopeKind } = await import('./data-links');
        if (scopeKind(kind)) {
          const source = surface.scopeSources.get(args.nodeId!);
          if (!source) throw new Error('Connect one image or video to the monitor.');
          const { analyzeMonitor } = await import('./agent-operations');
          const node = reply.value.space.nodes.find(item => item.id === args.nodeId)!;
          return analyzeMonitor(api!, source, kind, node);
        }
        if (kind === 'layout' && args.operation === 'auto_mask' && args.versionId) {
          const result = value(await api!.layoutAutoMask({ projectId: event.projectId, nodeId: args.nodeId!, versionId: args.versionId, agentRequestId: event.id }));
          const asset = result.items[0]?.asset;
          if (!asset) throw new Error(result.items[0]?.message ?? 'Auto Mask failed.');
          const fresh = value(await api!.view({ renderEditorOutputs: false }));
          if (fresh.space.projectId === event.projectId) current.sync(fresh, new Set([args.nodeId!]));
          const { importedLayoutSource } = await import('./layout-import-panel');
          return { revision: fresh.revision, source: importedLayoutSource(args.nodeId!, asset).id, versionId: asset.versionId, name: asset.name };
        }
        if (kind === 'palette') {
          const { defaultPaletteColors, readPaletteColors } = await import('./palette-plain');
          const node = reply.value.space.nodes.find(item => item.id === args.nodeId);
          if (node?.content.kind !== 'portal') throw new Error('Choose a Palette node.');
          const count = readPaletteColors(node.content.payload) ?? defaultPaletteColors;
          if (args.colors !== undefined && args.colors !== count) {
            if (!await current.action({ kind: 'setPaletteColors', id: node.id, colors: args.colors }, event.id)) throw new Error('Could not change the color count.');
            args.revision = latest.current.revision;
          }
          args.colors ??= count;
        }
        current.setBusy(true);
        let result;
        try { result = await analyze(api!, event, kind); }
        finally { current.setBusy(false); }

        return result;
      }
      if (name === 'read_text' || name === 'edit_text' || name === 'preview_image') {
        const node = reply.value.space.nodes.find(item => item.id === args.nodeId);
        if (!node) throw new Error('Choose a Space node.');
        if (name === 'preview_image' && node.content.kind === 'portal' && node.content.typeId === 'forge.pipeline') {
          if (!args.viewId) throw new Error('Select a Pipeline viewer ID.');
          const image = await api!.editorOpenCanvasImage({ projectId: event.projectId, targetId: node.id, viewId: args.viewId, pixelReadable: true });
          if (!image.ok) throw new Error(image.error.message);
          try { return await agentImage(image.value.src); }
          finally { await api!.releaseImage(image.value.src); }
        }
        if (name === 'preview_image' && node.content.kind === 'portal' && node.content.typeId === 'forge.reference-monitor') {
          const asset = JSON.parse(node.content.payload);
          const image = value(await api!.editorOpenImage({ projectId: event.projectId, nodeId: node.id, versionId: asset.versionId }));
          try { return await agentImage(image.src); }
          finally { await api!.releaseImage(image.src); }
        }
        if (node.content.kind !== 'asset') throw new Error('Choose an imported file.');
        const selection = { projectId: event.projectId, nodeId: node.id, versionId: node.content.asset.versionId };
        if (name === 'preview_image') {
          const { videoFormat } = await import('./video-player');
          const image = await api!.previewAsset({ ...selection, videoFrame: videoFormat(node.content.asset.format) });
          if (!image.ok || image.value.kind !== 'image') throw new Error('The file has no image preview.');
          return agentImage(image.value.src);
        }
        if (name === 'read_text') {
          const format = node.content.asset.format;
          if (['xlsx', 'tsv', 'csv'].includes(format)) {
            const table = value(await api!.viewerTable({ ...selection, sheet: args.sheet ?? 0, row: args.row ?? 0, column: args.column ?? 0 }));
            return { ...table, versionId: selection.versionId };
          }
          if (format === 'pptx' || format === 'odt') {
            return { pages: value(await api!.officePages(selection)), versionId: selection.versionId };
          }
          if (format === 'pdf' || format === 'docx') {
            const file = value(await api!.viewerAsset(selection));
            try {
              const response = await fetch(file.src);
              if (!response.ok) throw new Error('Could not load the document.');
              const bytes = await response.arrayBuffer();
              const content = format === 'pdf' ? await (await import('./live-editor-pdf')).editPdf(bytes)
                : await (await import('./live-editor-docx')).editWord(bytes);
              return { ...content, versionId: selection.versionId };
            } finally { await (file.media ? api!.videoRelease(file.src) : api!.releaseImage(file.src)); }
          }
          const text = await api!.readAssetText(selection);
          if (!text.ok) throw new Error(text.error.message);
          return { text: text.value, versionId: selection.versionId };
        }
        if (current.canvasId !== 'space' || typeof args.text !== 'string') throw new Error('Edit text on Space.');
        const result = await api!.editTextAsset({ ...selection, baseRevision: reply.value.revision,
          operationId: crypto.randomUUID(), text: args.text });
        if (!result.ok) throw new Error(result.error.message);
        const fresh = await api!.view({ renderEditorOutputs: false });
        if (fresh.ok && fresh.value.space.projectId === event.projectId) current.sync(fresh.value, new Set([node.id]));
        return { revision: result.value.revision };
      }
      if (name === 'edit_python' || name === 'editor_action') {
        const nodeId = args.nodeId!;
        const card = surface.cards.get(nodeId);
        const link = (reply.value.resolvedLinks ?? reply.value.space.links ?? []).find(item => item.target.nodeId === nodeId && item.target.portId === 'files');
        const source = reply.value.space.nodes.find(item => item.id === link?.source.nodeId);
        if (card?.kind !== 'simpleEditor' || source?.content.kind !== 'asset') throw new Error('Choose an Editor connected to one file.');
        const input = { projectId: event.projectId, nodeId, versionId: source.content.asset.versionId };
        const opened = value(await api!.liveEditorOpen(input));
        let documentBytes: ArrayBuffer | undefined;
        if (opened.src) {
          try {
            if (['read', 'pdf', 'docx'].includes(args.operation ?? '')) {
              const response = await fetch(opened.src);
              if (!response.ok) throw new Error('Could not read the Editor document.');
              documentBytes = await response.arrayBuffer();
            }
          } finally { await api!.videoRelease(opened.src); }
        }
        if (documentBytes && (args.operation === 'read' || args.operation === opened.asset.format)) {
          const result = opened.asset.format === 'pdf' ? await (await import('./live-editor-pdf')).editPdf(documentBytes, args.operation === 'pdf' ? args.marks : undefined)
            : opened.asset.format === 'docx' ? await (await import('./live-editor-docx')).editWord(documentBytes, args.operation === 'docx' ? args.find : undefined, args.text)
            : undefined;
          if (result && 'bytes' in result && result.bytes) {
            const updated = value(await api!.liveEditorUpdate({ ...input, agentRequestId: event.id, change: { kind: 'document', bytes: result.bytes } }));
            return { name: updated.asset.name, bytes: updated.asset.bytes, versionId: updated.asset.versionId };
          }
          if (result) return result;
          if (args.operation === 'read') return { text: new TextDecoder('utf-8', { fatal: true }).decode(documentBytes) };
        }
        if (args.operation === 'read' && name === 'editor_action') {
          return { name: opened.asset.name, format: opened.asset.format, recipe: opened.recipe, text: opened.text, workbook: opened.workbook };
        }
        let change: import('./live-editor').EditorChange;
        if (name === 'edit_python' || args.operation === 'text') {
          if (name === 'edit_python' && source.content.asset.format !== 'py') throw new Error('Connect a Python file.');
          if (typeof args.text !== 'string' || args.text.length > 250000) throw new Error('Supply up to 250,000 characters.');
          change = { kind: 'text', text: args.text };
        } else if (args.operation === 'media' && args.recipe) {
          change = { kind: 'media', recipe: { ...opened.recipe, ...args.recipe } };
        } else if (args.operation === 'table' && args.edit) {
          change = { kind: 'table', edit: args.edit };
        } else if (args.operation === 'selectClip' && Number.isSafeInteger(args.index) && args.index! >= 0) {
          change = { kind: 'selectClip', index: args.index! };
        } else throw new Error('Choose a supported Editor operation.');
        const result = await api!.liveEditorUpdate({ ...input, agentRequestId: event.id, change });
        if (!result.ok) throw new Error(result.error.message);
        return { name: result.value.asset.name, bytes: result.value.asset.bytes, versionId: result.value.asset.versionId };
      }
      if (name === 'inspect_node') {
        const node = reply.value.space.nodes.find(item => item.id === args.nodeId);
        if (!node) throw new Error('Choose a Space node.');
        const kind = surface.cards.get(node.id)?.kind;
        const status = current.status.get(node.id);
        if (kind === 'projectSetup') return { id: node.id, kind, label: node.label, actions: projectSetupActions, tool: 'project_setup' };
        if (node.content.kind === 'asset') return { id: node.id, kind, label: node.label, data: node.content.asset };
        const document = surface.id === node.id ? surface.document : undefined;
        const data = await inspectData(api!, reply.value, node.id, kind ?? '', event.id);
        if (data !== undefined) return { id: node.id, kind, label: node.label, data, status };
        const inputs = [];
        if (node.content.kind === 'portal' && (kind === 'checklist' || kind === 'calendar')) {
          return { id: node.id, kind, label: node.label, data: JSON.parse(node.content.payload) };
        }
        if (kind === 'layout' || kind === 'pool' || kind === 'gallery' || kind === 'documents' || kind === 'terminal' || kind === 'simpleEditor') {
          const links = (reply.value.resolvedLinks ?? reply.value.space.links ?? []).filter(link => link.target.nodeId === node.id &&
            ['FileCollection', 'ImageCollection'].includes(link.dataType));
          for (const link of links) {
            const source = reply.value.space.nodes.find(item => item.id === link.source.nodeId);
            const page = await api!.linkedAssets({ projectId: event.projectId, targetId: node.id, linkId: link.id, offset: 0, limit: 100 });
            if (!page.ok) throw new Error(page.error.message);
            inputs.push(...page.value.items.map(file => ({
              source: source?.content.kind === 'asset' ? source.id : link.source.nodeId + ':' + file.assetId,
              nodeId: link.source.nodeId, name: file.name, format: file.format, bytes: file.bytes,
            })));
          }
        }
        if (kind === 'editor') {
          const rendered = await api!.view();
          if (!rendered.ok) throw new Error(rendered.error.message);
          if (rendered.value.revision !== args.revision) throw new Error('The project changed during rendering.');
          const output = rendered.value.editorOutputs?.[node.id];
          const batch = node.content.kind === 'portal' ? JSON.parse(node.content.payload).batch : undefined;
          return { id: node.id, kind, label: node.label, status, batch, document,
            output: output && { name: output.name, bytes: output.bytes, format: output.format, versionId: output.versionId } };
        }
        const payload = node.content.kind === 'portal' && kind === 'layout' ? JSON.parse(node.content.payload) : undefined;
        return { id: node.id, kind, label: node.label, status, inputs, document,
          frames: payload && JSON.parse(payload.config?.canvas ?? '[]'), jobs: payload && JSON.parse(payload.config?.layoutJobs ?? '[]'),
          imported: payload?.layoutImports?.map(({ assetId, versionId }: import('./project-api').GalleryItem) => ({ assetId, versionId })),
          outputs: payload?.output?.map((file: { name: string; bytes: number }) => ({ name: file.name, bytes: file.bytes })) };
      }
      if (name === 'get_project') return readGraph(surface);
      if (name === 'describe_nodes' && surface.kind === 'node') return { canvas: 'node', node: surface.cards.get(surface.id)?.kind };
      if (name === 'describe_nodes') return surface.kind === 'framework'
        ? { canvas: surface.kind, settings: ['frames', 'jobs', 'workspace'], edit: 'Use validate_graph on Space with the Framework node ID.' }
        : describe(surface);
      if (name === 'run_workflow') {
        if (surface.kind !== 'space' || args.revision !== reply.value.revision || !args.nodeId) throw new Error('Choose an existing workflow on the current Space revision.');
        current.setBusy(true);
        try {
          const result = await api!.agentRun({ id: event.id, client: event.client, projectId: event.projectId,
            baseRevision: args.revision, nodeId: args.nodeId, layoutExport: args.layoutExport });
          if (!result.ok) throw new Error(result.error.message);
          const { pulse, success, failed, steps } = result.value;
          return { pulse, success, failed, steps };
        } finally { current.setBusy(false); }
      }
      const plan = await buildPlan(surface, event);
      check(plan);
      const validated = await api!.agentValidate({ id: event.id, envelope: plan.envelope });
      if (!validated.ok) throw new Error(validated.error.message);
      check(plan);
      if (surface.kind === 'space') {
        const retained = new Set(validated.value.links.map(link => link.id));
        plan.displaced = (reply.value.space.links ?? []).filter(link => !retained.has(link.id)).map(link => link.id);
      }
      const summary = { nodes: plan.nodes, links: plan.links.map(link => ({ from: link.from.id, to: link.to.id, label: link.label })),
        replacedLinks: plan.displaced, ids: plan.ids };
      if (plan.displaced.length && args.replaceInputs !== true) return { ...summary, error: 'Existing inputs will be replaced. Confirm and validate with replaceInputs: true.' };
      for (const [id, previous] of stored) if (previous.session === session || previous.expires < Date.now()) stored.delete(id);
      stored.set(plan.planId, plan);
      return { ...summary, planId: plan.planId, expiresInSeconds: 180 };
    }
    function receive(event: AgentEvent) {
      if (event.kind === 'permissions') return;
      if (event.kind === 'revoke') {
        if (!event.client || pending.current?.plan.client === event.client) cancel();
        for (const [id, plan] of stored) if (!event.client || plan.client === event.client) stored.delete(id);
        setClient(previous => !event.client || previous === event.client ? '' : previous);
        setPermissions(queue => queue.filter(item => event.client && item.client !== event.client));
      } else if (event.kind === 'permission') {
        setPermissions(queue => [...queue, event]);
      } else if (event.kind === 'cancel') {
        setPermissions(queue => queue.filter(item => item.id !== event.id));
        if (pending.current?.id === event.id) cancel();
      } else {
        void handle(event).then(result => {
          if (event.name === 'save_template' || event.name === 'remove_template' ||
              (event.name === 'canvas_action' && event.args.operation === 'save_template')) {
            latest.current.refreshTemplates();
          }
          return api!.agentReply({ id: event.id, result });
        },
          error => api!.agentReply({ id: event.id, result: { error: message(error) } }));
      }
    }
    const unsubscribe = api.onAgent(receive);
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && pending.current && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    }
    window.addEventListener('keydown', escape, true);
    return () => { unsubscribe(); cancel(); window.removeEventListener('keydown', escape, true); };
  }, []);
  const permission = permissions[0];
  if (permission) {
    const respond = (allowed: boolean) => {
      setPermissions(queue => queue.filter(item => item.id !== permission.id));
      void window.forge?.project.agentReply({ id: permission.id, result: { allowed } });
    };
    return <ProjectDialog key={permission.id} title="Agent access" onClose={() => respond(false)}>
      <div className="agent-permission">
        <dl>
          <dt>Client</dt><dd>{permission.client}</dd>
          <dt>{permission.title === 'Home' ? 'Location' : 'Open project'}</dt><dd>{permission.title}</dd>
        </dl>
        <p>Allow {permission.client} to read project files, change settings, create Project Setup documents and edit canvases in <strong>any project you open</strong> in this Forge profile?</p>
        {permission.client === 'Local' && <p>Local is shared by Agent chats in this profile. Each chat must also enable Forge MCP.</p>}
        <p>Access survives updates and restarts. Forge asks separately about workflows that can run scripts or write outside a project. Link Inspection gives agents local checks and saved reports. Network approval stays in Forge. Revoke access in File → Agents.</p>
        <div className="dialog-actions">
          <button type="button" autoFocus onClick={() => respond(false)}>Deny</button>
          <button type="button" onClick={() => respond(true)}>Allow access</button>
        </div>
      </div>
    </ProjectDialog>;
  }
  if (!client || !context.canvasId) return null;
  return <aside className="agent-status" role="status">
      <span>{preview ? preview.client + ' · ' + preview.count + ' / ' + (preview.plan.nodes.length + preview.plan.links.length) : client + ' · Connected'}</span>
      {preview && <button type="button" onClick={() => pending.current?.cancel.abort()} data-help="Stop before saving the graph (Esc).">Stop</button>}
      <button type="button" data-help="Revoke MCP access and cancel pending requests for all three clients. Use File → Agents for one client." onClick={() => {
        pending.current?.cancel.abort();
        void window.forge?.project.agentRevoke();
      }}>Disconnect</button>
    </aside>;
}

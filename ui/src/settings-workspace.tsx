import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, FileSearch, Gauge, Grid2X2, HardDrive, Keyboard, Package, Play, RefreshCw, Rocket, Search, X } from 'lucide-react';
import { BackupSettings } from './backup-settings';
import { TerminalSettings } from './terminal';
import { terminalLogQuery, canvasLogQuery, indicatorLogQuery, cinemaLogQuery, clipboardImageLogQuery, componentsLogQuery, editorRenderLogQuery, filesLogQuery, frameworkLogQuery, imageScopesLogQuery,
  LogStorageSettings, aiLogQuery, documentationLogQuery, projectSetupLogQuery, linkInspectionLogQuery, metadataLogQuery, pipelineLogQuery, practiceLogQuery, privacyLogQuery, schematicLogQuery, templatesLogQuery, updatesLogQuery } from './diagnostics-logs';
import { HotkeySettings, type useHotkeys } from './hotkeys';
import { monitorLabels } from './monitor-labels';
import type { Notify } from './notifications';
import { PipelineComponentSettings } from './pipeline-component-settings';
import type { DesktopPreferences, MetadataRuntimeStatus, PipelineComponentId, ProjectLocation } from './project-api';
import { UninstallSettings } from './uninstall-settings';
import { UpdateSettings } from './update-settings';
import type { useHardwareAcceleration, useSettings } from './use-settings';
import './settings-workspace.css';

function BlockedHosts() {
  const api = window.forge?.project;
  const [saved, setSaved] = useState<string>();
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void api?.blockedHosts().then(reply => {
      if (current && reply.ok) { setSaved(reply.value); setText(reply.value); }
    });
    return () => { current = false; };
  }, [api]);
  async function save() {
    if (!api) return;
    setBusy(true);
    try {
      const reply = await api.saveBlockedHosts(text);
      if (!reply.ok) { setMessage(reply.error.message); return; }
      setSaved(reply.value);
      setText(reply.value);
      setMessage('Host list saved. Open links are checked again locally.');
    } finally { setBusy(false); }
  }
  return <div className="blocked-hosts">
    <label>Blocked hosts<textarea rows={3} value={text} disabled={busy || saved === undefined} maxLength={32768}
      data-help="Enter one exact domain per line. Forge blocks these hosts for all projects in this profile."
      onChange={event => { setText(event.target.value); setMessage(''); }} /></label>
    <small>One exact domain per line. List subdomains separately. Applies to all projects in this profile.</small>
    <button type="button" onClick={() => void save()} disabled={busy || saved === undefined || text === saved}>Save blocked hosts</button>
    {message && <span role="status">{message}</span>}
  </div>;
}

import { AiConnections } from './ai-workspace';

export const settingsSections = [
  { id: 'startup', title: 'Startup', icon: Rocket, description: 'Choose what Forge opens when it starts.',
    fields: ['At startup', 'Home', 'Last project', 'Windows tray', 'Open Forge', 'Quit Forge'] },
  { id: 'workspace', title: 'Workspace', icon: Grid2X2, description: 'Set up the canvases and choose when imported files update.',
    fields: ['Agents', 'Codex', 'Antigravity', 'Local', 'MCP', 'Workflow permissions', 'Revoke access', 'Snap to grid', 'Grid spacing', 'Tab menu', 'Drag and drop', 'Node preview', 'Tilt', 'Recents', 'Project Setup', 'History example', 'AGENTS.md', 'SSH key pair', 'View Project Setup logs', 'Framed groups and group membership', 'Templates', 'Save as template', 'Template libraries', 'View template logs', 'View Canvas logs', 'Indicator', 'View Indicator logs', 'Terminal', 'Python', 'View Terminal logs', 'Link Inspection', 'Link checks', 'Address color', 'Local checks', 'Network consent', 'QR', 'GitHub', 'Mozilla', 'Report', 'Save blocked hosts', 'Blocked hosts', 'View link inspection logs', 'Show minimap', 'Auto-refresh imported files', 'Source changes',
      'Framework workspace settings', 'Floating panels', 'Resize panel', 'Rulers and guides', 'Snap to objects and guides', 'Canvas, panel, accent and panel border colors', 'View import logs', 'View Framework logs', 'View Schematic logs', 'Export PDF', 'Copy image', 'Clipboard',
      'Copy and Paste between Space and Schematic', 'Typing Trainer', 'Practice settings', 'View practice logs'] },
  { id: 'ai', title: 'AI', icon: FileSearch, description: 'Choose the initial compute profile, connect models and check local tools.', fields: ['Connections', 'Codex', 'Antigravity', 'Qwen', 'Atomic Engine', 'Omni Sense', 'Mind', 'Research', 'AI Workspace', 'Development', 'RAG', 'Agent', 'Local', 'Project Settings', 'MCP', 'Offline components', 'View AI logs'] },
  { id: 'performance', title: 'Performance', icon: Gauge, description: 'Control graphics acceleration, preview quality and resource indicators.',
    fields: ['Hardware acceleration', 'Pipeline preview quality', 'Unchanged Pipeline branches', 'Show resource indicators', 'GPU', 'NVENC', 'CUDA', 'CPU', 'FPS', 'Editor render', 'Editor preview effects', 'software fallback', 'View render logs', 'RAW preview', 'View image scope logs', 'View Pipeline logs', 'WebGPU', 'CPU fallback', 'Exact wavelength analysis', 'Exposure monitor settings', 'False Color IRE zones and RED KOMODO', 'Stop Zone palette', 'Zebra channels and stripe direction', 'Analysis area and pinned pixel', monitorLabels.falseColor, monitorLabels.stopZone, monitorLabels.zebra, monitorLabels.wavelength, 'Reference Monitor'] },
  { id: 'playback', title: 'Playback', icon: Play, description: 'Choose how Forge plays audio and video files.',
    fields: ['Default volume', 'Loop audio and video', 'Cinema', 'Mute Cinema', 'Expand player', 'Full screen', 'Tab chat', 'Ctrl+Tab capture frame', 'Ctrl+Shift+J', 'View Cinema logs'] },
  { id: 'metadata', title: 'File analysis', icon: FileSearch, description: 'Check the extended local runtime for Metadata Inspection and Metadata Cleaner.',
    fields: ['Metadata runtime', 'Include private details in Data', 'Data output', 'Dataset', 'Retry installation', 'View Metadata logs', 'ExifTool', 'FFmpeg', 'FFprobe', 'PDF layers', 'Forensic', 'Privacy Risks', 'Content Redaction', 'Verified Export', 'View privacy logs', 'C2PA', 'Intelligence', 'YOLOX', 'OCR', '7-Zip'] },
  { id: 'components', title: 'Components', icon: Package, description: 'Manage downloads for image, speech and USD workflows.',
    fields: ['SAM 3', 'Select Object', 'Object masks from text and points', 'OWL-ViT', 'Find objects by description', 'Whisper', 'Local speech transcription', 'OpenUSD', 'Binary USD', 'Cancel download', 'Clear download', 'Remove component', 'RAM', 'Disk space', 'View component logs'] },
  { id: 'keyboard', title: 'Keyboard', icon: Keyboard, description: 'Customize keyboard shortcuts and restore their defaults.',
    fields: ['Keyboard shortcuts', 'Reset shortcuts', 'Left Alt', 'Scroll down', 'File navigation'] },
  { id: 'storage', title: 'Storage & backups', icon: HardDrive, description: 'Choose where projects start, manage backups, and control log storage.',
    fields: ['Default project folder', 'First save', 'Documents', 'Export project', 'Inspect archive', 'Documentation revisions', 'Restore Documentation Revision', 'Locate missing files', 'Locate missing folder', 'Include .forge', 'Batch', 'Archive', 'View Documentation logs', 'Export settings', 'Inspect settings archive', 'Log storage', 'Retention', 'Saver export path', 'Framework export folders', 'Editor draft', 'Editor adjustments', 'video timeline', 'crop settings'] },
  { id: 'updates', title: 'Updates', icon: RefreshCw, description: 'Check your installed version, manage updates and uninstall Forge.',
    fields: ['Installed version', 'Release channel', 'Check for updates', 'GitHub rate limit', 'Full Stable check', 'Open release downloads',
      'View check event', 'View update logs', 'Roll back', 'Uninstall Forge'] },
] as const;

export type SettingsSection = typeof settingsSections[number]['id'];
type Props = {
  section: SettingsSection; onSection: (section: SettingsSection) => void; query: string; onSearch: (query: string) => void;
  settings: ReturnType<typeof useSettings>; gpu: ReturnType<typeof useHardwareAcceleration>; hotkeys: ReturnType<typeof useHotkeys>;
  busy: boolean; version?: string; channel: string; selectedComponent?: PipelineComponentId; componentReturn?: { label: string; open: () => void };
  project?: { projectId: string; baseRevision: number }; onOpenLogs: (query?: string) => void; onOpenGuide: (section: SettingsSection) => void; onOpenAgents: () => void; notify: Notify;
};

function SettingRow({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <label className="settings-row">
    <span className="settings-row-text"><span>{title}</span><small>{description}</small></span>
    {children}
  </label>;
}

function Toggle({ title, description, help, checked, disabled, change }: {
  title: string; description: string; help?: string; checked: boolean; disabled?: boolean; change: (checked: boolean) => void;
}) {
  return <SettingRow title={title} description={description}>
    <input type="checkbox" role="switch" aria-label={title} data-help={help} className="settings-switch" checked={checked} disabled={disabled}
      onChange={event => change(event.currentTarget.checked)} />
  </SettingRow>;
}

const runtimeStatus: Record<MetadataRuntimeStatus['state'], string> = {
  checking: 'Checking this installation…',
  preparing: 'Downloading and verifying the signed component…',
  ready: 'Installed for this release.',
  unavailable: 'Installation failed. Check Metadata logs for the stage that failed.',
  notIncluded: 'This installation has no extended component.',
  development: 'This development build uses locally configured tools and models.',
};

function MetadataRuntimeSettings({ onOpenLogs, onOpenComponents }: { onOpenLogs: () => void; onOpenComponents: () => void }) {
  const api = window.forge?.project;
  const [status, setStatus] = useState<MetadataRuntimeStatus>();
  const [error, setError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!api) return;
    let active = true;
    let timer: number;
    async function read() {
      try {
        const reply = await api?.metadataRuntimeStatus();
        if (!reply?.ok) throw new Error('Metadata runtime status unavailable');
        if (!active) return;
        setStatus(reply.value);
        setError(false);
        if (reply.value.state === 'checking' || reply.value.state === 'preparing') {
          timer = window.setTimeout(() => void read(), 1000);
        }
      } catch {
        if (active) setError(true);
      }
    }
    void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, retrying]);

  async function retry() {
    setRetrying(true);
    setError(false);
    try {
      const reply = await api?.retryMetadataRuntime();
      if (reply?.ok) setStatus(reply.value);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setRetrying(false);
    }
  }

  return <section className="panel" aria-labelledby="settings-metadata-runtime">
    <h2 id="settings-metadata-runtime">Metadata runtime</h2>
    <p>Forge renders PDF pages for layer comparison and cleaning. The Windows package also includes ExifTool, FFmpeg and FFprobe for file tags and media streams.</p>
    <p>The extended runtime supplies standard object detection, OCR, C2PA verification and 7-Zip. Manage search by description, speech transcription and USD support under Components.</p>
    <p role="status">{error || !api ? 'Could not read the Metadata runtime status.' : status ? runtimeStatus[status.state] : 'Checking this installation…'}</p>
    {status?.state === 'notIncluded' && <p>Install the current full Windows release to use these capabilities.</p>}
    <div className="backup-actions">
      {status?.state === 'unavailable' && <button type="button" disabled={retrying}
        data-help="Download the component for this Forge version, verify it and retry the installation."
        onClick={() => void retry()}>Retry installation</button>}
      <button type="button" disabled={!api} onClick={onOpenLogs}
        data-help="Show Metadata Inspection, Cleaner and runtime events in Logs.">View Metadata logs</button>
      <button type="button" onClick={onOpenComponents}
        data-help="Manage the downloads for object search by description, local speech transcription and binary USD.">Open Components</button>
    </div>
  </section>;
}

function ProjectLocationSetting({ disabled }: { disabled: boolean }) {
  const api = window.forge?.project;
  const [location, setLocation] = useState<ProjectLocation>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.readProjectLocation().then(reply => {
      if (!current) return;
      if (reply.ok) setLocation(reply.value);
      else setError(reply.error.message);
    }).catch(() => { if (current) setError('Could not read the default project folder.'); });
    return () => { current = false; };
  }, [api]);

  async function change(reset: boolean) {
    if (!api || pending) return;
    setPending(true);
    setError('');
    try {
      const reply = await api.changeProjectLocation(reset);
      if (reply.ok && reply.value) setLocation(reply.value);
      else if (!reply.ok) setError(reply.error.message);
    } catch {
      setError('Could not change the default project folder.');
    } finally {
      setPending(false);
    }
  }

  const folder = location?.folder ?? 'Documents';
  return <section className="settings-row settings-project-location" aria-label="Default project folder">
    <div className="settings-row-text">
      <span>Default project folder</span>
      <small>Start here when saving a new project for the first time on this device. Set file export folders on each Saver card. Choose Framework destinations in Export frames or Export Manager.</small>
      {location && <output title={folder}>{folder}</output>}
      {location?.available === false && <small role="status">This folder is unavailable. The save dialog will open in Documents.</small>}
      {error && <small role="alert">{error}</small>}
    </div>
    <div className="settings-project-location-actions">
      <button type="button" disabled={disabled || pending || !api}
        data-help="Choose the folder Forge opens when saving a new project for the first time."
        onClick={() => void change(false)}>Choose…</button>
      <button type="button" disabled={disabled || pending || !location?.folder}
        data-help="Use Documents as the starting folder for the first save."
        onClick={() => void change(true)}>Reset</button>
    </div>
  </section>;
}

function Volume({ value, disabled, change }: { value: number; disabled: boolean; change: (value: number) => void }) {
  const [dragValue, setDragValue] = useState<number>();
  const preview = dragValue ?? value;
  function finish(next: number) {
    setDragValue(undefined);
    if (next !== value) change(next);
  }
  return <SettingRow title="Default volume" description="Set the volume of audio previews and the starting volume in the expanded player. Video previews on the canvas are muted.">
    <span className="settings-volume">
      <input type="range" min={0} max={100} aria-label="Default volume" aria-valuetext={preview + '%'}
        value={preview} disabled={disabled} onChange={event => {
          const next = event.currentTarget.valueAsNumber;
          if (dragValue === undefined) change(next);
          else setDragValue(next);
        }}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragValue(value);
        }}
        onPointerUp={event => finish(event.currentTarget.valueAsNumber)}
        onPointerCancel={() => setDragValue(undefined)}
        onBlur={() => { if (dragValue !== undefined) finish(dragValue); }} />
      <output aria-hidden>{preview}%</output>
    </span>
  </SettingRow>;
}

export function SettingsWorkspace({ section, onSection, query, onSearch: setQuery, settings, gpu, hotkeys, busy, version, channel, project, onOpenLogs, onOpenGuide, onOpenAgents, notify, selectedComponent, componentReturn }: Props) {
  const content = useRef<HTMLElement>(null);
  const focusBackup = useRef(false);
  const entry = settingsSections.find(item => item.id === section) ?? settingsSections[0];
  const Icon = entry.icon;
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matched = words.length && settingsSections.map(item => {
    const fields = item.id === 'keyboard' ? [...item.fields, ...hotkeys.rows.map(row => row.label)] : item.fields;
    const where = (item.title + ' ' + item.description + ' ' + fields.join(' ')).toLowerCase();
    return { item, fields: fields.filter(field => words.some(word => field.toLowerCase().includes(word))),
      match: words.every(word => where.includes(word)) };
  }).filter(result => result.match);

  useLayoutEffect(() => {
    if (!content.current) return;
    content.current.scrollTop = 0;
    if (section === 'storage' && focusBackup.current) {
      focusBackup.current = false;
      (document.getElementById('export-project-backup') ?? content.current)?.focus();
    }
  }, [section, Boolean(words.length)]);

  function select(next: SettingsSection, focus = false) {
    setQuery('');
    onSection(next);
    if (focus) content.current?.focus();
  }

  const { snapToGrid, desktop } = settings.preferences;
  const disabled = busy || !settings.canToggle;
  const change = (values: Partial<DesktopPreferences>) => { void settings.update({ desktop: values }); };

  return <main className="settings-workspace">
    <aside className="settings-sidebar">
      <h1>Settings</h1>
      <div className="settings-search">
        <Search aria-hidden size={16} />
        <input type="text" role="searchbox" aria-label="Search settings" placeholder="Search settings" value={query}
          onChange={event => setQuery(event.currentTarget.value)} onKeyDown={event => {
            if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
            if (event.key === 'Enter' && matched) {
              const exact = matched.filter(({ fields }) => fields.some(field => field.toLowerCase() === words.join(' ')));
              const results = exact.length ? exact : matched;
              if (results.length === 1) select(results[0].item.id, true);
            }
          }} />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search"><X size={14} /></button>}
      </div>
      <nav aria-label="Settings sections">
        {settingsSections.map(item => <button type="button" key={item.id} aria-current={section === item.id && !words.length ? 'page' : undefined}
          onClick={() => select(item.id)}><item.icon size={17} aria-hidden />{item.title}</button>)}
      </nav>
    </aside>
    <article className="settings-content" ref={content} tabIndex={-1}>
      {matched ? <>
        <header className="settings-header"><Search size={22} aria-hidden /><div><h2>Search results</h2></div></header>
        {matched.length ? <div className="settings-results">
          {matched.map(({ item, fields }) => <button type="button" key={item.id} onClick={() => select(item.id, true)}>
            <item.icon size={18} aria-hidden />
            <span><strong>{item.title}</strong><small>{fields.length ? fields.join(' · ') : item.description}</small></span>
            <ArrowRight size={16} aria-hidden />
          </button>)}
        </div> : <p role="status">No settings match “{query.trim()}”.</p>}
      </> : <>
        <header className="settings-header"><Icon size={22} aria-hidden /><div><h2>{entry.title}</h2><p>{entry.description}</p></div>
          <button type="button" className="settings-guide" data-help="Open the documentation for this settings section."
            onClick={() => onOpenGuide(section)}><BookOpen size={15} aria-hidden /> Section guide</button>
        </header>
        {settings.message && <div className="settings-feedback" role="alert">
          <span>{settings.message}</span><button type="button" disabled={settings.busy} onClick={() => void settings.refresh()}>Reload settings</button>
        </div>}
        {!settings.loaded && !settings.message && <p role="status">Loading preferences…</p>}
        {section === 'startup' && <div className="settings-rows">
          <SettingRow title="At startup" description="Reopen the most recent available project or start at the project picker.">
            <select aria-label="At startup" value={desktop.startup} disabled={disabled} onChange={event => change({
              startup: event.currentTarget.value === 'lastProject' ? 'lastProject' : 'home',
            })}><option value="home">Home</option><option value="lastProject">Last project</option></select>
          </SettingRow>
          <p className="settings-behavior">On Windows, either mouse button opens the Forge tray menu. Choose Open Forge to return to the window.</p>
        </div>}
        {section === 'ai' && <AiConnections onAgents={onOpenAgents} onLogs={() => onOpenLogs(aiLogQuery)} />}
        {section === 'workspace' && <div className="settings-rows">
          <Toggle title="Snap to grid" description="Align supported moves and resizes in Space and Schematic. Drag existing nodes by any point. Drops from the Tab menu use the exact pointer position."
            disabled={disabled} checked={snapToGrid} change={value => { void settings.update({ snapToGrid: value }); }} />
          <SettingRow title="Grid spacing" description="Set the distance between grid snap points in Space and Schematic.">
            <select aria-label="Grid spacing" value={desktop.gridStep} disabled={disabled} onChange={event => change({
              gridStep: Number(event.currentTarget.value),
            })}>{[8, 16, 24, 32, 48, 64].map(step => <option value={step} key={step}>{step} px</option>)}</select>
          </SettingRow>
          <Toggle title="Show minimap" description="Show the overview in Space, Schematic and Pipeline."
            disabled={disabled} checked={desktop.minimap} change={minimap => change({ minimap })} />
          <Toggle title="Auto-refresh imported files" description="Update imported files and downstream results when the source changes on disk."
            help="Update Space and Schematic file cards when the source changes, including when Saver replaces it. Directory reads its folder live."
            disabled={disabled} checked={desktop.refreshImportedFiles !== false}
            change={refreshImportedFiles => change({ refreshImportedFiles })} />
          <p className="settings-behavior">In Space, Schematic and Pipeline, a framed group includes objects whose entire bounds fit inside. Moving or resizing a card across the edge can change its membership.</p>
          <p className="settings-behavior">In Space, Schematic and Pipeline, drag from the Tab menu to preview the item at the current zoom. Small cards tilt more than large groups and level out when you stop. Forge follows the system’s reduced motion preference.</p>
          <p className="settings-behavior">Save a group from Space or Pipeline with Save as template. File → Templates manages both libraries for this profile. Press Tab or double-click empty space on the matching canvas. Drag a template from the right to preview its group and connections at the current zoom.</p>
          <p className="settings-behavior">Open Workspace settings inside a Framework node to set snapping, rulers, guides and colors. The project saves those choices along with the position and size of floating panels.</p>
          <TerminalSettings />
          <p className="settings-behavior">Manage MCP connections and workflow permissions for Codex, Antigravity and Local. On Space, Project Setup creates starter documents and SSH keys in a saved project. Agents can create the documents. Use the card to create keys.</p>
          <div className="backup-actions">
            <button type="button" onClick={onOpenAgents}
              data-help="Open File → Agents to connect a client or revoke its permissions.">Manage agents</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(projectSetupLogQuery)}
              data-help="Review creation attempts and conflicts. Match a successful action to its .history entry by reference.">View Project Setup logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(terminalLogQuery)}
              data-help="Find Python execution status and elapsed time without script contents.">View Terminal logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(canvasLogQuery)}
              data-help="Find committed moves, group membership changes and transfers between Space and Schematic.">View Canvas logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(indicatorLogQuery)}
              data-help="Trace each signal received by an Indicator.">View Indicator logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(templatesLogQuery)}
              data-help="Find template saves, insertions and deletions in both libraries.">View template logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(filesLogQuery)}>View import logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(frameworkLogQuery)}
              data-help="Filter Logs to Framework imports, Auto Mask, workspace saves and exports.">View Framework logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(schematicLogQuery)}
              data-help="Find Schematic graph changes, transfers from Space, and PDF and JSON activity.">View Schematic logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(clipboardImageLogQuery)}
              data-help="Open Copy image results, including failures writing to the system clipboard.">View Copy image logs</button>
          </div>
          <section className="panel" aria-labelledby="settings-link-inspection">
            <h2 id="settings-link-inspection">Link Inspection</h2>
            <p>Link Inspection checks inputs automatically. Green means no local warnings, yellow means review and red blocks the address. Saving the list refreshes open checks and cancels active visits.</p>
            <p>Page visits, Mozilla catalog checks and GitHub reads each ask for approval. An unverifiable required route stops the operation. QR reading stays local. Agents can check addresses and read reports.</p>
            <BlockedHosts />
            <button disabled={!window.forge?.project} onClick={() => onOpenLogs(linkInspectionLogQuery)}
              data-help="Find local checks, page visits, QR reads, catalog and repository results by node or reference. Logs omit addresses and page contents.">View link inspection logs</button>
          </section>
          <section className="panel" aria-labelledby="settings-practice">
            <h2 id="settings-practice">Practice nodes</h2>
            <p>Open Practice settings inside Typing Trainer to choose your exercise. The project stores those choices for each node.</p>
            <div className="backup-actions">
              <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(practiceLogQuery)}
                data-help="Find creation and save events for Typing Trainer.">View practice logs</button>
            </div>
          </section>
        </div>}
        {section === 'performance' && <div className="settings-rows">
          <Toggle title="Hardware acceleration" description={gpu.value?.restartRequired
            ? 'New video renders use the saved preference. Restart Forge to finish applying it to the interface and live previews.'
            : 'Use supported GPU paths for image processing, live Editor effects, image monitors and video encoding. Forge uses the CPU when a monitor cannot use the GPU.'}
            help="Image scopes use this preference immediately. Exposure measurements with high-precision input and Exact wavelength analysis use the CPU."
            disabled={busy || gpu.busy || !gpu.value} checked={gpu.enabled ?? false}
            change={enabled => { void gpu.update(enabled); }} />
          {gpu.error && <p className="settings-feedback" role="alert">{gpu.error}</p>}
          <SettingRow title="Pipeline preview quality" description="Set the detail of Pipeline Viewer previews. Pipeline can reuse previews for unchanged branches. The Export node uses the graph’s output resolution.">
            <select aria-label="Pipeline preview quality" value={desktop.previewQuality} disabled={disabled} onChange={event => change({
              previewQuality: event.currentTarget.value as DesktopPreferences['previewQuality'],
            })}><option value="fast">Fast</option><option value="balanced">Balanced</option><option value="detail">Detail</option></select>
          </SettingRow>
          <Toggle title="Show resource indicators" description="Display CPU, RAM, disk and FPS in Space and Pipeline."
            disabled={disabled} checked={desktop.resourceIndicators} change={resourceIndicators => change({ resourceIndicators })} />
          <div className="backup-actions settings-render-actions">
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(editorRenderLogQuery)}>
              View render logs
            </button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(imageScopesLogQuery)}
              data-help="Find failed sample reads, monitor backend decisions and analysis failures on Space.">View image scope logs</button>
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(pipelineLogQuery)}
              data-help="Find Pipeline batch runs, monitor decisions and failed preview or sample reads.">View Pipeline logs</button>
          </div>
          <p className="settings-behavior">Open {monitorLabels.falseColor}, {monitorLabels.stopZone} or {monitorLabels.zebra} for color space, IRE zones, stop anchors, stripe direction and analysis area. Forge saves these settings with the project.</p>
          <p className="settings-behavior">{monitorLabels.wavelength} keeps its preferences on this device. Exact uses the CPU at full resolution. The default sampled Preview can use WebGPU on large frames after checking speed and agreement with the CPU.</p>
        </div>}
        {section === 'playback' && <div className="settings-rows">
          <Volume value={desktop.playbackVolume} disabled={disabled}
            change={playbackVolume => change({ playbackVolume })} />
          <Toggle title="Loop audio and video" description="Replay files from the beginning when they finish."
            disabled={disabled} checked={desktop.loopMedia} change={loopMedia => change({ loopMedia })} />
          <p className="settings-behavior">File playback continues when you open another view in the same project. Reopen the source player to pause it.</p>
          <p className="settings-behavior">In Cinema, use the speaker button to mute the browser player. Expand player fills the display. Press Escape to return.</p>
          <p className="settings-behavior">With the player focused, Tab toggles Chat, including in full screen. Ctrl+Shift+J also focuses the message field when opening Chat. Ctrl+Tab captures a frame and shows a short confirmation.</p>
          <div className="backup-actions">
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(cinemaLogQuery)}
              data-help="Find successful captures, Cinema ZIP exports, hard reloads and playback or frame capture failures.">View Cinema logs</button>
          </div>
        </div>}
        {section === 'metadata' && <>
          <MetadataRuntimeSettings onOpenLogs={() => onOpenLogs(metadataLogQuery)} onOpenComponents={() => select('components')} />
          <section className="panel" aria-labelledby="settings-privacy-workflows">
            <h2 id="settings-privacy-workflows">Privacy workflows</h2>
            <p>In Metadata Inspection, open Data → Dataset to choose what linked sheets receive. Include private details in Data adds filenames, tags and extracted evidence to sheets and their exports. Leave it off for a public summary.</p>
            <p>Metadata Cleaner rebuilds supported formats. Content Redaction covers selected visible content. Configure each workflow in its node.</p>
            <div className="backup-actions">
              <button type="button" onClick={() => onOpenLogs(privacyLogQuery)}
                data-help="Show Content Redaction events without source text or search terms.">View privacy logs</button>
            </div>
          </section>
        </>}
        {section === 'components' && <PipelineComponentSettings selected={selectedComponent} back={componentReturn}
          onOpenLogs={reference => onOpenLogs(reference ?? componentsLogQuery)} />}
        {section === 'keyboard' && <>
          <p className="settings-behavior">From a File page, hold Left Alt and scroll down to return to the canvas or node you left. Use the title-bar path to switch sections.</p>
          <HotkeySettings hotkeys={hotkeys} />
        </>}
        {section === 'storage' && <>
          <ProjectLocationSetting disabled={busy} />
          <BackupSettings project={project} disabled={busy || settings.busy} onSettingsRestored={settings.adopt} notify={notify} />
          <h3>Documentation revisions</h3>
          <p className="settings-behavior">Connect files or Directory nodes to Assets directly or through Pool. Batch supplies individual files. Archive preserves folder paths. Select Include .forge to restore a canvas with File → Restore Documentation Revision. Forge checks the original locations and reconnects matching files. Right-click a marked node to locate missing files or a folder.</p>
          <p className="settings-behavior">Use File → Archive for a full project ZIP with assets and .ssh, including private keys. Connect a Directory for .ssh to Documentation → Assets to include it in a revision.</p>
          <div className="backup-actions">
            <button type="button" disabled={!window.forge?.project} onClick={() => onOpenLogs(documentationLogQuery)}
              data-help="Show snapshot settings, revision exports, path conflicts, restores and file recovery.">View Documentation logs</button>
          </div>
          <LogStorageSettings busy={busy} onOpenLogs={() => onOpenLogs()} />
        </>}
        {section === 'updates' && <>
          <UpdateSettings version={version} channel={channel} busy={busy} hasProject={Boolean(project)} onOpenLogs={onOpenLogs} onProjectBackup={() => {
            focusBackup.current = true;
            select('storage');
          }} />
          <div className="backup-actions">
            <button type="button" onClick={() => onOpenLogs(updatesLogQuery)}>View update logs</button>
          </div>
          <UninstallSettings busy={busy} notify={notify} />
        </>}
      </>}
    </article>
  </main>;
}

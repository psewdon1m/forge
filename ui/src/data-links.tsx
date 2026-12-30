import React, { useEffect, useState } from 'react';
import { layoutMediaFormats } from '../../apps/desktop/layout-media-source.mjs';
import { formatBytes } from './byte-size';
import type { AssetFormat, LinkedFilePage, DataLink, DataType, LinkPort, ResearchDocument } from './project-api';
import { videoFormat } from './video-player';
import { vectorFormat } from './vector-preview';
import { audioScopeFormat } from './audio-scope-media';
import { audioScopeKind } from './space-audio-scopes';
import { isSignalKind } from './signal-controls';
import { isFileFilterKind } from './file-filters';

export const analysisTypes = {
  palette: 'forge.palette',
  metadata: 'forge.metadata',
  linkInspection: 'forge.link-inspection',
  comparison: 'forge.comparison',
} as const;
export type AnalysisKind = keyof typeof analysisTypes;

const plotScopeTypes = {
  vectorscope: 'forge.vectorscope', histogram: 'forge.histogram', rgbParade: 'forge.rgb-parade', waveform: 'forge.waveform',
} as const;
export type PlotScopeKind = keyof typeof plotScopeTypes;
export const scopeTypes = { ...plotScopeTypes, falseColor: 'forge.false-color', stopZone: 'forge.stop-zone', zebra: 'forge.zebra',
  wavelength: 'forge.wavelength' } as const;
export type ScopeKind = keyof typeof scopeTypes;
export function scopeKind(kind: string): kind is ScopeKind {
  return Object.hasOwn(scopeTypes, kind);
}
export type Port = { id: string; types: DataType[]; label?: string; description?: string; occupied?: boolean; required?: boolean };
export const referenceMonitorType = 'forge.reference-monitor';
export const junctionType = 'forge.junction';
export const poolType = 'forge.pool';
const poolTypes: DataType[] = ['FileCollection', 'ImageCollection', 'TextContent', 'ColorPalette', 'MetadataCollection',
  'ChecklistCompletionRecords', 'TableSource', 'TabularData', 'GraphData', 'CalendarRecords', 'LinkCollection'];
const fileCollections: DataType[] = ['FileCollection', 'ImageCollection'];
const signalPort: Port = { id: 'signal', types: ['Signal'], label: 'Signal' };
const signalInput: Port = { ...signalPort, id: 'trigger', description: 'One incoming signal. A new connection replaces the existing input.' };
const exportPathPort: Port = { id: 'exportPath', types: ['ExportPath'], label: 'Export path', description: 'Destination folder' };

export function imageFormat(format: AssetFormat) {
  return ['png', 'jpeg', 'webp', 'gif', 'exr', 'raw', 'tiff', 'heic', 'avif', 'psd', 'psb'].includes(format);
}

export function audioScopeSource(kind: string, format: AssetFormat | undefined, port: string) {
  return kind === 'asset' && Boolean(format && audioScopeFormat(format)) && port === 'files';
}

const referenceOutput = (kind: string, port: string) => kind === 'referenceMonitor' && port === 'image';

export function scopeSource(kind: string, format: AssetFormat | undefined, port: string) {
  if (kind === 'simpleEditor') return port === 'files';
  return referenceOutput(kind, port) || kind === 'asset' && !!format && ((port === 'files' && videoFormat(format)) ||
    ((port === 'images' || port === 'files') && imageFormat(format)));
}

export function paletteSource(kind: string, format: AssetFormat | undefined, port: string) {
  return referenceOutput(kind, port) || isFileFilterKind(kind) || (kind === 'editor' && port === 'image') ||
    (port === 'images' && (kind === 'gallery' || (kind === 'asset' && !!format && imageFormat(format)))) ||
    (port === 'files' && kind === 'asset' && !!format && videoFormat(format));
}

export function gallerySource(kind: string, format: AssetFormat | undefined, port: string) {
  if (kind === 'asset' && format) {
    return (port === 'files' || port === 'images') && (imageFormat(format) || vectorFormat(format) || videoFormat(format));
  }
  return referenceOutput(kind, port) || (kind === 'directory' && port === 'files') || (kind === 'gallery' && port === 'images') || (kind === 'editor' && port === 'image');
}

export function comparisonSource(kind: string, format: AssetFormat | undefined, port: string) {
  if (referenceOutput(kind, port)) return true;
  if (isFileFilterKind(kind)) return true;
  if (kind === 'pool') return port === 'out';
  if (kind === 'gallery') return port === 'images' || port === 'files';
  if (kind === 'simpleEditor') return port === 'files';
  if (kind === 'editor') return port === 'image';
  return kind === 'asset' && !!format && ['files', 'images'].includes(port) &&
    (vectorFormat(format) || imageFormat(format) || videoFormat(format));
}

export function editorSource(kind: string, format: AssetFormat | undefined, port: string) {
  return referenceOutput(kind, port) || (kind === 'pool' && port === 'out') || (kind === 'editor' && port === 'image') || (kind === 'gallery' && port === 'images') ||
    (kind === 'asset' && (format === 'jpeg' || format === 'png' || format === 'raw' || format === 'exr') && (port === 'images' || port === 'files'));
}

export function displayInputPort(kind: string | undefined, port: string) {
  return kind === 'documents' && port === 'scheme' ? 'files' : port;
}

export function dataPorts(kind: string, format?: AssetFormat, routedType?: DataType, fileFilterOutputs?: Port[]): { inputs: Port[]; outputs: Port[] } {
  if (isFileFilterKind(kind)) return {
    inputs: [{ id: 'files', label: 'Files', types: fileCollections, required: true }], outputs: fileFilterOutputs ?? [],
  };
  if (kind === 'pool') return {
    inputs: [{ id: 'assets', label: 'Assets', types: poolTypes, required: true }],
    outputs: [
      { id: 'out', label: '', types: poolTypes, description: 'Connect a node to use the matching data in Pool' },
      { id: 'count', label: 'File count', types: ['TextContent'] },
      { id: 'totalSize', label: 'Total size', types: ['TextContent'], description: 'Combined size of the files in Pool' },
    ],
  };
  if (kind === 'junction' && routedType) return {
    inputs: [{ id: 'in', types: [routedType], label: 'Input', description: 'Routes compatible sources to connected inputs', required: true }],
    outputs: [{ id: 'out', types: [routedType], label: 'Output' }],
  };
  if (kind === 'development' || kind === 'rag') {
    const types: DataType[] = [...poolTypes, 'EvidenceData', 'ComparisonResult', 'CalendarTasks', 'CalendarSchedules', 'ResearchSources'];
    return kind === 'development'
      ? { inputs: [{ id: 'sources', label: 'Sources', types }, signalInput], outputs: [{ id: 'data', label: 'Data', types: ['EvidenceData'] }, signalPort] }
      : { inputs: [{ id: 'data', label: 'Data', types }], outputs: [{ id: 'context', label: 'Context', types: ['ResearchContext'] }] };
  }
  if (kind === 'study' || kind === 'agent') return {
    inputs: [{ id: 'context', label: 'Context', types: ['ResearchContext'], required: kind === 'study' }],
    outputs: ['Text', 'Data', 'Files', kind === 'study' ? 'Findings' : 'Report'].map(label => ({
      id: label.toLowerCase(), label, types: ['EvidenceData'] as DataType[],
    })),
  };
  if (kind === 'research') return { inputs: [{ id: 'sources', types: [...fileCollections, 'TextContent'] }], outputs: [{ id: 'sources', types: ['ResearchSources'] }] };
  if (kind === 'intelligent') return { inputs: [{ id: 'context', types: ['ColorPalette', 'ResearchSources', 'TabularData', 'GraphData', 'TextContent'] }], outputs: [
    { id: 'data', types: ['TableSource'], label: 'Data', description: 'Save a tabular result to a linked Dataset' },
  ] };
  if (kind === 'editor') return {
    inputs: [
      { id: 'images', types: fileCollections, label: 'Image', description: 'JPG, PNG, camera RAW, OpenEXR, or Gallery' },
      { id: 'mediaA', types: fileCollections, label: 'Media A', description: 'An individual image, audio or video file' },
      { id: 'mediaB', types: fileCollections, label: 'Media B', description: 'A second individual image, audio or video file' },
    ],
    outputs: [{ id: 'image', types: ['ImageCollection'], label: 'Image', description: 'Image connected to Export' },
      { id: 'batch', types: ['FileCollection'], label: 'Batch', description: 'Files produced by the last batch' }],
  };
  if (audioScopeKind(kind)) return {
    inputs: [{ id: 'audio', types: ['FileCollection'], label: 'Audio', description: 'One audio or video file', required: true }], outputs: [],
  };
  if (kind === 'referenceMonitor') return {
    inputs: [], outputs: [{ id: 'image', label: 'Image', types: ['ImageCollection'] }],
  };
  if (scopeKind(kind)) return {
    inputs: [{ id: 'media', types: fileCollections, label: 'Media', description: 'One image or video, including the result from Editor’s Files output', required: true }], outputs: [],
  };
  if (isSignalKind(kind)) return { inputs: kind === 'signalSchedule'
    ? [{ id: 'schedule', types: ['CalendarSchedules'], label: 'Schedule', description: 'Choose a dated schedule mark from a Calendar' }]
    : kind === 'signalDelay' ? [{ ...signalInput, required: true, description: 'Waits for an incoming pulse, then forwards it after the configured delay.' }]
    : [], outputs: [signalPort] };
  if (kind === 'terminal') return {
    inputs: [
      { id: 'files', label: 'File', types: ['FileCollection'], required: true, description: 'One .py file or the saved Python output of Editor.' },
      { ...signalInput, required: true, description: 'Run the saved script once per pulse.' },
    ],
    outputs: [{ ...signalPort, description: 'Send a pulse only when Python exits with code 0.' }],
  };
  if (kind === 'indicator') return {
    inputs: [{ ...signalInput, required: true, description: 'Flashes once per incoming signal. A new connection replaces the current one.' }],
    outputs: [],
  };
  if (kind === 'documents') return {
    inputs: [
      { id: 'files', types: [...fileCollections, 'GraphData', 'TextContent'], label: 'Assets', description: 'Files go at the ZIP root. Directory keeps its folder structure. Pool combines sources. Optional with Include .forge.' },
      signalInput,
    ],
    outputs: [
      { id: 'files', types: ['FileCollection'], label: 'Batch', description: 'Individual files from Assets in the latest successful revision' },
      { id: 'archive', types: ['FileCollection'], label: 'Archive', description: 'One ZIP with Assets and the optional .forge snapshot' },
      signalPort, exportPathPort,
    ],
  };
  if (kind === 'simpleEditor') {
    const renderable = format !== undefined && videoFormat(format);
    return {
      inputs: [{ id: 'files', types: ['FileCollection'], label: 'Files', description: 'One imported file in a supported format', required: true },
        ...(renderable ? [{ ...signalInput, description: 'Video only. A pulse renders the current edit. A new Signal connection replaces the previous one.' }] : [])],
      outputs: [{ id: 'files', types: ['FileCollection'], label: 'Files', description: 'Current edited file, with its original name and extension' },
        ...(renderable ? [{ ...signalPort, description: 'Video only. Sends a pulse after Render or an incoming Signal makes Files ready. A render failure stops the pulse.' }] : [])],
    };
  }
  if (kind === 'layout') return {
    inputs: [
      { id: 'files', types: fileCollections, label: 'Files', description: 'Supported raster and vector artwork, video or file collections for Import Manager.' },
      { ...signalInput, description: 'Run active export jobs. Before a job list is saved, publish the marked SVG frames.' },
    ],
    outputs: [
      { id: 'files', types: ['FileCollection'], label: 'Files', description: 'Results from Export Manager jobs or Render frames.' },
      { ...signalPort, description: 'Send a pulse after the workflow publishes its files successfully.' },
    ],
  };
  if (['converter', 'compressor', 'saver'].includes(kind)) {
    const inputs: Port[] = [
      { id: 'files', types: kind === 'compressor' ? ['FileCollection'] : fileCollections, label: 'Files', required: true },
      { ...signalInput, required: true },
    ];
    if (kind === 'saver') inputs.push(exportPathPort);
    const outputs: Port[] = kind === 'saver' ? [signalPort] : [
      { id: 'files', types: ['FileCollection'], label: 'Files' }, signalPort,
    ];
    return { inputs, outputs };
  }
  if (kind === 'calendar') return { inputs: [], outputs: [
    { id: 'data', types: ['CalendarRecords'], label: 'Data', description: 'Calendar entries and task completion' },
    { id: 'tasks', types: ['CalendarTasks'], label: 'Tasks' },
    { id: 'schedules', types: ['CalendarSchedules'], label: 'Schedules', description: 'Dated schedule marks with a local time' },
  ] };
  if (kind === 'sources') return { inputs: [{ id: 'links', types: ['TextContent', 'LinkCollection'], label: 'Links' }],
    outputs: [{ id: 'links', types: ['LinkCollection'], label: 'Links' },
      { id: 'linkCount', types: ['TextContent'], label: 'Link count', description: 'Number of unique links in Sources' }] };
  if (kind === 'site') return { inputs: [], outputs: [{ id: 'url', types: ['TextContent'], label: 'URL' }] };
  if (kind === 'cinemaViewer') return {
    inputs: [
      { id: 'url', types: ['TextContent'], label: 'URL', description: 'The HTTPS address of a video page' },
      { ...signalInput, description: 'Create a ZIP from all Cinema messages and captures.' },
    ],
    outputs: [
      { id: 'patch', types: ['FileCollection'], label: 'Archive', description: 'The last successful Cinema ZIP export across all videos' },
      signalPort,
      { id: 'batch', types: ['FileCollection'], label: 'Batch', description: 'Markdown and PNG files for the current video' },
    ],
  };
  if (kind === 'gallery') return {
    inputs: [{ id: 'files', types: fileCollections, label: 'Files', description: 'Add supported images and videos to Gallery' }],
    outputs: [
    { id: 'images', label: 'Visuals', types: ['ImageCollection'] },
    { id: 'imageCount', types: ['TextContent'], label: 'Image count', description: 'Number of still images in Gallery' },
    { id: 'totalSize', types: ['TextContent'], label: 'Total size', description: 'Total bytes of the original files in Gallery' },
  ] };
  if (kind === 'directory') return { inputs: [], outputs: [
    { id: 'fileCount', types: ['TextContent'], label: 'File count', description: 'Number of files in the selected folder and its subfolders' },
    { id: 'folderSize', types: ['TextContent'], label: 'Folder size', description: 'Total bytes of files in the selected folder and its subfolders' },
    { id: 'files', types: ['FileCollection'] },
    { id: 'path', types: ['ExportPath'], label: 'Path', description: 'Folder selected for preview and outputs' },
  ] };
  if (kind === 'dataset') return { inputs: [
    { id: 'data', types: ['TableSource', 'FileCollection', 'TabularData', 'ColorPalette', 'ChecklistCompletionRecords', 'MetadataCollection', 'CalendarRecords'], label: 'Data', description: 'Tables, file collections, and outputs from nodes such as Metadata Inspection and Metadata Cleaner' },
    { ...signalInput, description: 'Export all worksheets as CSV. A new Signal connection replaces the previous one.' },
  ], outputs: [
    { id: 'rows', types: ['TabularData'], label: 'Data', description: 'Complete workbook, including all worksheets' },
    { id: 'files', types: ['FileCollection'], label: 'Files', description: 'One CSV per worksheet from the latest signal run' },
    { ...signalPort, description: 'Sends a pulse after all CSV files are ready.' },
  ] };
  if (kind === 'scheme') return { inputs: [], outputs: [
    { id: 'graph', types: ['GraphData'], label: 'Data', description: 'Schematic objects, text, tasks, and connections' },
  ] };
  if (kind === 'asset' && format) {
    const types: DataType[] = ['FileCollection'];
    if (imageFormat(format)) types.push('ImageCollection');
    if (format === 'txt' || format === 'md') types.push('TextContent');
    if (format === 'csv' || format === 'tsv' || format === 'xlsx') types.push('TableSource');
    return { inputs: [], outputs: [{ id: 'file', label: 'File', types }] };
  }
  if (kind === 'notes') return {
    inputs: [{ id: 'text', types: ['TextContent', 'LinkCollection'], description: 'Text, numbers and links' }],
    outputs: [{ id: 'text', types: ['TextContent'] }],
  };
  if (kind === 'checklist') return { inputs: [{ id: 'tasks', types: ['CalendarTasks'], label: 'Tasks' }], outputs: [
    { id: 'text', types: ['TextContent'] }, { id: 'completions', types: ['ChecklistCompletionRecords'], label: 'Data' },
  ] };
  if (kind === 'palette') return { inputs: [{ id: 'images', types: fileCollections, label: 'Media', description: 'Image, selected video frame, or Gallery', required: true }], outputs: [{ id: 'palette', types: ['ColorPalette'] }] };
  if (kind === 'linkInspection') return {
    inputs: [{ id: 'links', types: ['TextContent', 'LinkCollection'], label: 'Links', description: 'Check a Web URL or a collection from Sources or Pool.' }],
    outputs: [{ id: 'report', types: ['MetadataCollection'], label: 'Report', description: 'Send a sanitized report to Dataset, one row per link.' }],
  };
  if (kind === 'metadata') return { inputs: [{ id: 'files', types: fileCollections, required: true,
    description: 'Read a File or a collection from Gallery, Directory, Pool or a compatible Editor output' }], outputs: [
    { id: 'metadata', types: ['MetadataCollection'], description: 'Publish selected file properties and analysis coverage to Dataset' },
  ] };
  if (kind === 'metadataCleaner') return {
    inputs: [{ id: 'files', label: 'Files', types: fileCollections, required: true }, signalInput],
    outputs: [
      { id: 'files', label: 'Files', types: ['FileCollection'], description: 'Temporary cleaned files with their original names and formats' },
      { id: 'data', label: 'Data', types: ['MetadataCollection'], description: 'Per-file results and removed metadata for a connected Dataset' },
      { ...signalPort, description: 'Emitted when every input file has been cleaned' },
    ],
  };
  if (kind === 'contentRedaction') return {
    inputs: [{ id: 'files', label: 'Files', types: fileCollections, required: true }, signalInput],
    outputs: [
      { id: 'files', label: 'Files', types: ['FileCollection'], description: 'Rebuilt and independently verified raster files' },
      { id: 'data', label: 'Data', types: ['MetadataCollection'], description: 'Coverage and verification status for Dataset' },
      { ...signalPort, description: 'Emitted after every approved file passes verification' },
    ],
  };
  if (kind === 'comparison') return {
    inputs: [{ id: 'sources', types: fileCollections, label: 'Media', required: true }],
    outputs: [],
  };
  return { inputs: [], outputs: [] };
}

export type LinkNode = { id: string; title: string; kind: string; format?: AssetFormat; routedType?: DataType; assetVersionId?: string; research?: ResearchDocument; fileFilterOutputs?: Port[] };
type LinkChoice = { key: string; endpoint: LinkPort; node: LinkNode; port: Port; label: string };

type PortObject = Pick<LinkNode, 'kind' | 'format' | 'routedType' | 'fileFilterOutputs'>;
function acceptsSource(source: PortObject, output: string, target: PortObject) {
  if (target.kind === 'documents' && source.kind === 'site' && output === 'url') return false;
  if (source.kind === 'pool' && output === 'out') return true;
  if (audioScopeKind(target.kind)) return audioScopeSource(source.kind, source.format, output);
  if (scopeKind(target.kind)) return scopeSource(source.kind, source.format, output);
  if (target.kind === 'linkInspection') return (source.kind === 'site' && output === 'url') || (source.kind === 'sources' && output === 'links');
  if (target.kind === 'sources') return output !== 'linkCount' &&
    (source.kind === 'site' || source.kind === 'sources' || source.kind === 'pool');
  if (target.kind === 'palette') return paletteSource(source.kind, source.format, output);
  if (target.kind === 'gallery') return gallerySource(source.kind, source.format, output);
  if (target.kind === 'editor') return editorSource(source.kind, source.format, output);
  if (target.kind === 'comparison') return comparisonSource(source.kind, source.format, output);
  return true;
}

export function linkCompatibility(nodes: ReadonlyMap<string, PortObject>, links: DataLink[]) {
  const inputs = new Map<string, DataLink>();
  const poolInputs = new Map<string, DataLink[]>();
  const outputs = new Map<string, LinkPort[]>();
  for (const link of links) {
    const { source, target } = link;
    if (nodes.get(target.nodeId)?.kind === 'junction') inputs.set(target.nodeId, link);
    if (nodes.get(source.nodeId)?.kind !== 'junction') continue;
    const branches = outputs.get(source.nodeId);
    if (branches) branches.push(target);
    else outputs.set(source.nodeId, [target]);
  }

  function destinationAccepts(target: PortObject, input: string, type: DataType, source: PortObject | undefined, output: string) {
    if (!dataPorts(target.kind, target.format, target.routedType).inputs.some(port => port.id === input && port.types.includes(type))) return false;
    if (!source) return true;
    if (target.kind === 'dataset' && type === 'FileCollection' && source.kind !== 'pool' && !isFileFilterKind(source.kind)) return false;
    if (target.kind === 'layout' && input === 'files' && source.kind === 'asset') {
      return !!source.format && layoutMediaFormats.includes(source.format);
    }
    if (target.kind === 'terminal' && input === 'files') return source.format === 'py' &&
      (source.kind === 'asset' || source.kind === 'simpleEditor');
    if (target.kind === 'simpleEditor' && input === 'files') return source.kind === 'asset' && Boolean(source.format &&
      ['txt', 'md', 'py', 'json', 'pdf', 'docx', 'xlsx', 'csv', 'tsv', 'jpeg', 'png', 'webp', 'tiff', 'mp4', 'mov', 'mkv', 'webm'].includes(source.format));
    const assetPort = type === 'ImageCollection' ? 'images' : type === 'TextContent' ? 'text' : type === 'TableSource' ? 'data' : 'files';
    if (target.kind === 'editor' && (input === 'mediaA' || input === 'mediaB')) {
      return source.kind === 'asset' && !!source.format &&
        (comparisonSource(source.kind, source.format, output === 'file' ? assetPort : output) ||
          audioScopeSource(source.kind, source.format, output === 'file' ? assetPort : output));
    }
    return acceptsSource(source, source.kind === 'asset' && output === 'file' ? assetPort : output, target);
  }

  return function canConnect(source: PortObject, output: string, target: PortObject, input: string, sourceId?: string, targetId?: string) {
    if (sourceId && sourceId === targetId) return false;
    const sourcePort = dataPorts(source.kind, source.format, source.routedType, source.fileFilterOutputs).outputs.find(port => port.id ===
      (source.kind === 'asset' ? 'file' : output));
    if (!sourcePort) return false;
    let origin = sourceId ? { nodeId: sourceId, portId: output } : undefined;
    let provider: PortObject | undefined = source;
    if (source.kind === 'junction') {
      const visited = new Set<string>();
      while (origin && nodes.get(origin.nodeId)?.kind === 'junction') {
        if (visited.has(origin.nodeId) || origin.nodeId === targetId) return false;
        visited.add(origin.nodeId);
        origin = inputs.get(origin.nodeId)?.source;
      }
      provider = origin ? nodes.get(origin.nodeId) : undefined;
    }
    const providerPort = origin ? origin.portId : output;
    const sourceTypes: readonly DataType[] = source.kind === 'junction' && source.routedType === 'ImageCollection' &&
      provider?.kind === 'asset' && provider.format && videoFormat(provider.format) ? ['FileCollection'] : sourcePort.types;
    if (target.kind !== 'junction' && target.kind !== 'pool') {
      return sourceTypes.some(type => destinationAccepts(target, input, type, provider, providerPort));
    }
    if (target.kind === 'pool') return input === 'assets' && sourceTypes.some(type => poolTypes.includes(type));
    if (input !== 'in') return false;
    const pending = targetId ? [targetId] : [];
    const visited = new Set<string>();
    const destinations: [PortObject, string][] = [];
    while (pending.length) {
      const id = pending.pop()!;
      if (id === sourceId) return false;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const branch of outputs.get(id) ?? []) {
        if (branch.nodeId === sourceId) return false;
        const recipient = nodes.get(branch.nodeId);
        if (!recipient) return false;
        if (recipient.kind === 'junction') pending.push(branch.nodeId);
        else destinations.push([recipient, branch.portId]);
      }
    }
    return sourceTypes.some(type => destinations.every(([recipient, input]) =>
      destinationAccepts(recipient, input, type, provider, providerPort)));
  };
}

function choices(nodes: LinkNode[], direction: 'inputs' | 'outputs'): LinkChoice[] {
  return nodes.flatMap(node => dataPorts(node.kind, node.format, node.routedType, node.fileFilterOutputs)[direction].map(port => ({
    key: node.id + ':' + port.id,
    endpoint: { nodeId: node.id, portId: port.id },
    node,
    port,
    label: node.title + ' · ' + (port.label || (node.kind === 'pool' && port.id === 'out' ? 'Output' : port.id)),
  })));
}

type LinkPanelProps = {
  nodes: LinkNode[];
  links: DataLink[];
  busy: boolean;
  onConnect: (source: LinkPort, target: LinkPort) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
};

export function LinkPanel({ nodes, links, busy, onConnect, onRemove, onClose }: LinkPanelProps) {
  const [sourceKey, setSourceKey] = useState('');
  const [targetKey, setTargetKey] = useState('');
  const outputs = choices(nodes, 'outputs');
  const inputs = choices(nodes, 'inputs');
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const source = outputs.find(item => item.key === sourceKey);
  const canConnect = linkCompatibility(nodeById, links);
  const targets = source ? inputs.filter(item => canConnect(
    source.node, source.port.id, item.node, item.port.id, source.node.id, item.node.id,
  )) : [];
  const target = targets.find(item => item.key === targetKey);
  const sourceLabels = new Map(outputs.map(item => [item.key, item.label]));
  const targetLabels = new Map(inputs.map(item => [item.key, item.label]));
  const targetKeyFor = (endpoint: LinkPort) => endpoint.nodeId + ':' + displayInputPort(
    nodeById.get(endpoint.nodeId)?.kind, endpoint.portId);
  const label = (endpoint: LinkPort, direction: 'source' | 'target') => {
    const key = direction === 'target' ? targetKeyFor(endpoint) : endpoint.nodeId + ':' + endpoint.portId;
    const labels = direction === 'source' ? sourceLabels : targetLabels;
    return labels.get(key) ?? (nodeById.get(endpoint.nodeId)?.title ?? 'Unavailable object') + ' · ' + endpoint.portId;
  };
  const available = ({ source, target }: DataLink) => inputs.some(port => port.key === targetKeyFor(target) &&
    (nodeById.get(source.nodeId)?.kind === 'junction' || (
    (port.node.kind !== 'editor' || nodes.some(node => node.id === source.nodeId &&
      editorSource(node.kind, node.format, source.portId))) &&
    (!scopeKind(port.node.kind) || nodes.some(node => node.id === source.nodeId &&
      scopeSource(node.kind, node.format, source.portId))) &&
    (port.node.kind !== 'comparison' || nodes.some(node => node.id === source.nodeId &&
      comparisonSource(node.kind, node.format, source.portId)))))) &&
    (outputs.some(port => port.key === source.nodeId + ':' + source.portId) ||
      (source.portId === 'files' && nodes.some(node => node.id === source.nodeId && node.kind === 'gallery')) ||
      (source.portId === 'text' && nodes.some(node => node.id === source.nodeId && node.kind === 'scheme')) ||
      (source.portId === 'quote' && nodes.some(node => node.id === source.nodeId && node.kind === 'site')));

  return <section className="panel link-panel" aria-label="Data Links">
    <div className="import-report-title"><h2>Data Links</h2><button onClick={onClose}>Close links</button></div>
    <form onSubmit={event => { event.preventDefault(); if (source && target && !busy) onConnect(source.endpoint, target.endpoint); }}>
      <label>Source port<select value={sourceKey} onChange={event => { setSourceKey(event.currentTarget.value); setTargetKey(''); }}>
        <option value="">Choose source</option>
        {outputs.map(item => <option key={item.key} value={item.key}>{item.label} ({item.port.types[0]})</option>)}
      </select></label>
      <label>Target port<select value={targetKey} onChange={event => setTargetKey(event.currentTarget.value)}>
        <option value="">Choose compatible target</option>
        {targets.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <button className="primary" disabled={!source || !target || busy}>Connect</button>
    </form>
    {links.length > 0 && <ul className="project-list">{links.map(link => <li key={link.id}>
      <div><strong>{label(link.source, 'source')} → {label(link.target, 'target')}</strong><br />
        <span>{link.dataType} · read-only{available(link) ? '' : ' · unavailable'}</span>
      </div>
      <button disabled={busy} onClick={() => onRemove(link.id)}>Remove link</button>
    </li>)}</ul>}
  </section>;
}

function SourceAssets({ projectId, targetId, link }: { projectId: string; targetId: string; link: DataLink }) {
  const [assetPage, setAssetPage] = useState<LinkedFilePage>();
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState({ offset: 0, sourceRevision: undefined as string | undefined });
  useEffect(() => {
    let current = true;
    setAssetPage(undefined);
    setError('');
    void window.forge?.project.linkedAssets({ projectId, targetId, linkId: link.id, ...cursor, limit: 24 }).then(reply => {
      if (!current) return;
      if (reply.ok) setAssetPage(reply.value);
      else setError(reply.error.message);
    }).catch(() => { if (current) setError('Source unavailable'); });
    return () => { current = false; };
  }, [projectId, targetId, link.id, cursor]);
  return <>
    {error && <><p role="alert">{error}</p><button onClick={() => setCursor({ offset: 0, sourceRevision: undefined })}>Refresh files</button></>}
    {assetPage && <><p>{assetPage.total} linked files</p>
      {!!assetPage.unavailableCount && <p>{assetPage.unavailableCount} entries unavailable</p>}
      <ul className="project-list">{assetPage.items.map(asset => <li key={asset.assetId}><strong>{asset.name}</strong><span>{asset.format?.toUpperCase() ?? 'Other'} · {formatBytes(asset.bytes)}</span></li>)}</ul>
      {cursor.offset > 0 && <button onClick={() => setCursor({ offset: Math.max(0, cursor.offset - 24), sourceRevision: assetPage.sourceRevision })}>Previous files</button>}
      {assetPage.nextOffset !== null && <button onClick={() => setCursor({ offset: assetPage.nextOffset!, sourceRevision: assetPage.sourceRevision })}>Next files</button>}
    </>}
  </>;
}

function SourceText({ projectId, targetId, id }: { projectId: string; targetId: string; id: string }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    void window.forge?.project.linkedText({ projectId, targetId, linkId: id }).then(reply => {
      if (!current) return;
      if (reply.ok) setText(reply.value.displayText ?? reply.value.text);
      else setError(reply.error.message);
    }).catch(() => { if (current) setError('Source unavailable'); });
    return () => { current = false; };
  }, [projectId, targetId, id]);
  return error ? <p role="alert">{error}</p> : text === undefined ? null
    : <pre className="file-text-preview" aria-label="Linked text">{text}</pre>;
}

export function AnalysisSources({ projectId, targetId, links, nodes, showStatus = true }: {
  projectId: string; targetId: string; links: DataLink[]; nodes: LinkNode[]; showStatus?: boolean;
}) {
  const inputs = links.filter(link => link.target.nodeId === targetId);
  if (!showStatus && !inputs.length) return null;
  return <section className="panel" aria-label="Analysis sources">
    {showStatus && <p>Not calculated</p>}
    {inputs.length === 0 && <p>Connect a source in Space.</p>}
    {inputs.map(link => <section key={link.id} aria-label="Linked source">
      <strong>{nodes.find(node => node.id === link.source.nodeId)?.title ?? 'Source unavailable'}</strong>
      <p>{link.dataType}</p>
      {fileCollections.includes(link.dataType) && <SourceAssets projectId={projectId} targetId={targetId} link={link} />}
      {link.dataType === 'TextContent' && <SourceText projectId={projectId} targetId={targetId} id={link.id} />}
    </section>)}
  </section>;
}

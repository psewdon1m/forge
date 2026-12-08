import { useState } from 'react';
import type { MetadataSelection, MetadataStructure, MetadataStructureStatus } from './project-api';
import { readerIssueText, useMetadataReport } from './metadata-report';
import { PrivatePathValue } from './metadata-private-value';

export type StructureView = 'Structure' | 'Embedded assets' | 'Coverage';

const statusText: Record<MetadataStructureStatus, string> = {
  complete: 'Complete',
  partial: 'Partial',
  malformed: 'Invalid or damaged',
  encrypted: 'Encrypted',
  limit: 'Limit reached',
  unavailable: 'Analyzer unavailable',
  unsupported: 'Unsupported',
};

type Artifact = MetadataStructure['artifacts'][number];
type Resource = NonNullable<MetadataStructure['resources']>[number];

function ResourceTree({ structure, selected, choose }: {
  structure: MetadataStructure;
  selected: string;
  choose: (id: string) => void;
}) {
  const byId = new Map(structure.resources?.map(resource => [resource.id, resource]));
  const children = new Map<string, Resource[]>();
  for (const relation of structure.relationships) {
    const item = byId.get(relation.to);
    if (relation.kind !== 'contains' || !item) continue;
    const siblings = children.get(relation.from) ?? [];
    siblings.push(item);
    children.set(relation.from, siblings);
  }
  function branch(parent: string, ancestors: ReadonlySet<string>) {
    const items = children.get(parent)?.filter(item => !ancestors.has(item.id));
    if (!items?.length) return null;
    return <ul>{items.map(item => <li key={item.id}>
      <button type="button" aria-pressed={item.id === selected} onClick={() => choose(item.id)}>{item.name}</button>
      {item.visible === false && ' · Hidden'}
      {branch(item.id, new Set([...ancestors, item.id]))}
    </li>)}</ul>;
  }
  return branch('root', new Set(['root']));
}

function AssetTree({ structure, selected, choose }: {
  structure: MetadataStructure;
  selected: string;
  choose: (id: string) => void;
}) {
  const byId = new Map(structure.artifacts.map(asset => [asset.id, asset]));
  const children = new Map<string, Artifact[]>();
  for (const relation of structure.relationships) {
    const item = byId.get(relation.to);
    if (relation.kind !== 'contains' || !item) continue;
    const siblings = children.get(relation.from) ?? [];
    siblings.push(item);
    children.set(relation.from, siblings);
  }
  function branch(parent: string, depth = 0) {
    const items = children.get(parent);
    if (!items?.length || depth > 4) return null;
    return <ul>{items.map(item => <li key={item.id}>
      <button type="button" aria-pressed={item.id === selected} onClick={() => choose(item.id)}>{item.name}</button>
      {' · '}{statusText[item.status]}
      {branch(item.id, depth + 1)}
    </li>)}</ul>;
  }
  return branch('root');
}

function sourceObservations(structure: MetadataStructure, selected: string) {
  return structure.observations.filter(field => field.file === selected
    && field.evidence.sourceClass !== 'host_observation' && field.evidence.analyzer !== 'Windows filesystem');
}

function Observations({ structure, selected }: { structure: MetadataStructure; selected: string }) {
  const fields = sourceObservations(structure, selected);
  if (!fields.length) return <p>No observations recorded for this item.</p>;
  return <table aria-label="Structure observations">
    <thead><tr><th scope="col">Property</th><th scope="col">Value</th><th scope="col">Evidence</th></tr></thead>
    <tbody>{fields.map((field, index) => <tr key={index}>
      <th scope="row">{field.property}</th>
      <td>{field.evidence.protection ? <PrivatePathValue value={typeof field.value === 'string' ? field.value : ''} protection={field.evidence.protection} /> :
        typeof field.value === 'string' ? <PrivatePathValue value={field.value} /> :
        typeof field.value === 'object' && field.value !== null ? <details><summary>Show {field.dataType}</summary>
          <pre>{JSON.stringify(field.value, null, 2)}</pre></details> : String(field.value)}</td>
      <td className="metadata-source"><strong>{field.evidence.analyzer}</strong><code>{field.evidence.key}</code></td>
    </tr>)}</tbody>
  </table>;
}

export function StructureEvidence({ view, ...selection }: MetadataSelection & { view: StructureView }) {
  const [deep] = useMetadataReport(selection, 'deep');
  const report = deep?.structure;
  const [selected, select] = useState('root');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const item = report?.artifacts.find(item => item.id === selected);
  const resource = report?.resources?.find(resource => resource.id === selected);
  const references = report?.relationships.filter(relation => relation.kind === 'references'
    && (relation.from === selected || Boolean(relation.role) && relation.to === selected)) ?? [];
  const blocks = report?.blocks.filter(block => block.file === selected) ?? [];

  async function exportItem(artifact: Artifact) {
    setBusy(true);
    setMessage('');
    try {
      const result = await window.forge?.project.exportMetadataArtifact({
        ...selection, artifactId: artifact.id, name: artifact.name,
      });
      if (result?.ok && result.value) setMessage('Embedded asset exported.');
      else if (result && !result.ok) setMessage(result.error.message);
    } catch {
      setMessage('Could not export the embedded asset.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="metadata-report metadata-evidence" aria-label={view} aria-busy={busy}>
    {busy && <p role="status">Working…</p>}
    {message && <p role="status">{message}</p>}
    {report && (view === 'Coverage' ? <>
      <ul>{report.coverage.map((entry, index) => <li key={index}>
        {entry.file === 'root' ? 'File' : report.artifacts.find(item => item.id === entry.file)?.name}
        {' · '}{entry.analyzer}{' · '}{entry.reason ? readerIssueText[entry.reason] : statusText[entry.status]}
      </li>)}</ul>
      {report.diagnostics.map((entry, index) => {
        const asset = report.artifacts.find(item => item.id === entry.file);
        return <p key={index}><strong>{entry.analyzer}{asset && ' · ' + asset.name}</strong> · {entry.message}</p>;
      })}
    </> : view === 'Embedded assets' ? <>
      {report.artifacts.length === 0 ? <p>No embedded assets were listed.</p>
        : <AssetTree structure={report} selected={selected} choose={select} />}
      {item && <section aria-label="Selected embedded asset">
        <h3>{item.name}</h3>
        {item.detail && <p>{item.detail}</p>}
        {item.bytes !== null && <p>{item.bytes.toLocaleString()} bytes</p>}
        {item.sha256 && <p><code>{item.sha256}</code></p>}
        {item.status === 'complete' && <button type="button" disabled={busy} onClick={() => void exportItem(item)}>Export embedded asset</button>}
        <Observations structure={report} selected={item.id} />
      </section>}
    </> : <>
      {selected !== 'root' && <button type="button" onClick={() => select('root')}>Show file structure</button>}
      {Boolean(report.resources?.length) && <section className="metadata-report-panel" aria-label="Structure resources">
        <h3>Resources</h3>
        <ResourceTree structure={report} selected={selected} choose={select} />
      </section>}
      {resource && <section className="metadata-report-panel">
        <h3>{resource.name}</h3>
        <p>Offset {resource.offset.toLocaleString()} · {resource.bytes.toLocaleString()} bytes</p>
        {references.length > 0 && <ul aria-label="Resource references">{references.map(({ from, to, role }) => {
          const id = from === selected ? to : from;
          const target = report.resources?.find(resource => resource.id === id) ?? report.artifacts.find(item => item.id === id);
          return target && <li key={`${from}:${to}:${role ?? ''}`}>
            {role && <span>{role} · </span>}<button type="button" onClick={() => select(id)}>{target.name}</button>
          </li>;
        })}</ul>}
      </section>}
      {blocks.length > 0 && <section className="metadata-report-panel"><h3>Binary blocks</h3><table aria-label="Binary blocks">
        <thead><tr><th scope="col">Block</th><th scope="col">Offset</th><th scope="col">Bytes</th></tr></thead>
        <tbody>{blocks.map((block, index) => <tr key={index}>
          <th scope="row">{block.kind}</th><td>{block.offset}</td><td>{block.bytes}</td>
        </tr>)}</tbody>
      </table></section>}
      <section className="metadata-report-panel">
        <h3>Structure observations <small>{sourceObservations(report, selected).length}</small></h3>
        <Observations structure={report} selected={selected} />
      </section>
    </>)}
  </section>;
}

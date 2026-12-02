import { useEffect, useRef, useState } from 'react';
import type { MetadataIntelligence, MetadataIntelligenceProgress, MetadataSelection } from './project-api';

type Unit = MetadataIntelligence['units'][number];
const methodLabels: Record<string, string> = {
  fileText: 'File text', docxText: 'DOCX body', svgText: 'SVG text', spreadsheetCells: 'Spreadsheet cells',
  pdfText: 'PDF text layer', windowsOcr: 'Windows OCR', portableOcr: 'Local OCR', subtitles: 'Subtitles', whisperTranscript: 'Whisper transcript',
};

function coordinate({ page, line, sheet, row, startMs, endMs, timeMs, track, box, language }: Unit['location']) {
  return [
    page && 'Page ' + page, sheet && 'Sheet ' + sheet, row && 'Row ' + row, line && 'Line ' + line,
    startMs !== undefined && ((startMs / 1000).toFixed(3) + '–' + ((endMs ?? startMs) / 1000).toFixed(3) + ' s'),
    timeMs !== undefined && 'Frame near ' + (timeMs / 1000).toFixed(3) + ' s',
    track && 'Track ' + track, box && 'Region ' + box.map(Math.round).join(', '), language,
  ].filter(Boolean).join(' · ');
}

export function IntelligenceEvidence({ video, image, ...selection }: MetadataSelection & { video: boolean; image: boolean }) {
  const [report, setReport] = useState<MetadataIntelligence>();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [language, setLanguage] = useState<'auto' | 'en' | 'ru'>('auto');
  const [visualMode, setVisualMode] = useState<'everyFrame' | 'sampled'>('everyFrame');
  const [includeSpeech, setIncludeSpeech] = useState(false);
  const [objectLabels, setObjectLabels] = useState('');
  const [progress, setProgress] = useState<MetadataIntelligenceProgress | null>(null);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState<number>();
  const [count, setCount] = useState(12);
  const extract = useRef<HTMLHeadingElement>(null);
  const byId = new Map(report?.units.map(unit => [unit.id, unit]));
  const visible = report?.units.filter(unit => focused ? unit.id === focused :
    !query || unit.text.toLowerCase().includes(query.toLowerCase())).slice(0, count) ?? [];

  const { projectId, targetId, resultId, versionId } = selection;
  useEffect(() => {
    if (!busy) return;
    let live = true;
    const update = async () => {
      const result = await window.forge?.project.metadataIntelligenceProgress({ projectId, targetId, resultId, versionId }).catch(() => undefined);
      if (live && result?.ok) setProgress(result.value);
    };
    const timer = setInterval(() => void update(), 400);
    return () => { live = false; clearInterval(timer); };
  }, [busy, projectId, targetId, resultId, versionId]);

  async function analyze(transcribe: boolean, fullVideo = false) {
    setBusy(true);
    setProgress(null);
    setMessage('');
    try {
      const objectQueries = objectLabels.split(',').map(label => label.trim()).filter(Boolean);
      const result = await window.forge?.project.metadataIntelligence({ ...selection, language, transcribe, fullVideo, visualMode, objectQueries });
      if (result?.ok) { setReport(result.value); setQuery(''); setFocused(undefined); setCount(12); }
      else setMessage(result?.error.message ?? 'Intelligence analysis is unavailable.');
    } catch { setMessage('Could not analyze this file.'); }
    finally { setBusy(false); }
  }

  async function save(timeline = false) {
    setSaving(true);
    setMessage('');
    try {
      const result = timeline ? await window.forge?.project.exportMetadataVideoTimeline(selection)
        : await window.forge?.project.exportMetadataIntelligence(selection);
      if (!result?.ok) setMessage(result?.error.message ?? 'The export is unavailable.');
      else if (result.value) setMessage(timeline ? 'Video timeline exported.' : 'Intelligence report exported.');
    } catch { setMessage('Could not export the report.'); }
    finally { setSaving(false); }
  }

  function evidence(id: number) {
    setFocused(id);
    requestAnimationFrame(() => extract.current?.focus());
  }

  return <section className="metadata-structure" aria-label="Intelligence analysis">
    {image && <label>Objects to find (optional, English, comma-separated)
      <input value={objectLabels} maxLength={640} disabled={busy || saving}
        placeholder="helmet, American flag" onChange={event => setObjectLabels(event.target.value)} />
    </label>}
    <button type="button" disabled={busy || saving} onClick={() => void analyze(false)}>
      {report ? 'Analyze again' : 'Analyze content'}
    </button>
    {busy && <button type="button" onClick={() => void window.forge?.project.cancelMetadataIntelligence(selection)}>Cancel analysis</button>}
    {report && <button type="button" disabled={busy || saving} onClick={() => void save()}>Export Intelligence report</button>}
    {(video || report?.source.kind === 'video') && <fieldset disabled={busy || saving}>
      <legend>Full video</legend>
      <label>Object detection <select value={visualMode} onChange={event => setVisualMode(event.target.value as typeof visualMode)}>
        <option value="everyFrame">Every frame</option><option value="sampled">Every two seconds</option>
      </select></label>
      <label><input type="checkbox" checked={includeSpeech} onChange={event => setIncludeSpeech(event.target.checked)} />
        Transcribe the full audio locally with Whisper</label>
      {includeSpeech && <label>Full video speech language <select value={language} onChange={event => setLanguage(event.target.value as typeof language)}>
        <option value="auto">Auto</option><option value="en">English</option><option value="ru">Russian</option>
      </select></label>}
      <button type="button" onClick={() => void analyze(includeSpeech, true)}>Analyze full video</button>
    </fieldset>}
    <p role="status">{busy ? progress?.track !== undefined
      ? 'Analyzing ' + progress.phase + ' track ' + progress.trackNumber + ' of ' + progress.tracks + ' · ' + ((progress.timeMs ?? 0) / 1000).toFixed(1) + ' s'
      : progress?.phase === 'verify' ? 'Verifying selected version…' : 'Analyzing…'
      : message}</p>
    {report && <>
      {report.source.sha256 && <p>SHA-256 <code>{report.source.sha256}</code></p>}
      {report.timeline ? <section aria-label="Full video timeline">
        <h3>Full video timeline</h3>
        <p>{report.timeline.status} · {report.timeline.visualMode === 'everyFrame' ? 'Every frame' : 'Every two seconds'}
          {report.timeline.durationMs !== null && ' · ' + (report.timeline.durationMs / 1000).toFixed(3) + ' s'}</p>
        <table><thead><tr><th scope="col">Track</th><th scope="col">Coverage</th><th scope="col">Status</th></tr></thead>
          <tbody>{report.timeline.tracks.map(track => <tr key={track.index}>
            <th scope="row">{track.kind} {track.index} · {track.codec}</th>
            <td>{track.kind === 'video' ? track.detectionFrames + '/' + track.frames + ' object frames · ' + track.ocrFrames + ' OCR samples'
              : track.kind === 'audio' ? track.audioWindows + ' audio windows · ' + track.transcriptWindows + ' transcribed'
              : track.cues + ' cues'}</td><td>{track.status}</td>
          </tr>)}</tbody></table>
        {report.timeline.exportable && <button type="button" disabled={busy || saving} onClick={() => void save(true)}>Export full video timeline</button>}
      </section> : ['audio', 'video'].includes(report.source.kind) && <>
        <label>Speech language <select value={language} disabled={busy} onChange={event => setLanguage(event.target.value as typeof language)}>
          <option value="auto">Auto</option><option value="en">English</option><option value="ru">Russian</option>
        </select></label>
        <button type="button" disabled={busy || saving} onClick={() => void analyze(true)}>Transcribe with local Whisper</button>
        <p>Sends up to 45 seconds of audio to the local whisper.cpp service at 127.0.0.1.</p>
      </>}
      {report.summary.length > 0 && <>
        <h3>Key excerpts</h3>
        <ul>{report.summary.map(id => <li key={id}>
          <button type="button" onClick={() => evidence(id)}>Show evidence {id}</button>{' '}{byId.get(id)?.text}
        </li>)}</ul>
      </>}
      {report.categories.length > 0 && <>
        <h3>Inferred topics</h3>
        <ul>{report.categories.map(item => <li key={item.label}>
          {item.label} · {item.matched.join(', ')}{' '}
          <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button>
        </li>)}</ul>
      </>}
      {report.language && <p>Inferred text language {report.language.label}</p>}
      {report.keywords.length > 0 && <details><summary>Keywords</summary>
        <ul>{report.keywords.map(item => <li key={item.term}>{item.term} · {item.count}{' '}
          <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button>
        </li>)}</ul>
      </details>}
      {report.entities.length > 0 && <details><summary>Extracted entities</summary>
        <ul>{report.entities.map(item => <li key={item.type + item.value}>{item.type} · {item.value}{' '}
          <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button>
        </li>)}</ul>
      </details>}
      <h3 ref={extract} tabIndex={-1}>Text evidence</h3>
      {report.units.length === 0 ? <p>No text found in the completed checks.</p> : <>
        <label>Find in text <input value={query} onChange={event => { setQuery(event.target.value); setFocused(undefined); setCount(12); }} /></label>
        {focused && <button type="button" onClick={() => setFocused(undefined)}>Show all text</button>}
        <ol>{visible.map(unit => <li key={unit.id} value={unit.id}><strong>{methodLabels[unit.method] ?? unit.method}
          {coordinate(unit.location) && ' · ' + coordinate(unit.location)}</strong><p>{unit.text}</p></li>)}</ol>
        {!focused && visible.length === count && report.units.length > count &&
          <button type="button" onClick={() => setCount(value => value + 12)}>Show more text</button>}
      </>}
      {report.signals.some(item => ['objectRegions', 'openObjectRegions'].includes(item.kind)) && <>
        <h3>Detected objects</h3>
        <ul>{report.signals.filter(item => ['objectRegions', 'openObjectRegions'].includes(item.kind)).map((item, index) => {
          const detections = item.detections as { label: string; score: number; box: number[] }[];
          const time = (item.location as { timeMs?: number } | undefined)?.timeMs;
          return <li key={item.kind + index}><details open={time === undefined}>
            <summary>{item.method}{time !== undefined && ' · ' + (time / 1000).toFixed(3) + ' s'}</summary>
            {detections.length ? <ul>{detections.map((detection, id) => <li key={id}>
              {detection.label} · {(detection.score * 100).toFixed(1)}% · Region {detection.box.join(', ')}
            </li>)}</ul> : <p>No matches above the detector threshold.</p>}
          </details></li>;
        })}</ul>
      </>}
      {report.signals.some(item => !['objectRegions', 'openObjectRegions'].includes(item.kind)) && <details><summary>Other evidence</summary>
        <ul>{report.signals.filter(item => !['objectRegions', 'openObjectRegions'].includes(item.kind)).map((item, index) => <li key={item.kind + index}>
          <details><summary>{item.kind} · {item.method}</summary><pre>{JSON.stringify(item, null, 2)}</pre></details>
        </li>)}</ul>
      </details>}
      <h3>Check coverage</h3>
      <ul>{report.checks.map(check => <li key={check.name}>
        <details><summary>{check.name} · {check.status}</summary><p>{check.detail}</p></details>
      </li>)}</ul>
    </>}
  </section>;
}

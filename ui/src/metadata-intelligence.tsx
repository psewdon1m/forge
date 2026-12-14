import { useEffect, useRef, useState } from 'react';
import { openComponent } from './component-navigation';
import type { MetadataIntelligence, MetadataIntelligenceProgress, MetadataSelection, PipelineComponentId } from './project-api';
import { useMetadataReport } from './metadata-report';

type Unit = MetadataIntelligence['units'][number];
type Track = NonNullable<MetadataIntelligence['timeline']>['tracks'][number];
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

function trackCoverage(track: Track) {
  if (track.kind === 'video') return track.detectionFrames + '/' + track.frames + ' object frames · ' + track.ocrFrames + ' OCR samples';
  if (track.kind !== 'audio') return track.cues + ' cues';
  const coverage = track.speech;
  if (!coverage) return track.audioWindows + ' audio windows · ' + track.transcriptWindows + ' transcribed';
  const seconds = (milliseconds: number) => (milliseconds / 1000).toFixed(3) + ' s';
  const decoded = seconds(coverage.decodedMs) + ' decoded';
  if (coverage.status === 'notRequested') return decoded + ' · Speech analysis not requested';
  return [decoded, seconds(coverage.asrMs) + ' analyzed by Whisper',
    coverage.silenceMs > 0 && seconds(coverage.silenceMs) + ' examined silence',
    coverage.unavailableMs > 0 && seconds(coverage.unavailableMs) + ' without a result',
    coverage.skippedLimitMs > 0 && seconds(coverage.skippedLimitMs) + ' beyond the speech limit',
  ].filter(Boolean).join(' · ');
}

export function IntelligenceEvidence({ video, image, canRerun, automaticRunning, ...selection }: MetadataSelection & {
  video: boolean; image: boolean; canRerun: boolean; automaticRunning: boolean;
}) {
  const [report, setReport] = useMetadataReport(selection, 'intelligence');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [language, setLanguage] = useState<'auto' | 'en' | 'ru'>('auto');
  const [visualMode, setVisualMode] = useState<'everyFrame' | 'sampled'>('everyFrame');
  const [includeSpeech, setIncludeSpeech] = useState(false);
  const [speechScope, setSpeechScope] = useState('full');
  const [objectLabels, setObjectLabels] = useState('');
  const [progress, setProgress] = useState<MetadataIntelligenceProgress | null>(null);
  const [message, setMessage] = useState('');
  const [requiredComponent, setRequiredComponent] = useState<PipelineComponentId>();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState<number>();
  const [count, setCount] = useState(12);
  const extract = useRef<HTMLHeadingElement>(null);
  const byId = new Map(report?.units.map(unit => [unit.id, unit]));
  const visible = report?.units.filter(unit => focused ? unit.id === focused :
    !query || unit.text.toLowerCase().includes(query.toLowerCase())).slice(0, count) ?? [];

  const { projectId, targetId, resultId, versionId } = selection;
  const analyzing = busy || automaticRunning || progress !== null;
  useEffect(() => {
    let live = true;
    const update = async () => {
      const result = await window.forge?.project.metadataIntelligenceProgress({ projectId, targetId, resultId, versionId }).catch(() => undefined);
      if (live && result?.ok) setProgress(result.value);
    };
    void update();
    const timer = analyzing ? setInterval(() => void update(), 400) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [analyzing, projectId, targetId, resultId, versionId]);

  async function analyze(transcribe: boolean, fullVideo = false) {
    setBusy(true);
    setProgress(null);
    setMessage('');
    setRequiredComponent(undefined);
    try {
      const objectQueries = objectLabels.split(',').map(label => label.trim()).filter(Boolean);
      const speechLimitMs = fullVideo && transcribe && speechScope === 'sample' ? 30_000 : undefined;
      const result = await window.forge?.project.metadataIntelligence({
        ...selection, language, transcribe, fullVideo, visualMode, objectQueries, speechLimitMs,
        defaultProfile: !transcribe && !fullVideo && objectQueries.length === 0,
      });
      if (result?.ok) { setReport(result.value); setQuery(''); setFocused(undefined); setCount(12); }
      else {
        setMessage(result?.error.message ?? 'Intelligence analysis is unavailable.');
        if (result?.error.code === 'COMPONENT_OWL_VIT_REQUIRED') setRequiredComponent('owlVit');
        if (result?.error.code === 'COMPONENT_WHISPER_REQUIRED') setRequiredComponent('whisper');
      }
    } catch { setMessage('Could not analyze this file.'); }
    finally { setProgress(null); setBusy(false); }
  }

  async function save(timeline = false) {
    setSaving(true);
    setMessage('');
    try {
      const result = timeline ? await window.forge?.project.exportMetadataVideoTimeline(selection)
        : await window.forge?.project.exportMetadataIntelligence(selection);
      if (!result?.ok) setMessage(result?.error.message ?? 'The export is unavailable.');
      else if (result.value) setMessage(timeline ? 'Video coverage exported.' : 'Content analysis summary exported.');
    } catch { setMessage('Could not export the report.'); }
    finally { setSaving(false); }
  }

  function evidence(id: number) {
    setFocused(id);
    requestAnimationFrame(() => extract.current?.focus());
  }

  return <section className="metadata-report" aria-label="Intelligence analysis" aria-busy={analyzing}>
    <div className="metadata-report-grid metadata-analysis-controls">
      <section className="metadata-report-panel">
        <h3>Content analysis</h3>
        {image && <label className="metadata-report-field">Objects to find (optional, English, comma-separated)
          <input value={objectLabels} maxLength={640} disabled={analyzing || saving}
            data-help="Enter up to eight English descriptions to search with the OWL-ViT download. Leave blank to use the default YOLOX detector."
            placeholder="helmet, American flag" onChange={event => setObjectLabels(event.target.value)} />
        </label>}
        <div className="metadata-report-actions">
          {(canRerun || image && !!objectLabels.trim()) && <button type="button" disabled={analyzing || saving} onClick={() => void analyze(false)}>
            {image && objectLabels.trim() ? 'Find specified objects' : 'Analyze again'}
          </button>}
          {analyzing && <button type="button" onClick={() => void window.forge?.project.cancelMetadataIntelligence(selection)}>Cancel analysis</button>}
          {report && <button type="button" disabled={analyzing || saving} onClick={() => void save()}>Export content analysis summary</button>}
        </div>
      </section>
      {(video || report?.source.kind === 'video') && <fieldset className="metadata-video-controls metadata-report-panel" disabled={analyzing || saving}>
        <legend>Full video</legend>
        <label className="metadata-report-field">Object detection <select value={visualMode}
          data-help="Check every frame for short events, or sample one frame every two seconds for a faster overview."
          onChange={event => setVisualMode(event.target.value as typeof visualMode)}>
          <option value="everyFrame">Every frame</option><option value="sampled">Every two seconds</option>
        </select></label>
        <label className="metadata-report-check"><input type="checkbox" checked={includeSpeech}
          data-help="Use the Local speech transcription download to run Whisper on the selected portion of the audio tracks."
          onChange={event => setIncludeSpeech(event.target.checked)} />
          Transcribe audio locally with Whisper</label>
        {includeSpeech && <>
          <label className="metadata-report-field">Speech coverage <select value={speechScope}
            data-help="Use the full audio or a single 30-second budget across audio tracks in stream order."
            onChange={event => setSpeechScope(event.target.value)}>
            <option value="full">Full audio</option><option value="sample">30 seconds total</option>
          </select></label>
          <label className="metadata-report-field">Full video speech language <select value={language}
            data-help="Choose the spoken language or let Whisper detect it."
            onChange={event => setLanguage(event.target.value as typeof language)}>
            <option value="auto">Auto</option><option value="en">English</option><option value="ru">Russian</option>
          </select></label>
        </>}
        <button type="button" onClick={() => void analyze(includeSpeech, true)}>Analyze full video</button>
      </fieldset>}
    </div>
    <p role="status" className="metadata-report-message">{analyzing ? progress?.track !== undefined
      ? 'Analyzing ' + progress.phase + ' track ' + progress.trackNumber + ' of ' + progress.tracks + ' · ' + ((progress.timeMs ?? 0) / 1000).toFixed(1) + ' s'
      : progress?.phase === 'queued' ? 'Waiting for the privacy analysis queue…'
      : progress?.phase === 'verify' ? 'Verifying selected version…' : 'Analyzing…'
      : message}</p>
    {requiredComponent && <button type="button" onClick={() => openComponent(requiredComponent)}
      data-help="Open the required download’s card in Settings → Components.">Open component settings</button>}
    {report && <>
      {report.source.sha256 && <p className="metadata-report-hash"><span>SHA-256</span><code>{report.source.sha256}</code></p>}
      {report.timeline ? <section className="metadata-report-panel" aria-label="Full video timeline">
        <h3>Full video timeline</h3>
        <p>{report.timeline.status} · {report.timeline.visualMode === 'everyFrame' ? 'Every frame' : 'Every two seconds'}
          {report.timeline.durationMs !== null && ' · ' + (report.timeline.durationMs / 1000).toFixed(3) + ' s'}</p>
        {report.timeline.speechLimitMs != null && <p>Speech analysis limit {(report.timeline.speechLimitMs / 1000).toFixed(3)} s across all audio tracks</p>}
        <table><thead><tr><th scope="col">Track</th><th scope="col">Coverage</th><th scope="col">Status</th></tr></thead>
          <tbody>{report.timeline.tracks.map(track => <tr key={track.index}>
            <th scope="row">{track.kind} {track.index} · {track.codec}</th>
            <td>{trackCoverage(track)}</td><td>{track.status}</td>
          </tr>)}</tbody></table>
        {report.timeline.exportable && <button type="button" disabled={analyzing || saving} onClick={() => void save(true)}>Export video coverage timeline</button>}
      </section> : ['audio', 'video'].includes(report.source.kind) && <section className="metadata-report-panel">
        <h3>Speech sample</h3>
        <label className="metadata-report-field">Speech language <select value={language} disabled={analyzing}
          data-help="Choose the language for the audio sample or let Whisper detect it."
          onChange={event => setLanguage(event.target.value as typeof language)}>
          <option value="auto">Auto</option><option value="en">English</option><option value="ru">Russian</option>
        </select></label>
        <button type="button" disabled={analyzing || saving} onClick={() => void analyze(true)}>Transcribe with local Whisper</button>
      </section>}
      <div className="metadata-report-grid">
      <section className="metadata-report-panel">
      {report.summary.length > 0 && <>
        <h3>Key excerpts</h3>
        <ul className="metadata-evidence-rows">{report.summary.map(id => <li key={id}>
          <div className="metadata-evidence-row"><span>{byId.get(id)?.text}</span>
            <button type="button" onClick={() => evidence(id)}>Show evidence {id}</button></div>
        </li>)}</ul>
      </>}
      {report.categories.length > 0 && <>
        <h3>Inferred topics</h3>
        <ul className="metadata-evidence-rows">{report.categories.map(item => <li key={item.label}>
          <div className="metadata-evidence-row"><span>{item.label} · {item.matched.join(', ')}</span>
            <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button></div>
        </li>)}</ul>
      </>}
      {report.language && <p>Inferred text language {report.language.label}</p>}
      {report.keywords.length > 0 && <details><summary>Keywords</summary>
        <ul className="metadata-evidence-rows">{report.keywords.map(item => <li key={item.term}>
          <div className="metadata-evidence-row"><span>{item.term} · {item.count}</span>
            <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button></div>
        </li>)}</ul>
      </details>}
      {report.entities.length > 0 && <details><summary>Extracted entities</summary>
        <ul className="metadata-evidence-rows">{report.entities.map(item => <li key={item.type + item.value}>
          <div className="metadata-evidence-row"><span>{item.type} · {item.value}</span>
            <button type="button" onClick={() => evidence(item.evidence[0])}>Show evidence {item.evidence[0]}</button></div>
        </li>)}</ul>
      </details>}
      <h3 ref={extract} tabIndex={-1}>Text evidence</h3>
      {report.units.length === 0 ? <p>No text found in the completed checks.</p> : <>
        <label className="metadata-report-field">Find in text <input value={query} data-help="Filter extracted text and transcripts in this report."
          onChange={event => { setQuery(event.target.value); setFocused(undefined); setCount(12); }} /></label>
        {focused && <button type="button" onClick={() => setFocused(undefined)}>Show all text</button>}
        <ol className="metadata-text-evidence">{visible.map(unit => <li key={unit.id} value={unit.id}><strong>{methodLabels[unit.method] ?? unit.method}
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
      </section>
      <section className="metadata-report-panel">
      <h3>Check coverage</h3>
      <ul className="metadata-report-list">{report.checks.map(check => <li key={check.name}>
        <details><summary>{check.name} <span className="metadata-report-status" data-status={check.status}>{check.status}</span></summary><p>{check.detail}</p></details>
      </li>)}</ul>
      </section>
      </div>
    </>}
  </section>;
}

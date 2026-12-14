const maxText = 1024 * 1024;
const maxUnits = 4096;
const vocabulary = {
  finance: ['invoice', 'payment', 'budget', 'amount', 'tax', 'счёт', 'счет', 'оплата', 'бюджет', 'налог'],
  legal: ['agreement', 'contract', 'party', 'clauses', 'liability', 'договор', 'сторона', 'условия', 'обязательства'],
  technical: ['configuration', 'database', 'software', 'server', 'protocol', 'конфигурация', 'сервер', 'протокол', 'программа'],
  meeting: ['meeting', 'agenda', 'minutes', 'attendees', 'discussion', 'встреча', 'повестка', 'совещание', 'участники'],
  instructional: ['instructions', 'procedure', 'guide', 'step', 'install', 'инструкция', 'процедура', 'руководство', 'шаг'],
};
const english = new Set('the and this that of for with from have are has those will not into please after before when how then'.split(' '));
const russian = new Set('это как для что или так при уже они его она ещё еще над под нет все кто между после перед либо этой этот'.split(' '));
const stop = new Set([...english, ...russian, ...'about some more such there these your this only where также чтобы если можно будет есть является'.split(' ')]);
const tokens = text => text.normalize('NFKC').toLowerCase().match(/\p{L}[\p{L}\p{M}-]{2,47}/gu) ?? [];

export function contentReport(source) {
  const units = [];
  let size = 0;
  let omitted = 0;
  let observed = 0;
  return {
    add(text, method, location) {
      const cleaned = typeof text === 'string' ? text.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, '').trim() : '';
      if (!cleaned) return;
      const bytes = Buffer.byteLength(cleaned);
      observed += bytes;
      if (size + bytes > maxText || units.length >= maxUnits) {
        omitted++;
        return;
      }
      size += bytes;
      units.push({ id: units.length + 1, text: cleaned, method, location });
    },
    finish() {
      const checks = omitted ? [{
        name: 'Text result', status: 'limit',
        detail: `Kept ${units.length} of ${units.length + omitted} text units from the completed reads. The report can store up to ${maxUnits} units or 1 MiB of UTF-8 text.`,
        coverage: { retainedUnits: units.length, omittedUnits: omitted, retainedBytes: size, observedBytes: observed, maxUnits, maxBytes: maxText },
      }] : [];
      return { source, units, checks, ...interpret(units) };
    },
  };
}

function interpret(units) {
  const words = new Map();
  const entities = new Map();
  const indexes = new Map();
  let en = 0, ru = 0, totalWords = 0;
  for (const unit of units) {
    const found = tokens(unit.text);
    indexes.set(unit.id, new Set(found));
    totalWords += found.length;
    for (const word of found) {
      if (english.has(word)) en++;
      if (russian.has(word)) ru++;
      if (stop.has(word)) continue;
      const item = words.get(word) ?? { term: word, count: 0, evidence: [] };
      item.count++;
      if (item.evidence.length < 8 && item.evidence.at(-1) !== unit.id) item.evidence.push(unit.id);
      words.set(word, item);
    }
    const patterns = [
      ['email', /[\w.+-]{1,64}@[\w.-]{1,125}\.[a-z]{2,12}\b/giu],
      ['link', /https?:\/\/[^\s<>"']{1,240}/giu],
      ['isoDate', /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/gu],
    ];
    for (const [type, pattern] of patterns) {
      for (const match of unit.text.matchAll(pattern)) {
        const value = type === 'link' ? match[0].replace(/[.,;:!?)]+$/u, '') : match[0];
        const key = type + '\0' + value;
        if (!entities.has(key) && entities.size >= 64) continue;
        const item = entities.get(key) ?? { type, value, evidence: [] };
        if (item.evidence.length < 8 && item.evidence.at(-1) !== unit.id) item.evidence.push(unit.id);
        entities.set(key, item);
      }
    }
  }
  const keywords = [...words.values()].sort((a, b) => b.count - a.count || a.term.localeCompare(b.term, 'en')).slice(0, 16);
  const categories = [];
  for (const [label, dictionary] of Object.entries(vocabulary)) {
    const matched = dictionary.filter(word => words.has(word));
    if (matched.length < 2) continue;
    const evidence = [...new Set(matched.flatMap(word => words.get(word).evidence))].slice(0, 8);
    categories.push({ label, method: 'keyword rules', confidence: 'inferred', matched, evidence });
  }
  const summary = units
    .filter(unit => unit.text.length >= 18 && unit.text.length <= 2048)
    .map(unit => ({ unit, score: keywords.reduce((sum, keyword) => sum +
      (indexes.get(unit.id).has(keyword.term) ? Math.min(4, keyword.count) : 0), 0) / Math.sqrt(indexes.get(unit.id).size || 1) }))
    .sort((a, b) => b.score - a.score || a.unit.id - b.unit.id).slice(0, 3)
    .sort((a, b) => a.unit.id - b.unit.id).map(({ unit }) => unit.id);
  const language = Math.max(en, ru) >= 2 && en !== ru
    ? { label: en > ru ? 'en' : 'ru', method: 'function-word counts', confidence: 'inferred' } : null;
  return { keywords, entities: [...entities.values()], categories, summary, language,
    metrics: { textUnits: units.length, tokens: totalWords } };
}

function timestamp(value) {
  const fields = /^(?:(\d{1,4}):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(value);
  if (!fields || Number(fields[2]) > 59 || Number(fields[3]) > 59) return null;
  return ((Number(fields[1] || 0) * 60 + Number(fields[2])) * 60 + Number(fields[3])) * 1000 + Number(fields[4]);
}

export function captionUnits(lines, track) {
  const units = [];
  let previousLine, cue;
  function finish() {
    if (cue?.text.length) units.push({ text: cue.text.join('\n').replace(/<[^>\n]{1,250}>/g, ''), method: 'subtitles',
      location: { startMs: cue.startMs, endMs: cue.endMs, ...(track === undefined ? {} : { track }) } });
    cue = undefined;
  }
  for (const input of lines) {
    const line = input.trim();
    const time = /^(\S+)\s+-->\s+(\S+)(?:\s.*)?$/.exec(line);
    if (time) {
      finish();
      const [startMs, endMs] = [timestamp(time[1]), timestamp(time[2])];
      if (startMs !== null && endMs !== null && endMs > startMs) cue = { startMs, endMs, text: [] };
      previousLine = undefined;
      continue;
    }
    if (!line) { finish(); previousLine = undefined; continue; }
    // The Core line stream omits empty separators. Hold numeric cue IDs until the next line.
    if (/^\d{1,8}$/.test(line)) { previousLine = line; continue; }
    if (previousLine && cue) cue.text.push(previousLine);
    previousLine = undefined;
    if (cue) cue.text.push(line);
  }
  finish();
  return units;
}

export function pcmMetrics(pcm) {
  const samples = Math.floor(pcm.length / 2);
  if (!samples) return null;
  let max = 0, sum = 0, clipped = 0, quiet = 0, window = 0, windowSamples = 0;
  for (let i = 0; i < samples; i++) {
    const sample = Math.abs(pcm.readInt16LE(i * 2)) / 32768;
    max = Math.max(max, sample);
    sum += sample * sample;
    window += sample * sample;
    windowSamples++;
    if (sample >= .999) clipped++;
    if (windowSamples === 1600 || i + 1 === samples) {
      if (Math.sqrt(window / windowSamples) < .01) quiet += windowSamples;
      window = 0;
      windowSamples = 0;
    }
  }
  const db = value => value > 0 ? Math.round(200 * Math.log10(value)) / 10 : null;
  return { startMs: 0, endMs: Math.round(samples / 16), sampleRate: 16_000,
    rmsDbfs: db(Math.sqrt(sum / samples)), peakDbfs: db(max), nearClippedSamples: clipped,
    quietPercent: Math.round(1000 * quiet / samples) / 10 };
}

export function wavForSpeech(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function compareContent(left, right) {
  const sequence = report => tokens(report.units.map(unit => unit.text).join('\n'));
  const a = sequence(left), b = sequence(right);
  if (a.length < 12 || b.length < 12) return null;
  const phrases = words => new Set(words.slice(2).map((word, index) => words[index] + ' ' + words[index + 1] + ' ' + word));
  const one = phrases(a), two = phrases(b);
  const shared = [...one].filter(phrase => two.has(phrase)).length;
  const score = shared / (one.size + two.size - shared);
  if (shared < 8 || score < .45) return null;
  return { kind: 'relatedText', method: 'Word trigram overlap', confidence: 'inferred',
    sourceVersionId: right.source.versionId, sourceName: right.source.name,
    sourceSha256: right.source.sha256, score: Math.round(score * 1000) / 1000, sharedPhrases: shared };
}

export function generationEvidence(signals) {
  const output = [];
  for (const signal of signals) {
    if (signal.kind !== 'recordedGenerationMetadata' || signal.truncated || typeof signal.value !== 'string') continue;
    if (signal.key === 'parameters') {
      const lines = signal.value.split(/\r?\n/u);
      const guide = lines.find(line => /^\s*Steps:\s*\d+/u.test(line));
      if (!guide) continue;
      const entries = [...guide.matchAll(/(?:^|, )([A-Za-z][A-Za-z ]{1,23}):\s*([^,\r\n]{1,160})/gu)];
      const known = new Set(['Steps', 'Sampler', 'Schedule type', 'CFG scale', 'Seed', 'Size', 'Model', 'Model hash']);
      const parameters = Object.fromEntries(entries.filter(match => known.has(match[1])).map(match => match.slice(1)));
      if (Object.keys(parameters).length) output.push({ kind: 'recordedGenerationParameters',
        method: signal.method, byteOffset: signal.byteOffset, parameters });
      continue;
    }
    let graph;
    try { graph = JSON.parse(signal.value); } catch { continue; }
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) continue;
    const validId = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[A-Za-z0-9_-]{1,64}$/.test(String(id));
    const node = (id, kind) => ({ id: String(id), type: kind.slice(0, 112) });
    let nodes, links;
    if (signal.key === 'workflow' && Array.isArray(graph.nodes) && Array.isArray(graph.links)) {
      nodes = graph.nodes.slice(0, 64).filter(item => validId(item?.id) && typeof item.type === 'string').map(item => node(item.id, item.type));
      links = graph.links.slice(0, 128).filter(link => Array.isArray(link) && validId(link[1]) && validId(link[3]))
        .map(link => ({ from: String(link[1]), to: String(link[3]) }));
    } else if (signal.key === 'prompt') {
      const rows = Object.entries(graph).slice(0, 64);
      nodes = rows.filter(([id, item]) => validId(id) && typeof item?.class_type === 'string').map(([id, item]) => node(id, item.class_type));
      links = rows.flatMap(([id, item]) => Object.values(item?.inputs ?? {}).filter(value =>
        Array.isArray(value) && value.length === 2 && validId(value[0]) && Number.isSafeInteger(value[1]))
        .map(value => ({ from: String(value[0]), to: id }))).slice(0, 128);
    }
    if (!nodes?.length) continue;
    const ids = new Set(nodes.map(item => item.id));
    output.push({ kind: 'recordedWorkflow', method: signal.method, byteOffset: signal.byteOffset,
      nodes, links: links.filter(link => ids.has(link.from) && ids.has(link.to)), key: signal.key });
  }
  return output;
}

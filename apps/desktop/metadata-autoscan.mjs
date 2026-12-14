import { CoreBusyError } from './core-client.mjs';

const passes = ['basic', 'origin', 'deep', 'rawTags', 'structure', 'embeddedAssets', 'forensic', 'intelligence', 'privacyRisk'];
const steps = ['origin', 'deep', 'forensic', 'intelligence'];
const deepPasses = ['deep', 'rawTags', 'structure', 'embeddedAssets'];
const grouped = pass => pass === 'deep' ? deepPasses : [pass];
const transient = new Set(['PROJECT_BUSY', 'CORE_BUSY', 'SEMANTIC_BUSY', 'LOCKED', 'METADATA_READERS_CHANGED']);
const stale = new Set(['PROJECT_CHANGED', 'SOURCE_CHANGED', 'LINK_MISSING', 'DIRECTORY_CHANGED']);
const maxAutomaticInput = 128 * 1024 * 1024;

const queued = () => Object.fromEntries(passes.map(pass => [pass, { status: 'queued' }]));
const progress = (status, detail) => ({ status, ...(detail ? { detail } : {}) });

function coverage(checks) {
  const statuses = (checks ?? []).map(check => check.status).filter(status => status !== 'notApplicable');
  if (!statuses.length) return 'unsupported';
  if (statuses.every(status => status === 'complete' || status === 'empty')) return 'ready';
  if (statuses.every(status => status === 'unavailable')) return 'unavailable';
  if (statuses.every(status => status === 'unsupported')) return 'unsupported';
  if (statuses.every(status => ['error', 'unreadable', 'malformed'].includes(status))) return 'failed';
  return 'partial';
}

function failed(reply) {
  const code = reply.error?.code;
  if (code === 'ASSET_UNAVAILABLE' || code?.endsWith('_UNAVAILABLE')) return 'unavailable';
  if (code === 'LIMIT_EXCEEDED' || code === 'SEMANTIC_TIMEOUT') return 'partial';
  if (code === 'SEMANTIC_CANCELED' || code === 'CANCELLED') return 'canceled';
  return 'failed';
}

function initial(file) {
  const stages = queued();
  stages.basic = progress(file.issue ? 'partial' : 'ready');
  const basicRisks = new Map();
  function note(kind, action) {
    basicRisks.set(kind, { kind, observedBy: 'basic', action });
  }
  if (file.inspection?.location || file.image?.locationAvailable) note('location', 'removeMetadata');
  if (file.inspection?.embeddedImage) note('alternateImage', 'reviewRepresentations');
  if (file.inspection?.fields?.some(field => /serial number|device identifier/i.test(field.label))) {
    note('deviceIdentifier', 'removeMetadata');
  }
  return { stages, risksByPass: new Map([['basic', basicRisks]]) };
}

function collectRisks(item, pass, report) {
  const stage = item.stages[pass].status;
  const risks = new Map();
  item.risksByPass.set(pass, risks);
  const note = (kind, action, evidence) => {
    risks.set(kind, { kind, observedBy: pass, action, ...(evidence && { evidence }) });
  };
  if (['partial', 'unavailable', 'failed', 'unsupported', 'canceled'].includes(stage)) note('unexaminedSurface', 'reviewCoverage');
  if (pass === 'origin' && report?.recorded) note('importObservation', 'reviewProvenance');
  if (pass === 'deep' && report) {
    if (report.structure?.artifacts?.length) note('embeddedResource', 'reviewRepresentations');
    if (report.extractors?.some(reader => reader.protectedPathTags?.length) ||
        report.structure?.observations?.some(field => field.evidence?.protection === 'source_embedded_path')) {
      note('embeddedPath', 'removeMetadata');
    }
    if (report.structure?.relationships?.some(relation => relation.kind === 'references') ||
        report.structure?.diagnostics?.some(diagnostic => diagnostic.reason === 'heif_external_resource')) {
      note('resourceReference', 'reviewRepresentations');
    }
  }
  if (pass === 'forensic' && report) {
    for (const finding of report.findings ?? []) {
      if (finding.code === 'c2paValidation') note('cryptographicProvenance', 'reviewProvenance');
      if (finding.code === 'pdfRevisionChain' && finding.evidence?.revisions?.length > 1) note('documentHistory', 'rebuild');
      if (finding.code === 'trailingData') note('trailingData', 'rebuild');
      if (finding.code === 'parserDisagreement' && finding.confidence === 'observed') {
        note('parserDisagreement', 'reviewCoverage',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'possiblePdfCoveringFill' && finding.confidence === 'hypothesis') {
        note('redactionExposure', 'rebuild', { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'alternateThumbnailAppearance' && finding.confidence === 'hypothesis') {
        note('thumbnailAppearanceMismatch', 'reviewRepresentations',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'sharedEmbeddedThumbnail' && finding.confidence === 'computed') {
        note('sharedEmbeddedThumbnail', 'reviewRepresentations',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'sharedContainerMember' && finding.confidence === 'computed') {
        note('sharedContainerMember', 'reviewRepresentations',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'exactDuplicate' && finding.confidence === 'computed') {
        note('exactDuplicate', 'reviewRepresentations',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
      if (finding.code === 'sharedXmpIdentifier' && finding.confidence === 'recorded') {
        note('sharedXmpIdentifier', 'removeMetadata',
          { reportKind: 'forensic', findingCode: finding.code, confidence: finding.confidence });
      }
    }
    if (report.recovered?.length) note('recoverableResource', 'reviewRepresentations');
  }
  if (pass === 'intelligence' && report) {
    if (report.units?.length) note('readableContent', 'reviewContent');
    if (report.signals?.some(signal => signal.kind === 'faceRegions' && signal.boxes?.length)) {
      note('faceRegion', 'reviewContent');
    }
  }
}

function currentRisks(item) {
  const observed = new Map();
  for (const risks of item?.risksByPass.values() ?? []) {
    for (const [kind, risk] of risks) {
      if (!observed.has(kind)) observed.set(kind, risk);
    }
  }
  return [...observed.values()];
}

function finishRisks(item) {
  const partial = passes.some(kind => kind !== 'privacyRisk' && item.stages[kind].status !== 'ready');
  item.stages.privacyRisk = progress(partial ? 'partial' : 'ready',
    'Findings describe observed risks. Uninspected surfaces may contain additional information.');
}

function applyResult(item, pass, reply) {
  if (!reply.ok) {
    for (const kind of grouped(pass)) item.stages[kind] = progress(failed(reply), 'The local pass could not finish.');
    collectRisks(item, pass);
    return;
  }
  const report = reply.value;
  if (pass === 'origin') {
    item.stages.origin = report.status;
  } else if (pass === 'deep') {
    const extractors = report.extractors ?? [];
    const external = new Set(extractors.map(reader => reader.tool));
    const toolMissing = extractors.some(reader => reader.reason === 'tool_missing');
    item.stages.rawTags = progress(coverage(extractors),
      toolMissing ? 'A required metadata reader is missing.' : undefined);
    const structure = report.structure;
    const checks = [...structure?.coverage ?? [], ...structure?.diagnostics ?? []];
    item.stages.structure = progress(coverage(checks.filter(check => !external.has(check.analyzer))));
    item.stages.embeddedAssets = progress(structure?.artifacts?.length
      ? coverage([...structure.artifacts, ...structure.diagnostics ?? []])
      : item.stages.structure.status, 'Coverage applies to the representations inspected by this pass.');
    item.stages.deep = progress(coverage([...extractors, ...checks]));
  } else {
    item.stages[pass] = progress(coverage(report.checks));
  }
  collectRisks(item, pass, report);
}

export function metadataPassReview(pass, report) {
  const item = { stages: {}, risksByPass: new Map() };
  applyResult(item, pass, { ok: true, value: report });
  return { stages: item.stages, risks: currentRisks(item) };
}

export class MetadataAutoScan {
  #services;
  #delay;
  #jobs = new Map();
  #timer;
  #active;
  #foreground = 0;

  constructor(services, { delay = 100 } = {}) {
    this.#services = services;
    this.#delay = delay;
  }

  observe({ projectId, targetId }, summary) {
    const previous = this.#jobs.get(targetId);
    if (previous && previous.projectId === projectId && previous.resultId === summary?.id) return;
    this.#remove(targetId);
    if (summary?.itemCount) {
      this.#jobs.set(targetId, {
        projectId, targetId, resultId: summary.id, total: summary.itemCount,
        offset: 0, page: [], versions: new Map(), completed: 0, finished: false,
      });
      this.#kick();
    }
  }

  prune(projectId, targets) {
    for (const job of this.#jobs.values()) {
      if (job.projectId === projectId && !targets.has(job.targetId)) this.#remove(job.targetId);
    }
  }

  readersChanged() {
    for (const job of [...this.#jobs.values()]) {
      this.#remove(job.targetId);
      this.observe(job, { id: job.resultId, itemCount: job.total });
    }
  }

  status({ projectId, targetId, resultId, versionId }) {
    const job = this.#jobs.get(targetId);
    if (!job || job.projectId !== projectId || job.resultId !== resultId) return null;
    const item = job.versions.get(versionId);
    return {
      completed: job.completed, total: job.total, finished: job.finished,
      stages: item?.stages ?? (job.issue
        ? Object.fromEntries(passes.map(pass => [pass, job.issue]))
        : queued()),
      risks: currentRisks(item),
    };
  }

  replaceReport({ projectId, targetId, resultId, versionId }, pass, reply) {
    const job = this.#jobs.get(targetId);
    if (job?.projectId !== projectId || job.resultId !== resultId) return;
    const item = job.versions.get(versionId);
    if (!item) return;
    applyResult(item, pass, reply);
    if (item.stages.privacyRisk.status === 'ready' || item.stages.privacyRisk.status === 'partial') finishRisks(item);
  }

  async foreground(run) {
    this.#foreground++;
    try {
      const active = this.#active;
      if (active) {
        active.controller.abort();
        await active.done;
      }
      return await run();
    } finally {
      this.#foreground--;
      this.#kick();
    }
  }

  clear() {
    this.#active?.controller.abort();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#jobs.clear();
  }

  #remove(targetId) {
    if (this.#active?.job.targetId === targetId) this.#active.controller.abort();
    this.#jobs.delete(targetId);
  }

  #kick() {
    if (this.#timer || this.#active || this.#foreground || ![...this.#jobs.values()].some(job => !job.finished)) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#active || this.#foreground) return;
      const job = [...this.#jobs.values()].find(job => !job.finished);
      if (!job) return;
      // Give another inspector a turn between bounded worker calls.
      this.#jobs.delete(job.targetId);
      this.#jobs.set(job.targetId, job);
      const controller = new AbortController();
      const active = { job, controller };
      this.#active = active;
      active.done = this.#advance(job, controller.signal).catch(() => {
        if (!controller.signal.aborted) this.#fail(job);
      }).finally(() => {
        this.#active = undefined;
        this.#kick();
      });
    }, this.#delay);
    this.#timer.unref?.();
  }

  #fail(job) {
    job.issue = progress('failed', 'The local analysis queue could not finish.');
    for (const item of job.versions.values()) {
      for (const pass of passes) {
        if (['queued', 'running'].includes(item.stages[pass].status)) item.stages[pass] = job.issue;
      }
    }
    job.finished = true;
  }

  async #advance(job, signal) {
    const { projectId, targetId, resultId } = job;
    const target = { projectId, targetId, resultId };
    if (!job.current) {
      if (!job.page.length && job.offset !== null) {
        let page;
        try {
          page = await this.#services.files({ ...target, offset: job.offset, limit: 12 }, signal);
        } catch (error) {
          if (error instanceof CoreBusyError) return;
          throw error;
        }
        if (signal.aborted) return;
        if (!page.ok) {
          if (transient.has(page.error?.code)) return;
          if (stale.has(page.error?.code)) this.#remove(targetId);
          else this.#fail(job);
          return;
        }
        job.page = page.value.files;
        job.offset = page.value.nextOffset;
        for (const file of job.page) {
          job.versions.set(file.asset.versionId, initial(file));
        }
      }
      const file = job.page.shift();
      if (!file) {
        if (job.completed < job.total) this.#fail(job);
        else job.finished = true;
        return;
      }
      const versionId = file.asset.versionId;
      const item = job.versions.get(versionId);
      job.current = { versionId, item, step: 0, bytes: file.asset.bytes };
    }

    const current = job.current;
    const { item } = current;
    const pass = steps[current.step];
    for (const kind of grouped(pass)) item.stages[kind] = progress('running');
    item.stages.privacyRisk = progress('running');
    if (pass !== 'origin' && current.bytes > maxAutomaticInput) {
      for (const kind of grouped(pass)) {
        item.stages[kind] = progress('partial', 'The source exceeds the 128 MiB automatic reader budget.');
      }
      collectRisks(item, pass);
    } else {
      let reply;
      try {
        reply = await this.#services.run(pass, { ...target, versionId: current.versionId }, signal);
      } catch (error) {
        reply = { ok: false, error: { code: error instanceof CoreBusyError ? 'CORE_BUSY' : 'AUTO_SCAN_FAILED' } };
      }
      if (signal.aborted || !reply.ok && transient.has(reply.error?.code)) {
        for (const kind of grouped(pass)) item.stages[kind] = progress('queued');
        return;
      }
      if (!reply.ok && stale.has(reply.error?.code)) {
        this.#remove(targetId);
        return;
      }
      applyResult(item, pass, reply);
    }
    current.step++;
    if (current.step === steps.length) {
      finishRisks(item);
      job.completed++;
      job.current = undefined;
      if (!job.page.length && job.offset === null) job.finished = true;
    }
  }
}

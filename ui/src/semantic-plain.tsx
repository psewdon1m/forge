import { useEffect, useRef, useState } from 'react';
import { Check, Play, RefreshCw, X } from 'lucide-react';
import type { SemanticBackground, SemanticFactClass, SemanticPolicy, SemanticRecipient, SemanticReportOrder, SemanticReview, SemanticTableLocation } from './project-api';
import type { WorkflowStatus } from './workflow-controls';
import './semantic-plain.css';

const allowed = [
  ['document.processing_status', 'Document processing status'],
  ['document.receipt_confirmation', 'Receipt confirmation'],
] as const;
const background = [
  ['unique-processing-event', 'Recipient knows the only matching processing event'],
  ['unique-receipt', 'Recipient knows the only matching receipt'],
  ['known-source-membership', 'Recipient already knows which sources are in this batch'],
  ['unique-role-event', 'Recipient can link an event to the only person in that role'],
  ['known-linked-records', 'Recipient knows how the matching records relate'],
] as const;
const clueLabels = {
  contact: 'Matching contact',
  person: 'Matching name',
  'competing-actors': 'Competing actor names',
  'personnel-id': 'Matching personnel ID',
  'event-reference': 'Matching event reference',
  'unique-role': 'Unique role',
  'role-and-unit': 'Matching role and unit',
  'role-unit-and-age': 'Matching role, unit and age',
  'unit-and-date': 'Matching unit and event date',
} as const;
const relationLabels = { observed: 'Source statement', 'observed-match': 'Exact value match',
  hypothesis: 'Possible link', ambiguous: 'Needs review' } as const;
const reportOrders = { 'processing-first': 'Processing status first', 'receipt-first': 'Receipt confirmation first' } as const;
const reason: Record<string, string> = {
  SEMANTIC_INPUT_INCOMPLETE: 'Connect a complete set of files.',
  SEMANTIC_INPUT_UNSUPPORTED: 'A connected format is outside the supported semantic profiles.',
  SEMANTIC_VISUAL_REVIEW_NEEDED: 'Scan all visible pages or frames before review.',
  SEMANTIC_OCR_UNAVAILABLE: 'The local English and Russian OCR component is unavailable.',
  SEMANTIC_OCR_INCOMPLETE: 'Local OCR could not finish the visible-page inventory.',
  SEMANTIC_SCAN_TIMEOUT: 'The visible-source scan reached its time limit.',
  SEMANTIC_SOURCE_LIMIT: 'The connected files exceed the Semantic source count or size limit.',
  SEMANTIC_SCAN_PIXEL_LIMIT: 'The visible-source scan reached its pixel budget.',
  SEMANTIC_SCAN_TEXT_LIMIT: 'The visible-source scan reached its text budget.',
  SEMANTIC_OCR_LOW_CONFIDENCE: 'The OCR confidence of a detected assertion is too low. Provide a clearer source.',
  SEMANTIC_TEXT_ENCODING: 'The source text encoding could not be read. Save it as UTF-8 and refresh the review.',
  SEMANTIC_MARKDOWN_UNREADABLE: 'Close the Markdown front matter and refresh the review.',
  SEMANTIC_TABLE_LIMIT: 'The source exceeds the supported table size.',
  SEMANTIC_TABLE_UNREADABLE: 'The source table is empty or could not be read completely.',
  SEMANTIC_LINK_INVENTORY_LIMIT: 'The source exceeds the private relationship inventory limit.',
  SEMANTIC_LINKABILITY: 'The supplied recipient context could link this report to the source. Change the disclosure policy before review.',
  UNSUPPORTED_LANGUAGE_FOR_VERIFIED_SEMANTIC_RELEASE: 'An input contains writing outside the supported Russian and English profile.',
  UNSUPPORTED_CLAIM: 'The connected sources do not establish a consistent allowed statement.',
  COUNTERFACTUAL_LEAK: 'The public report changed during the protected-attribute comparison.',
  DOCX_UNREADABLE: 'The Word document needs a profile for its additional content or layout.',
  REDACTION_OFFICE_RUNTIME_UNAVAILABLE: 'The private Office renderer is unavailable on this computer.',
};
const explain = (code: string) => reason[code] ?? code.replaceAll('_', ' ').toLowerCase();
function tablePlace({ sheet, row, column }: SemanticTableLocation) {
  return [sheet && `Sheet ${sheet}`, `Row ${row}`, `Column ${column}`].filter(Boolean).join(' · ');
}
type SourcePreview = { sourceVersion: string; page: number; png: string; width: number; height: number };

export function SemanticPlain({ projectId, targetId, inputRevision, disabled, status, onSave, onApprovalChanged, onRun }: {
  projectId: string; targetId: string; inputRevision: string; disabled: boolean; status?: WorkflowStatus;
  onSave: (policy: SemanticPolicy) => Promise<boolean>; onApprovalChanged: () => void; onRun: () => void;
}) {
  const api = window.forge!.project;
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState<SemanticReview>();
  const [policy, setPolicy] = useState<SemanticPolicy>();
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [model, setModel] = useState('');
  const [suggestedOrder, setSuggestedOrder] = useState<SemanticReportOrder>();
  const [sourcePreview, setSourcePreview] = useState<SourcePreview>();
  const previewRequest = useRef(0);
  const savedPolicy = useRef<SemanticPolicy>(undefined);

  useEffect(() => {
    let current = true;
    setReview(undefined);
    setImageReady(false);
    setRiskAccepted(false);
    setFailure('');
    setSuggestedOrder(undefined);
    setSourcePreview(undefined);
    previewRequest.current++;
    api.semanticReview({ projectId, targetId }).then(reply => {
      if (!current) return;
      if (reply.ok) {
        const previous = savedPolicy.current;
        savedPolicy.current = reply.value.policy;
        setReview(reply.value);
        setPolicy(draft => draft && previous && JSON.stringify(previous) === JSON.stringify(reply.value.policy)
          ? draft : reply.value.policy);
      } else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not prepare the public summary.'); });
    return () => { current = false; };
  }, [api, projectId, targetId, inputRevision, attempt]);

  if (!review || !policy) return failure ? <p className="semantic-notice" role="alert">{failure}</p>
    : <p className="semantic-muted" role="status">Reading connected sources…</p>;
  const dirty = JSON.stringify(policy) !== JSON.stringify(review.policy);
  const locked = disabled || busy;
  const known = policy.recipientKnowledgeModel === 'known-background-facts';
  const pagesNeeded = review.visualReviewRequired.filter(page => !page.viewed).length;
  const proofSource = review.sources.find(source => source.version === sourcePreview?.sourceVersion);
  const proofLocations = [
    ...(proofSource?.evidence.flatMap(({ visual, assertion }) => [visual, assertion?.antecedentVisual]) ?? []),
    ...review.linkAudit.findings.flatMap(finding => finding.evidence
      .filter(group => group.source === proofSource?.source).flatMap(group => group.anchors.map(anchor => anchor.visual))),
  ];
  function toggleFact(value: SemanticFactClass, enabled: boolean) {
    setPolicy(current => current && ({ ...current, purpose: 'publish-anonymous-summary',
      allowedFacts: enabled ? [...current.allowedFacts, value].sort() : current.allowedFacts.filter(item => item !== value) }));
  }
  function toggleBackground(value: SemanticBackground, enabled: boolean) {
    setPolicy(current => current && ({ ...current,
      knownBackgroundFacts: enabled ? [...current.knownBackgroundFacts, value].sort() : current.knownBackgroundFacts.filter(item => item !== value) }));
  }
  function setReportOrder(order: SemanticReportOrder) {
    setPolicy(current => {
      if (!current) return current;
      const next = { ...current };
      if (order === 'processing-first') delete next.reportOrder;
      else next.reportOrder = order;
      return next;
    });
  }
  async function suggestOrder() {
    setBusy(true);
    setFailure('');
    setSuggestedOrder(undefined);
    try {
      const reply = await api.semanticSuggestOrder({ projectId, targetId, model: model.trim() });
      if (!reply.ok) { setFailure(reply.error.message); return; }
      setSuggestedOrder(reply.value.order);
    } catch { setFailure('Could not request a local layout suggestion.'); }
    finally { setBusy(false); }
  }
  async function applyPolicy() {
    if (!policy) return;
    setBusy(true);
    try {
      if (await onSave(policy)) setAttempt(value => value + 1);
    } catch { setFailure('Could not save the disclosure policy.'); }
    finally { setBusy(false); }
  }
  async function approve() {
    if (!review?.approvalToken) return;
    setBusy(true);
    setFailure('');
    try {
      const reply = await api.semanticApprove({ projectId, targetId, approvalToken: review.approvalToken, riskAccepted });
      if (!reply.ok) { setFailure(reply.error.message); return; }
      setReview(current => current && ({ ...current, approved: true }));
      onApprovalChanged();
    } catch { setFailure('Could not approve the public summary.'); }
    finally { setBusy(false); }
  }
  async function reopen() {
    setBusy(true);
    try {
      const reply = await api.semanticRevoke({ projectId, targetId });
      if (!reply.ok) { setFailure(reply.error.message); return; }
      setAttempt(value => value + 1);
      onApprovalChanged();
    } catch { setFailure('Could not reopen the approval.'); }
    finally { setBusy(false); }
  }
  async function inspectPage(sourceVersion: string, page: number) {
    const request = ++previewRequest.current;
    setSourcePreview(undefined);
    setFailure('');
    try {
      const reply = await api.semanticSourcePage({ projectId, targetId, sourceVersion, page });
      if (request !== previewRequest.current) return;
      if (reply.ok) setSourcePreview({ sourceVersion, page, ...reply.value });
      else setFailure(reply.error.message);
    } catch { if (request === previewRequest.current) setFailure('Could not open the private source page.'); }
  }
  function showReviewedPage({ sourceVersion, page }: SourcePreview) {
    setReview(current => current && ({ ...current,
      visualReviewRequired: current.visualReviewRequired.map(entry =>
        entry.sourceVersion === sourceVersion && entry.page === page ? { ...entry, viewed: true } : entry),
    }));
  }

  return <section className="semantic-plain" aria-label="Semantic De-identification review">
    <div className="semantic-controls">
      <section className="semantic-policy" aria-label="Disclosure policy">
        <h3>Disclosure policy</h3>
        <label className="semantic-field">Publication audience <select disabled={locked} value={policy.audience} onChange={event => setPolicy({ ...policy, audience: event.currentTarget.value })}>
          <option value="public">Public</option><option value="private-team">Private team</option><option value="trusted-external">Trusted external audience</option>
        </select></label>
        <label className="semantic-field">Publication purpose <select disabled={locked} value={policy.purpose} onChange={event => {
          const purpose = event.currentTarget.value;
          const allowedFacts: SemanticFactClass[] = purpose === 'publish-general-status' ? ['document.processing_status']
            : purpose === 'publish-receipt-confirmation' ? ['document.receipt_confirmation']
            : purpose === 'publish-no-event' ? [] : allowed.map(([fact]) => fact);
          setPolicy({ ...policy, purpose, allowedFacts });
        }}>
          <option value="publish-anonymous-summary">Anonymous summary</option><option value="publish-general-status">General processing status</option>
          <option value="publish-receipt-confirmation">Receipt confirmation</option><option value="publish-no-event">Omit event details</option>
        </select></label>
        <fieldset disabled={locked}>
          <legend>Allowed facts</legend>
          {allowed.map(([value, label]) => <label className="workflow-option" key={value}><input type="checkbox" checked={policy.allowedFacts.includes(value)}
            onChange={event => toggleFact(value, event.currentTarget.checked)} /> <span>{label}</span></label>)}
        </fieldset>
        <details><summary>Forbidden facts</summary><ul>{policy.forbiddenFacts.map(fact => <li key={fact}>{fact.replaceAll('_', ' ')}</li>)}</ul></details>
        <label className="semantic-field">Recipient context <select disabled={locked} value={policy.recipientKnowledgeModel} onChange={event => {
          const recipient = event.currentTarget.value as SemanticRecipient;
          setPolicy({ ...policy, recipientKnowledgeModel: recipient,
            knownBackgroundFacts: recipient === 'known-background-facts' ? policy.knownBackgroundFacts : [] });
        }}>
          <option value="public-unknown">Public, knowledge unknown</option><option value="private-team">Private team</option>
          <option value="trusted-external">Trusted external recipient</option><option value="known-background-facts">Known background facts</option>
        </select></label>
        {known && <fieldset disabled={locked}><legend>Known background facts</legend>{background.map(([value, label]) => <label className="workflow-option" key={value}>
          <input type="checkbox" checked={policy.knownBackgroundFacts.includes(value)} onChange={event => toggleBackground(value, event.currentTarget.checked)} /> <span>{label}</span>
        </label>)}</fieldset>}
        <label className="semantic-field">Report language <select disabled={locked} value={policy.outputLanguage} onChange={event =>
          setPolicy({ ...policy, outputLanguage: event.currentTarget.value === 'en' ? 'en' : 'ru' })}>
          <option value="ru">Russian</option><option value="en">English</option>
        </select></label>
        <label className="semantic-field">Removal marker <select disabled={locked} value={policy.placeholder.scope} onChange={event =>
          setPolicy({ ...policy, placeholder: { ...policy.placeholder, scope: event.currentTarget.value === 'omit' ? 'omit' : 'section-if-needed' } })}>
          <option value="omit">Omit</option><option value="section-if-needed">One [DELETED] section</option>
        </select></label>
        {(review.canSuggestOrder || policy.reportOrder) && <label className="semantic-field">Fact order
          <select disabled={locked} value={policy.reportOrder ?? 'processing-first'}
            onChange={event => setReportOrder(event.currentTarget.value as SemanticReportOrder)}>
            <option value="processing-first">{reportOrders['processing-first']}</option>
            <option value="receipt-first">{reportOrders['receipt-first']}</option>
          </select>
        </label>}
        <button type="button" className="semantic-save" disabled={locked || !dirty || known && !policy.knownBackgroundFacts.length}
          onClick={() => void applyPolicy()}>Save disclosure policy</button>
      </section>
      <section className="semantic-evidence" aria-label="Private source evidence">
        <h3>Detected facts</h3>
        {review.sources.length > 0 && <p className="semantic-muted">Source excerpts are private to this review.</p>}
        {review.sources.map(source => <details key={source.source}>
          <summary>Source {source.source}{source.format ? ` · ${source.format.toUpperCase()}` : ''}</summary>
          <p>{source.issue ? explain(source.issue) : source.coverage}</p>
          {source.pages && source.version && <>
            <p>{source.pages.length} pages or frames scanned. {source.pages.filter(page => page.lineCount === 0).length} with no recognized text.</p>
            {source.pages.some(page => page.nativeTextDiffers) && <p>The PDF text layer differs from visible OCR on at least one page.</p>}
            <label className="semantic-field">Inspect a private source page
              <select disabled={locked} value={sourcePreview && sourcePreview.sourceVersion === source.version ? sourcePreview.page : ''}
                onChange={event => void inspectPage(source.version!, Number(event.currentTarget.value))}>
                <option value="" disabled>Choose page or frame</option>
                {source.pages.map(page => <option key={page.number} value={page.number}>{page.number}</option>)}
              </select>
            </label>
          </>}
          {source.evidence.length ? <ul className="semantic-excerpts">{source.evidence.map(({ line, excerpt, fact, visual, assertion, table }, index) => <li key={index}>
            {visual && source.version
              ? <button type="button" disabled={locked} onClick={() => void inspectPage(source.version!, visual.page)}>Inspect page {visual.page}</button>
              : (table || line > 0) && <span className="semantic-evidence-meta">{table ? tablePlace(table) : `Line ${line}`}</span>}
            {visual && <span className="semantic-evidence-meta">OCR {visual.confidence}%</span>}
            <p>{excerpt}</p>
            <span className="semantic-evidence-meta">{fact.kind} · {String(fact.value)}</span>
            {assertion?.antecedentLine !== undefined && <span className="semantic-muted">Recipient introduced on line {assertion.antecedentLine}
              {assertion.antecedentVisual && ` of page ${assertion.antecedentVisual.page} · OCR ${assertion.antecedentVisual.confidence}%`}
            </span>}
          </li>)}</ul> : <p>No supported assertion found.</p>}
        </details>)}
      </section>
    </div>
    <section className="semantic-preview" aria-label="New public document">
      {sourcePreview && <section className="semantic-source-preview" aria-label="Private source preview">
        <header><h3>Private source {proofSource?.source} · Page or frame {sourcePreview.page}</h3>
          <button type="button" title="Close private preview" aria-label="Close private preview"
            onClick={() => { previewRequest.current++; setSourcePreview(undefined); }}><X size={15} aria-hidden /></button></header>
        <div className="semantic-source-image">
          <img alt="Private source page" src={`data:image/png;base64,${sourcePreview.png}`} onLoad={() => showReviewedPage(sourcePreview)} />
          {proofLocations.map((visual, index) => {
            if (visual?.page !== sourcePreview.page) return null;
            const [x, y, width, height] = visual.box;
            return <span key={index} aria-hidden="true" style={{
              left: `${x / sourcePreview.width * 100}%`, top: `${y / sourcePreview.height * 100}%`,
              width: `${width / sourcePreview.width * 100}%`, height: `${height / sourcePreview.height * 100}%`,
            }} />;
          })}
        </div>
      </section>}
      <div className="semantic-public" hidden={Boolean(sourcePreview)}>
        <h3>New public document</h3>
        {review.canSuggestOrder && !review.approved && <details className="semantic-model">
          <summary>Local layout suggestion</summary>
          <label className="semantic-field">Installed Ollama model <input value={model} maxLength={120} disabled={locked} onChange={event => {
            setModel(event.currentTarget.value);
            setSuggestedOrder(undefined);
          }} /></label>
          <p className="semantic-muted">Send only the allowed fact values to the model on this computer.</p>
          <button type="button" disabled={locked || dirty || !model.trim()} onClick={() => void suggestOrder()}>Suggest order</button>
          {suggestedOrder && <div>
            <p role="status">{reportOrders[suggestedOrder]}</p>
            <button type="button" disabled={locked || (policy.reportOrder ?? 'processing-first') === suggestedOrder}
              onClick={() => { setReportOrder(suggestedOrder); setSuggestedOrder(undefined); }}>Use suggested order</button>
          </div>}
        </details>}
        <div className="semantic-document" data-ready={!dirty && Boolean(review.png)}>
          {dirty ? <p>Save the policy to review the revised report.</p>
            : review.png ? <img key={review.approvalToken} alt="Final public summary" src={`data:image/png;base64,${review.png}`} onLoad={() => setImageReady(true)} />
            : <div role="status"><p>No document is ready for approval.</p>
              {!review.sources.length && <p className="semantic-muted">Connect supported files to the Files input.</p>}</div>}
        </div>
      </div>
    </section>
    <section className="semantic-audit" aria-label="Risk review">
      <h3>Risk review</h3>
      <dl><dt>Coverage</dt><dd>{review.coverage}</dd><dt>Counterfactual checks</dt><dd>{review.counterfactual}</dd>
        <dt>Inference risk</dt><dd>{review.inferenceRisk}</dd></dl>
      {review.rareRole && <p>The source describes a unique role. The public template excludes the role.</p>}
      {review.linkIndicators > 0 && <p>Possible links across sources were found. Consider what the recipient already knows.</p>}
      <p className="semantic-muted">External recipient knowledge remains uncertain.</p>
      {review.blocked && <p className="semantic-notice" role="alert">{explain(review.blocked)}</p>}
      {!review.blocked && !review.approved && pagesNeeded > 0 && <p className="semantic-notice">Inspect {pagesNeeded} source pages supporting the allowed facts before approval.</p>}
      <div className="semantic-actions">
        {!review.approved && <label className="workflow-option"><input type="checkbox" checked={riskAccepted} disabled={locked || dirty || !imageReady}
          onChange={event => setRiskAccepted(event.currentTarget.checked)} /> <span>I reviewed the allowed facts and residual inference risk.</span></label>}
        <button type="button" className={!review.approved ? 'primary' : undefined}
          disabled={locked || dirty || !imageReady || (!review.approved && (!riskAccepted || pagesNeeded > 0))}
          onClick={() => void (review.approved ? reopen() : approve())}>
          {!review.approved && <Check size={14} aria-hidden />}{review.approved ? 'Reopen approval' : 'Approve public summary'}</button>
        <button type="button" className={review.approved ? 'primary' : undefined}
          disabled={locked || dirty || !imageReady || !review.approved} onClick={onRun}><Play size={14} aria-hidden /> Run verified de-identification</button>
        <button type="button" className="semantic-refresh" disabled={locked || dirty} onClick={() => setAttempt(value => value + 1)}>
          <RefreshCw size={14} aria-hidden /> Refresh review</button>
      </div>
      <LinkEvidence review={review} disabled={locked} inspect={inspectPage} />
      {status?.detail && <p role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</p>}
      {failure && <p role="alert">{failure}</p>}
    </section>
  </section>;
}

function LinkEvidence({ review, disabled, inspect }: {
  review: SemanticReview; disabled: boolean; inspect: (sourceVersion: string, page: number) => Promise<void>;
}) {
  const audit = review.linkAudit;
  if (!audit.findings.length && !audit.blockReason && !audit.uncertainVisualClues && !audit.ambiguousActorRecords) return null;
  return <section className="semantic-link-evidence" aria-label="Private relationship evidence">
    <h4>Private relationship evidence</h4>
    {audit.components.map((component, index) => <p key={index}>
      Possible linked records in sources {component.sources.join(', ')}.
      {component.relatedFacts.map(fact => ` ${allowed.find(([key]) => key === fact)?.[1]}.`)}
    </p>)}
    {audit.findings.map((finding, index) => <details key={index}>
      <summary>{clueLabels[finding.kind]} · {relationLabels[finding.relation]}</summary>
      <ul>{finding.evidence.flatMap((group, groupIndex) => group.anchors.map(({ line, field, excerpt, visual, table }, anchorIndex) => {
        const version = review.sources.find(source => source.source === group.source)?.version;
        const place = visual ? `Page or frame ${visual.page}` : table ? tablePlace(table) : field ?? `Line ${line}`;
        return <li key={`${groupIndex}-${anchorIndex}`}>
          <strong>Source {group.source} · {place}</strong>
          {visual && version && <button type="button" disabled={disabled} onClick={() => void inspect(version, visual.page)}>
            Open evidence page
          </button>}
          <p>{excerpt}</p>
        </li>;
      }))}</ul>
    </details>)}
    {audit.omittedFindings > 0 && <p>{audit.omittedFindings} additional findings were included in the risk assessment.</p>}
    {audit.uncertainVisualClues > 0 && <p>OCR could not establish {audit.uncertainVisualClues} possible clues with sufficient confidence.</p>}
    {audit.ambiguousActorRecords > 0 && <p>Records with competing actor names require review ({audit.ambiguousActorRecords}).</p>}
    {audit.blockReason && <p>{background.find(([key]) => key === audit.blockReason)?.[1]}.</p>}
  </section>;
}

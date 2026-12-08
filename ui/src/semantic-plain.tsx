import { useEffect, useState } from 'react';
import type { SemanticBackground, SemanticFactClass, SemanticPolicy, SemanticRecipient, SemanticReview } from './project-api';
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
] as const;
const reason: Record<string, string> = {
  SEMANTIC_INPUT_INCOMPLETE: 'Connect a complete set of files.',
  SEMANTIC_INPUT_UNSUPPORTED: 'A connected format is outside the supported text profile.',
  SEMANTIC_LINKABILITY: 'The supplied recipient context could link this report to the source. Change the disclosure policy before review.',
  UNSUPPORTED_LANGUAGE_FOR_VERIFIED_SEMANTIC_RELEASE: 'An input contains writing outside the supported Russian and English profile.',
  UNSUPPORTED_CLAIM: 'The connected sources do not establish a consistent allowed statement.',
  DOCX_UNREADABLE: 'The Word document needs a profile for its additional content or layout.',
};
const explain = (code: string) => reason[code] ?? code.replaceAll('_', ' ').toLowerCase();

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

  useEffect(() => {
    let current = true;
    setReview(undefined);
    setImageReady(false);
    setRiskAccepted(false);
    setFailure('');
    api.semanticReview({ projectId, targetId }).then(reply => {
      if (!current) return;
      if (reply.ok) {
        setReview(reply.value);
        setPolicy(reply.value.policy);
      } else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not prepare the public summary.'); });
    return () => { current = false; };
  }, [api, projectId, targetId, inputRevision, attempt]);

  if (!review || !policy) return failure ? <p role="alert">{failure}</p> : <p role="status">Reading connected sources…</p>;
  const dirty = JSON.stringify(policy) !== JSON.stringify(review.policy);
  const locked = disabled || busy;
  const known = policy.recipientKnowledgeModel === 'known-background-facts';
  function toggleFact(value: SemanticFactClass, enabled: boolean) {
    setPolicy(current => current && ({ ...current, purpose: 'publish-anonymous-summary',
      allowedFacts: enabled ? [...current.allowedFacts, value].sort() : current.allowedFacts.filter(item => item !== value) }));
  }
  function toggleBackground(value: SemanticBackground, enabled: boolean) {
    setPolicy(current => current && ({ ...current,
      knownBackgroundFacts: enabled ? [...current.knownBackgroundFacts, value].sort() : current.knownBackgroundFacts.filter(item => item !== value) }));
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

  return <section className="semantic-plain" aria-label="Semantic De-identification review">
    <div className="semantic-controls">
      <section aria-label="Disclosure policy">
        <h3>Disclosure policy</h3>
        <label>Publication audience <select disabled={locked} value={policy.audience} onChange={event => setPolicy({ ...policy, audience: event.currentTarget.value })}>
          <option value="public">Public</option><option value="private-team">Private team</option><option value="trusted-external">Trusted external audience</option>
        </select></label>
        <label>Publication purpose <select disabled={locked} value={policy.purpose} onChange={event => {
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
          {allowed.map(([value, label]) => <label key={value}><input type="checkbox" checked={policy.allowedFacts.includes(value)}
            onChange={event => toggleFact(value, event.currentTarget.checked)} /> {label}</label>)}
        </fieldset>
        <details><summary>Forbidden facts</summary><ul>{policy.forbiddenFacts.map(fact => <li key={fact}>{fact.replaceAll('_', ' ')}</li>)}</ul></details>
        <label>Recipient context <select disabled={locked} value={policy.recipientKnowledgeModel} onChange={event => {
          const recipient = event.currentTarget.value as SemanticRecipient;
          setPolicy({ ...policy, recipientKnowledgeModel: recipient,
            knownBackgroundFacts: recipient === 'known-background-facts' ? policy.knownBackgroundFacts : [] });
        }}>
          <option value="public-unknown">Public, knowledge unknown</option><option value="private-team">Private team</option>
          <option value="trusted-external">Trusted external recipient</option><option value="known-background-facts">Known background facts</option>
        </select></label>
        {known && <fieldset disabled={locked}><legend>Known background facts</legend>{background.map(([value, label]) => <label key={value}>
          <input type="checkbox" checked={policy.knownBackgroundFacts.includes(value)} onChange={event => toggleBackground(value, event.currentTarget.checked)} /> {label}
        </label>)}</fieldset>}
        <label>Report language <select disabled={locked} value={policy.outputLanguage} onChange={event =>
          setPolicy({ ...policy, outputLanguage: event.currentTarget.value === 'en' ? 'en' : 'ru' })}>
          <option value="ru">Russian</option><option value="en">English</option>
        </select></label>
        <label>Removal marker <select disabled={locked} value={policy.placeholder.scope} onChange={event =>
          setPolicy({ ...policy, placeholder: { ...policy.placeholder, scope: event.currentTarget.value === 'omit' ? 'omit' : 'section-if-needed' } })}>
          <option value="omit">Omit</option><option value="section-if-needed">One [DELETED] section</option>
        </select></label>
        <button type="button" disabled={locked || !dirty || known && !policy.knownBackgroundFacts.length} onClick={() => void applyPolicy()}>Save disclosure policy</button>
      </section>
      <section aria-label="Private source evidence">
        <h3>Detected facts</h3>
        <p>Source excerpts are private to this review.</p>
        {review.sources.map(source => <details key={source.source}>
          <summary>Source {source.source}{source.format ? ` · ${source.format.toUpperCase()}` : ''}</summary>
          <p>{source.issue ? explain(source.issue) : source.coverage}</p>
          {source.evidence.length ? <ul>{source.evidence.map(({ line, excerpt, fact }, index) => <li key={index}>
            {line > 0 ? `Line ${line}: ` : ''}{excerpt} <span>({fact.kind}, {String(fact.value)})</span>
          </li>)}</ul> : <p>No supported assertion found.</p>}
        </details>)}
      </section>
    </div>
    <section className="semantic-preview" aria-label="New public document">
      <h3>New public document</h3>
      {dirty ? <p>Save the policy to review the revised report.</p>
        : review.png ? <img key={review.approvalToken} alt="Final public summary" src={`data:image/png;base64,${review.png}`} onLoad={() => setImageReady(true)} />
        : <p role="status">No document is ready for approval.</p>}
    </section>
    <section className="semantic-audit" aria-label="Risk review">
      <h3>Risk review</h3>
      <dl><dt>Coverage</dt><dd>{review.coverage}</dd><dt>Counterfactual checks</dt><dd>{review.counterfactual}</dd>
        <dt>Inference risk</dt><dd>{review.inferenceRisk}</dd></dl>
      {review.rareRole && <p>The source describes a unique role. The public template excludes the role.</p>}
      {review.linkIndicators > 0 && <p>Possible links across sources were found. Consider what the recipient already knows.</p>}
      {review.blocked && <p role="alert">{explain(review.blocked)}</p>}
      {!review.approved && <label><input type="checkbox" checked={riskAccepted} disabled={locked || dirty || !imageReady}
        onChange={event => setRiskAccepted(event.currentTarget.checked)} /> I reviewed the allowed facts and residual inference risk.</label>}
      <button type="button" disabled={locked || dirty || !imageReady || (!review.approved && !riskAccepted)}
        onClick={() => void (review.approved ? reopen() : approve())}>{review.approved ? 'Reopen approval' : 'Approve public summary'}</button>
      <button type="button" disabled={locked || dirty || !imageReady || !review.approved} onClick={onRun}>Run verified de-identification</button>
      <button type="button" disabled={locked || dirty} onClick={() => setAttempt(value => value + 1)}>Refresh review</button>
      {status?.detail && <p role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</p>}
      {failure && <p role="alert">{failure}</p>}
    </section>
  </section>;
}

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { PracticeLayout } from './practice-layout';
import { shuffledDeck } from './typing-training';
import { matchesTranslation, translationCategories, translationDirections, translationExercises,
  type TranslationCategory, type TranslationDirection, type TranslationDocument, type TranslationExercise,
  type TranslationOptions, type TranslationResult } from './translation-training';

type Outcome = 'matched' | 'review' | 'selfAccepted' | 'skipped';
type Round = { prompt: TranslationExercise; result: TranslationResult; feedback?: Outcome };

function record(result: TranslationResult, outcome?: Outcome): TranslationResult {
  if (!outcome) return result;
  return { ...result, total: result.total + 1, matched: result.matched + Number(outcome === 'matched'),
    selfAccepted: result.selfAccepted + Number(outcome === 'selfAccepted'), skipped: result.skipped + Number(outcome === 'skipped') };
}

function TranslationMetrics({ result }: { result: TranslationResult }) {
  return <dl className="typing-metrics">
    <div><dt>Matched</dt><dd>{result.matched}</dd></div>
    <div><dt>Self-accepted</dt><dd>{result.selfAccepted}</dd></div>
    <div><dt>Reviewed</dt><dd>{result.total - result.matched - result.selfAccepted - result.skipped}</dd></div>
    <div><dt>Skipped</dt><dd>{result.skipped}</dd></div>
  </dl>;
}

export function TranslationTrainerCard({ document }: { document: TranslationDocument }) {
  const { lastResult, direction, category } = document;
  return <div className="typing-card">
    <p>{translationDirections[direction]} · {translationCategories[category]}</p>
    {lastResult && lastResult.direction === direction && lastResult.category === category &&
      <p>{lastResult.total} {lastResult.total === 1 ? 'exercise' : 'exercises'} in the last practice</p>}
  </div>;
}

function TranslationSummary({ result, latest }: { result: TranslationResult; latest: boolean }) {
  return <section className="typing-result" aria-label={latest ? 'Last result' : 'Practice result'}>
    <h2>{latest ? 'Last result' : 'Practice complete'}</h2>
    <p>{translationDirections[result.direction]} · {translationCategories[result.category]}</p>
    <TranslationMetrics result={result} />
  </section>;
}

export function TranslationTrainer({ initial, locked, visible, onSave }: {
  initial: TranslationDocument; locked: boolean; visible: boolean; onSave: (document: TranslationDocument) => Promise<boolean>;
}) {
  const [settings, setSettings] = useState(initial);
  const latest = useRef(initial);
  const saveNumber = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const [round, setRound] = useState<Round>();
  const [result, setResult] = useState<TranslationResult>();
  const [answer, setAnswer] = useState('');
  const nextExercise = useRef<() => TranslationExercise>(undefined);
  const categoryName = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);

  function persist(document: TranslationDocument) {
    latest.current = document;
    setSettings(document);
    const number = ++saveNumber.current;
    setSaveFailed(false);
    void onSave(document).then(saved => { if (number === saveNumber.current) setSaveFailed(!saved); });
  }

  function configure(options: Partial<TranslationOptions>) {
    persist({ ...latest.current, ...options });
    setResult(undefined);
  }

  useLayoutEffect(() => {
    if (!visible || !round) return;
    if (round.feedback) nextButton.current?.focus();
    else input.current?.focus();
  }, [round?.prompt, round?.feedback, visible]);

  function start() {
    const { direction, category } = latest.current;
    const next = shuffledDeck(translationExercises({ direction, category }), Math.random);
    nextExercise.current = next;
    setResult(undefined);
    setAnswer('');
    setRound({ prompt: next(), result: { direction, category, total: 0, matched: 0, selfAccepted: 0, skipped: 0 } });
  }

  function advance(outcome: Outcome) {
    if (!round?.feedback || !nextExercise.current) return;
    setAnswer('');
    setRound({ prompt: nextExercise.current(), result: record(round.result, outcome) });
  }

  function finish() {
    if (!round || locked) return;
    const summary = record(round.result, round.feedback);
    setRound(undefined);
    if (!summary.total) return;
    setResult(summary);
    persist({ ...latest.current, lastResult: summary });
  }

  function check() {
    if (!round || round.feedback || !answer.trim()) return;
    setRound({ ...round, feedback: matchesTranslation(answer, round.prompt.answers) ? 'matched' : 'review' });
  }

  const feedback = round?.feedback;
  const language = settings.direction === 'ruEn' ? 'English' : 'Russian';
  return <PracticeLayout name="Translation exercise" settingsName="Translation settings" input={input} settings={<>
    <fieldset className="typing-options" disabled={locked || Boolean(round)}>
      <legend>Languages</legend>
      <select className="typing-duration translation-direction" aria-label="Translation direction"
        data-help="Choose which language you read and which language you translate into."
        value={settings.direction} onChange={event => configure({ direction: event.currentTarget.value as TranslationDirection })}>
        {Object.entries(translationDirections).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </fieldset>
    <fieldset className="typing-options" disabled={locked || Boolean(round)}>
      <legend>Content</legend>
      {Object.entries(translationCategories).map(([key, label]) => <label key={key}>
        <input type="radio" name={categoryName} checked={settings.category === key} onChange={() => configure({ category: key as TranslationCategory })} />
        {label}
      </label>)}
    </fieldset>
    {saveFailed && <div className="typing-toolbar"><p role="alert">Translation Trainer could not save to this project.</p>
      <button type="button" onClick={() => persist(latest.current)} disabled={locked}>Retry save</button>
    </div>}
  </>}>
    <div className="typing-exercise translation-exercise">
      <div className="typing-toolbar typing-status">
        <p className="typing-session-status">{translationDirections[settings.direction]} · {translationCategories[settings.category]}</p>
        {round && <span className="translation-progress">Exercise {round.result.total + 1}</span>}
      </div>
      {round ? <>
        <div className="typing-surface translation-prompt"><p lang={round.prompt.sourceLanguage}>{round.prompt.source}</p></div>
        <form className="translation-response" onSubmit={event => { event.preventDefault(); check(); }}>
          {feedback !== 'skipped' && <textarea ref={input} aria-label="Your translation" lang={round.prompt.targetLanguage} rows={2}
            placeholder={'Translate into ' + language} value={answer} maxLength={1024} readOnly={Boolean(feedback)} spellCheck={false}
            autoComplete="off" onChange={event => setAnswer(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              check();
            }} />}
          {feedback ? <section className="typing-result translation-feedback" aria-label="Translation feedback" aria-live="polite">
            <h3>{feedback === 'matched' ? 'Matches a reference' : feedback === 'skipped' ? 'Skipped' : 'Compare your translation'}</h3>
            <p>Reference translations</p>
            <ul lang={round.prompt.targetLanguage}>{round.prompt.answers.map(reference => <li key={reference}>{reference}</li>)}</ul>
          </section> : null}
          <div className="typing-toolbar typing-actions">
            {feedback ? <>
              <button type="button" ref={nextButton} className="primary" onClick={() => advance(feedback)}>Next</button>
              {feedback === 'review' && <button type="button" onClick={() => advance('selfAccepted')}
                data-help="Count your answer as a valid alternative after comparing it with the references.">Accept my translation</button>}
            </> : <>
              <button type="submit" className="primary" disabled={!answer.trim()}>Check translation</button>
              <button type="button" onClick={() => setRound({ ...round, feedback: 'skipped' })}>Skip</button>
            </>}
            <button type="button" onClick={finish} disabled={locked}>Finish</button>
          </div>
        </form>
      </> : <>
        {result && <TranslationSummary result={result} latest={false} />}
        <div className="typing-toolbar typing-actions">
          <button type="button" className="primary" onClick={start} disabled={locked}>{result ? 'Practice again' : 'Start practice'}</button>
        </div>
      </>}
    </div>
    {!round && !result && settings.lastResult &&
      <details className="typing-last"><summary>Last result</summary><TranslationSummary result={settings.lastResult} latest /></details>}
  </PracticeLayout>;
}

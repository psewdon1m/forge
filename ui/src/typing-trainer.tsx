import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import corpus from './typing-corpus.json';
import { customTextLimit, maxPracticeMinutes, normalizeTypingText, suggestedCategories, suggestionSource, typingCases, typingCategories,
  typingLanguages, typingMetrics, TypingRun, type TypingDocument, type TypingResult } from './typing-training';
import './typing-trainer.css';

const categoryLabels = {
  letters: 'Letters', words: 'Words', phrases: 'Phrases', sentences: 'Sentences with punctuation',
  punctuation: 'Punctuation marks', digits: 'Digits', symbols: 'Special symbols',
};
const languages = { ru: 'Russian', en: 'English' };
const cases = { lower: 'Lowercase', upper: 'Uppercase' };
const printable = (value: string) => ({ ' ': 'Space', '\n': 'Enter', '\t': 'Tab' })[value] ?? value;
const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter(value => value !== item) : [...items, item];

function MetricList({ result }: { result: TypingResult }) {
  const { wpm, cpm, accuracy } = typingMetrics(result);
  return <dl className="typing-metrics">
    <div><dt>Words / min</dt><dd>{wpm}</dd></div>
    <div><dt>Characters / min</dt><dd>{cpm}</dd></div>
    <div><dt>Accuracy</dt><dd>{accuracy}%</dd></div>
  </dl>;
}

export function TypingTrainerCard({ result }: { result?: TypingResult }) {
  return <div className="typing-card">{result ? <MetricList result={result} /> : <p>Open to practice typing.</p>}</div>;
}

function Results({ result, latest }: { result: TypingResult; latest: boolean }) {
  return <section className="typing-result" aria-label={latest ? 'Last result' : 'Exercise result'}>
    <h2>{latest ? 'Last result' : 'Exercise complete'}</h2>
    <MetricList result={result} />
    <h3>Most frequent errors</h3>
    {result.errors.length ? <ul>{result.errors.map(error => <li key={JSON.stringify([error.expected, error.entered])}>
      <kbd>{printable(error.expected)}</kbd> → <kbd>{printable(error.entered)}</kbd> <span>×{error.count}</span>
    </li>)}</ul> : <p>None</p>}
  </section>;
}

function useTypingSound() {
  const audio = useRef<{ context: AudioContext; sample: AudioBuffer }>(undefined);
  useEffect(() => () => { void audio.current?.context.close().catch(() => {}); }, []);
  function enable() {
    try {
      if (!audio.current) {
        const context = new AudioContext();
        const sample = context.createBuffer(1, Math.ceil(context.sampleRate * .033), context.sampleRate);
        const data = sample.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
          const time = i / context.sampleRate;
          data[i] = ((Math.random() * 2 - 1) * .55 + Math.sin(time * 1900) * .45) * Math.exp(-time * 201);
        }
        audio.current = { context, sample };
      }
      void audio.current.context.resume().catch(() => {});
    } catch { /* Training works when audio output is unavailable. */ }
  }
  function tap(erase = false) {
    const device = audio.current;
    if (!device || device.context.state !== 'running') return;
    const source = device.context.createBufferSource();
    const gain = device.context.createGain();
    source.buffer = device.sample;
    source.playbackRate.value = (erase ? .82 : 1) + Math.random() * .1;
    gain.gain.value = .12;
    source.connect(gain).connect(device.context.destination);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
  }
  return { enable, tap };
}

type Phase = 'ready' | 'typing' | 'paused' | 'result';

function makeExercise(document: TypingDocument, draft: string) {
  if (document.mode === 'custom') {
    const text = normalizeTypingText(draft);
    return text.trim() ? new TypingRun(text) : undefined;
  }
  const source = suggestionSource(document, corpus);
  return source ? new TypingRun(source, document.durationMinutes === undefined ? undefined : document.durationMinutes * 60_000) : undefined;
}

const wideGlyph = /\p{Extended_Pictographic}|\p{Ideographic}|\p{Script=Hangul}/u;
function TypingRibbon({ exercise }: { exercise?: TypingRun }) {
  const cursor = exercise?.cursor ?? 0;
  let column = 0;
  let origin = 0;
  const glyphs = exercise?.ribbon.map(glyph => {
    const width = wideGlyph.test(glyph.expected) ? 2 : 1;
    const cell = { ...glyph, column, width };
    column += width;
    if (glyph.index < cursor) origin = column;
    return cell;
  });
  return <div className="typing-target" aria-hidden="true" data-testid="typing-target" data-cursor={cursor}>
    {glyphs?.map(({ index, expected, state, column, width }) => <span key={index} data-index={index} data-state={state}
      style={{ '--glyph-column': column - origin, '--glyph-width': width } as CSSProperties}>
      {expected === '\n' ? '↵' : expected === '\t' ? '⇥' : expected}
    </span>)}
  </div>;
}

export function TypingTrainer({ initial, visible, locked, onSave }: {
  initial: TypingDocument; visible: boolean; locked: boolean; onSave: (document: TypingDocument) => Promise<boolean>;
}) {
  const [settings, setSettings] = useState(initial);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const sidebarId = useId();
  const latest = useRef(initial);
  const [draft, setDraft] = useState(initial.customText);
  const [minutes, setMinutes] = useState(String(initial.durationMinutes ?? 1));
  const [exercise, setExercise] = useState(() => makeExercise(initial, initial.customText));
  const [phase, setPhase] = useState<Phase>('ready');
  const [ribbonVersion, resetRibbon] = useState(0);
  const [, redraw] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const saveNumber = useRef(0);
  const [sessionResult, setSessionResult] = useState<TypingResult>();
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const focusPractice = useRef(false);
  const customId = useId();
  const sourceName = useId();
  const { enable, tap } = useTypingSound();

  function persist(next: TypingDocument) {
    latest.current = next;
    setSettings(next);
    const number = ++saveNumber.current;
    setSaveFailed(false);
    void onSave(next).then(saved => {
      if (number === saveNumber.current) setSaveFailed(!saved);
    });
  }
  const patch = (change: Partial<TypingDocument>) => persist({ ...latest.current, ...change });

  function prepare(next: TypingDocument, text: string, focus = false) {
    focusPractice.current = focus;
    composing.current = false;
    setExercise(makeExercise(next, text));
    resetRibbon(version => version + 1);
    setSessionResult(undefined);
    setPhase('ready');
  }

  function configure(change: Partial<TypingDocument>) {
    const next = { ...latest.current, ...change };
    persist(next);
    prepare(next, draft);
  }

  function saveText() {
    const customText = normalizeTypingText(draft);
    if (customText !== latest.current.customText && !locked) patch({ customText });
  }

  function applyMinutes() {
    const value = Number(minutes);
    const previous = latest.current.durationMinutes;
    if (previous === undefined) return;
    if (!Number.isInteger(value) || value < 1 || value > maxPracticeMinutes) {
      setMinutes(String(previous));
    } else if (value !== previous) {
      configure({ durationMinutes: value });
    }
  }

  function setTimed(timed: boolean) {
    if (!timed) {
      configure({ durationMinutes: undefined });
      return;
    }
    const value = Number(minutes);
    const durationMinutes = Number.isInteger(value) && value >= 1 && value <= maxPracticeMinutes ? value : 1;
    setMinutes(String(durationMinutes));
    configure({ durationMinutes });
  }

  function finish(now: number) {
    if (!exercise?.hasInput || phase === 'result') return;
    exercise.pause(now);
    const result = exercise.result(now);
    setSessionResult(result);
    setPhase('result');
    if (!locked) patch({ lastResult: result });
  }

  function pause() {
    if (!exercise || phase !== 'typing') return;
    const now = performance.now();
    if (exercise.remaining(now) === 0) {
      finish(now);
      return;
    }
    exercise.pause(now);
    setPhase('paused');
  }

  const pauseFromWindow = useEffectEvent(pause);
  const tick = useEffectEvent(() => {
    const now = performance.now();
    if (exercise?.remaining(now) === 0) finish(now);
    else redraw(value => value + 1);
  });

  useEffect(() => {
    if (!visible) pauseFromWindow();
  }, [visible]);

  useEffect(() => {
    if (phase !== 'typing') return;
    const onBlur = () => pauseFromWindow();
    const onVisibility = () => { if (document.hidden) pauseFromWindow(); };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(tick, 100);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [phase]);

  useLayoutEffect(() => {
    if ((phase === 'ready' || phase === 'typing') && focusPractice.current) {
      focusPractice.current = false;
      input.current?.focus();
    }
  }, [phase, exercise]);

  function start() {
    if (!exercise || locked) return;
    if (settings.sound) enable();
    input.current?.focus();
  }

  function resume() {
    if (settings.sound) enable();
    exercise?.resume(performance.now());
    focusPractice.current = true;
    setPhase('typing');
  }

  function receive(value: string) {
    if (!exercise || phase === 'paused' || phase === 'result') return;
    const now = performance.now();
    if (exercise.remaining(now) === 0) {
      finish(now);
      return;
    }
    if (!exercise.enter(value, now)) return;
    if (settings.sound) tap();
    if (exercise.complete) finish(now);
    else {
      setPhase('typing');
      redraw(version => version + 1);
    }
  }

  const block = exercise?.current;
  const now = performance.now();
  const remaining = exercise?.remaining(now);
  const seconds = remaining === undefined ? Math.floor((exercise?.elapsed(now) ?? 0) / 1000) : Math.ceil(remaining / 1000);
  const available = suggestedCategories(settings);
  const optionsLocked = locked || phase === 'typing' || phase === 'paused';
  const timed = settings.durationMinutes !== undefined;
  const example = phase === 'ready' && settings.lastResult;
  const heading = settings.mode === 'custom' ? 'Custom text' : timed ? 'Timed practice' : 'Endless practice';

  return <section className="typing-trainer" aria-label="Typing exercise" data-settings-open={sidebarOpen}>
    <button type="button" className="typing-sidebar-toggle" aria-expanded={sidebarOpen} aria-controls={sidebarId}
      aria-label={sidebarOpen ? 'Hide practice settings' : 'Show practice settings'}
      data-help="Show or hide the practice settings. The current exercise stays in place."
      onPointerDown={event => {
        if (event.button === 0 && document.activeElement === input.current) event.preventDefault();
      }}
      onClick={() => setSidebarOpen(open => !open)}>
      {sidebarOpen ? <PanelLeftClose size={15} aria-hidden /> : <PanelLeftOpen size={15} aria-hidden />}
      {sidebarOpen ? 'Practice settings' : 'Show settings'}
    </button>
    <aside className="typing-sidebar" id={sidebarId} hidden={!sidebarOpen} aria-label="Typing settings">
      <fieldset className="typing-options" disabled={optionsLocked}>
        <legend>Text source</legend>
        {(['suggested', 'custom'] as const).map(mode => <label key={mode}>
          <input type="radio" name={sourceName} data-help={mode === 'suggested' ? 'Generate practice text from the chosen categories, languages and letter case.' : 'Practice your own passage. The text is saved to this node.'} checked={settings.mode === mode} onChange={() => configure({ mode })} />
          {mode === 'suggested' ? 'Suggested text' : 'Custom text'}
        </label>)}
      </fieldset>
      {settings.mode === 'suggested' ? <>
        <fieldset className="typing-options" disabled={optionsLocked}>
          <legend>Duration</legend>
          <label>Mode
            <select className="typing-duration" aria-label="Practice duration" data-help="Timed practice counts active typing time. Endless continues until you finish it." value={timed ? 'timed' : 'endless'}
              onChange={event => setTimed(event.currentTarget.value === 'timed')}
              onKeyDown={event => {
                if (event.key === 'Escape' && event.currentTarget.matches(':open')) event.stopPropagation();
              }}>
              <option value="endless">Endless</option>
              <option value="timed">Timed</option>
            </select>
          </label>
          {timed && <label>Minutes
            <input className="typing-minutes" data-help="Enter a limit from 1 to 60 minutes and press Enter to apply it." type="number" min={1} max={maxPracticeMinutes} step={1} value={minutes}
              onChange={event => setMinutes(event.currentTarget.value)} onBlur={applyMinutes}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
          </label>}
        </fieldset>
        <fieldset className="typing-options" disabled={optionsLocked}>
          <legend>Content</legend>
          {typingCategories.map(category => <label key={category}><input type="checkbox"
            checked={settings.categories.includes(category)} onChange={() => configure({ categories: toggle(settings.categories, category) })} />
            {categoryLabels[category]}</label>)}
        </fieldset>
        <fieldset className="typing-options typing-inline-options" disabled={optionsLocked}>
          <legend>Languages</legend>
          {typingLanguages.map(language => <label key={language}><input type="checkbox"
            checked={settings.languages.includes(language)} onChange={() => configure({ languages: toggle(settings.languages, language) })} />
            {languages[language]}</label>)}
        </fieldset>
        <fieldset className="typing-options typing-inline-options" disabled={optionsLocked}>
          <legend>Letter case</legend>
          {typingCases.map(letterCase => <label key={letterCase}><input type="checkbox"
            checked={settings.cases.includes(letterCase)} onChange={() => configure({ cases: toggle(settings.cases, letterCase) })} />
            {cases[letterCase]}</label>)}
        </fieldset>
        {available.length !== settings.categories.length && <p role="status">Choose a language and case to include letters, words, phrases or sentences.</p>}
      </> : <div className="typing-custom"><label htmlFor={customId}>Practice text</label>
        <textarea id={customId} rows={6} maxLength={customTextLimit} value={draft} disabled={optionsLocked} spellCheck={false}
          onChange={event => { const value = event.currentTarget.value; setDraft(value); prepare(latest.current, value); }}
          onBlur={saveText} onKeyDown={event => { if (event.key === 'Escape') saveText(); }} />
      </div>}
      <label className="typing-sound"><input type="checkbox" data-help="Play a sound for typing attempts in this exercise." checked={settings.sound} disabled={locked}
        onChange={event => { if (event.currentTarget.checked) enable(); patch({ sound: event.currentTarget.checked }); }} />Key sounds</label>
      {saveFailed && <div className="typing-toolbar"><p role="alert">Typing Trainer could not save to this project.</p>
        <button type="button" onClick={() => persist(latest.current)} disabled={locked}>Retry save</button></div>}
    </aside>

    <div className="typing-stage">
      <div className="typing-exercise" onBlur={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) pause();
      }}>
        <div className="typing-toolbar typing-status">
          <p className="typing-session-status">{phase === 'paused' ? 'Paused' : heading}</p>
          <time aria-label={remaining === undefined ? 'Active elapsed time' : 'Time remaining'}>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </time>
        </div>
        <div className="typing-surface" data-ready={phase === 'ready'} data-paused={phase === 'paused' || undefined}>
          <TypingRibbon key={ribbonVersion} exercise={exercise} />
          {!block && <p className="typing-empty">{settings.mode === 'custom' ? 'Add practice text on the left.' : 'Choose content on the left.'}</p>}
          <textarea className="typing-input" aria-label="Type the practice text" aria-description={block?.target.join('')}
            disabled={!exercise || phase === 'paused' || phase === 'result'} ref={input} spellCheck={false} autoComplete="off" autoCapitalize="off"
            onFocus={() => { if (settings.sound) enable(); }} onDrop={event => event.preventDefault()} onPaste={event => event.preventDefault()}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={event => {
              composing.current = false;
              const value = event.currentTarget.value || event.data;
              event.currentTarget.value = '';
              receive(value);
            }}
            onInput={event => {
              if (composing.current || (event.nativeEvent as InputEvent).isComposing) return;
              const value = event.currentTarget.value;
              event.currentTarget.value = '';
              receive(value);
            }}
            onKeyDown={event => {
              if (event.key === 'Tab' && (event.shiftKey || block?.target[block.entered.length] !== '\t')) return;
              if (event.key === 'Escape' && phase !== 'typing') return;
              event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                pause();
              } else if (event.key === 'Backspace') {
                event.preventDefault();
                if (exercise?.backspace()) {
                  if (settings.sound) tap(true);
                  redraw(value => value + 1);
                }
              } else if (event.key === 'Tab') {
                event.preventDefault();
                receive('\t');
              }
            }} />
        </div>
        {phase === 'ready' && <div className="typing-toolbar typing-actions">
          <button type="button" className="primary" disabled={!exercise || locked} onClick={start}>Start typing</button>
        </div>}
        {(phase === 'typing' || phase === 'paused') && <>
          {block && block.entered.length === block.target.length &&
            <p role="status">Use Backspace to correct the last character, or choose Finish.</p>}
          <div className="typing-toolbar typing-actions">
            {phase === 'paused' ? <button type="button" className="primary" onClick={resume}>Resume</button>
              : <button type="button" onClick={pause}>Pause</button>}
            <button type="button" onClick={() => finish(performance.now())}>Finish</button>
          </div>
        </>}
        {phase === 'result' && sessionResult && <>
          <Results result={sessionResult} latest={false} />
          <div className="typing-toolbar typing-actions">
            <button type="button" className="primary" onClick={() => prepare(settings, draft, true)} disabled={locked}>Practice again</button>
          </div>
        </>}
      </div>
      {example && <details className="typing-last"><summary>Last result</summary><Results result={example} latest /></details>}
    </div>
  </section>;
}

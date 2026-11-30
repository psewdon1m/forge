import { useMemo, useState, type KeyboardEvent } from 'react';

const definitions = {
  addObject: { label: 'Add object in Space', keys: ['Tab'] },
  newProject: { label: 'New project', keys: ['Ctrl+Shift+N'] },
  webSearch: { label: 'Web search', keys: ['Ctrl+N'] },
  openProject: { label: 'Open project', keys: ['Ctrl+O'] },
  mergeProject: { label: 'Merge project', keys: ['Ctrl+Shift+O'] },
  saveProject: { label: 'Save project', keys: ['Ctrl+S'] },
  saveCopy: { label: 'Save project as / save version', keys: ['Ctrl+Shift+S'] },
  closeProject: { label: 'Close project', keys: ['Ctrl+F4'] },
  closeAll: { label: 'Close all projects', keys: ['Ctrl+Shift+F4'] },
  projectSettings: { label: 'Project settings', keys: ['Ctrl+D'] },
  undo: { label: 'Undo', keys: ['Ctrl+Z'] },
  redo: { label: 'Redo', keys: ['Ctrl+Shift+Z'] },
  undoAction: { label: 'Undo action', keys: ['Shift+Z'] },
  cut: { label: 'Cut', keys: ['Ctrl+X'] },
  copy: { label: 'Copy', keys: ['Ctrl+C'] },
  paste: { label: 'Paste', keys: ['Ctrl+V', 'Ctrl+Shift+V'] },
  delete: { label: 'Delete', keys: ['Delete', 'Backspace'] },
  fullscreen: { label: 'Full screen', keys: ['F11'] },
} satisfies Record<string, { label: string; keys: string[] }>;

type Action = keyof typeof definitions;
type Overrides = Partial<Record<Action, string>>;
const actions = Object.keys(definitions) as Action[];
const shortcutGroups: { label: string; actions: Action[] }[] = [
  { label: 'Projects', actions: ['newProject', 'openProject', 'mergeProject', 'saveProject', 'saveCopy', 'closeProject', 'closeAll', 'projectSettings'] },
  { label: 'Canvas and window', actions: ['addObject', 'webSearch', 'fullscreen'] },
  { label: 'Editing', actions: ['undo', 'redo', 'undoAction', 'cut', 'copy', 'paste', 'delete'] },
];
const storageKey = 'forge.hotkeys.v1';
const reserved = new Set(['Space', 'Alt+F4', 'Alt+Left', 'Alt+Right', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Alt+Delete', 'Ctrl+Shift+Escape']);
const valid = /^(?:(?:Ctrl|Alt|Shift)\+)*(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Tab|Backspace|Delete|Left|Right|Up|Down|Home|End|PageUp|PageDown|Insert|Space)$/;

function keysFor(action: Action, overrides: Overrides) {
  const custom = overrides[action];
  return custom ? [custom] : definitions[action].keys;
}

function currentOverrides(): Overrides {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const result: Overrides = {};
    for (const action of actions) {
      const chord: unknown = (raw as Record<string, unknown>)[action];
      if (typeof chord === 'string' && valid.test(chord) && !reserved.has(chord)) result[action] = chord;
    }
    return result;
  } catch {
    return {};
  }
}

function chordFor(event: KeyboardEvent) {
  if (event.nativeEvent.isComposing || event.key === 'Dead' || event.getModifierState('AltGraph')) return '';
  const physical = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)?.[1];
  const key = physical ?? (event.key === ' ' ? 'Space' : event.key.replace(/^Arrow/, ''));
  return [(event.ctrlKey || event.metaKey) && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key]
    .filter(Boolean).join('+');
}

export function useHotkeys() {
  const [overrides, setOverrides] = useState(currentOverrides);
  const [notice, setNotice] = useState('');
  const bindings = useMemo(() => {
    const map = new Map<string, Action>();
    for (const action of actions) {
      for (const key of keysFor(action, overrides)) map.set(key, action);
    }
    return map;
  }, [overrides]);

  function store(next: Overrides) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setOverrides(next);
      setNotice('');
      return true;
    } catch {
      setNotice('Could not save shortcuts in this profile.');
      return false;
    }
  }

  function record(action: Action, event: KeyboardEvent) {
    if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return false;
    const chord = chordFor(event);
    if (!valid.test(chord) || reserved.has(chord) || (chord.endsWith('Tab') && (action !== 'addObject' || chord !== 'Tab')) ||
      (/^[A-Z0-9]$/.test(chord) && action !== 'addObject')) {
      setNotice('Choose a supported shortcut. Use Ctrl, Shift or Alt with a letter for application commands.');
      return false;
    }
    const owner = bindings.get(chord);
    if (owner && owner !== action) {
      setNotice(chord + ' is assigned to ' + definitions[owner].label + '.');
      return false;
    }
    return store({ ...overrides, [action]: chord });
  }

  function resetAction(action: Action) {
    for (const chord of definitions[action].keys) {
      const owner = bindings.get(chord);
      if (owner && owner !== action) {
        setNotice(chord + ' is assigned to ' + definitions[owner].label + '. Change that shortcut or reset all shortcuts.');
        return;
      }
    }
    const next = { ...overrides };
    delete next[action];
    store(next);
  }

  return {
    rows: actions.map(action => ({ action, label: definitions[action].label, keys: keysFor(action, overrides), customized: Boolean(overrides[action]) })),
    label: (action: Action) => keysFor(action, overrides)[0],
    match: (event: KeyboardEvent) => bindings.get(chordFor(event)),
    record, resetAction, reset: () => store({}), notice, changeNotice: setNotice,
  };
}

export function HotkeySettings({ hotkeys }: { hotkeys: ReturnType<typeof useHotkeys> }) {
  const [recording, setRecording] = useState<Action>();
  return <section className="panel hotkey-settings" aria-labelledby="hotkeys-title">
    <div className="settings-shortcut-heading">
      <h2 id="hotkeys-title">Keyboard shortcuts</h2>
      <button type="button" disabled={!hotkeys.rows.some(row => row.customized)}
        onClick={() => { setRecording(undefined); hotkeys.reset(); }}>Reset shortcuts</button>
    </div>
    {hotkeys.notice && <p className="settings-feedback" role="alert">{hotkeys.notice}</p>}
    {shortcutGroups.map(group => <div className="hotkey-list" key={group.label}>
      <h3>{group.label}</h3>
      {hotkeys.rows.filter(row => group.actions.includes(row.action)).map(({ action, label, keys, customized }) => <div className="hotkey-setting" key={action}>
        <span>{label}</span>
        <kbd>{keys.join(' / ')}</kbd>
        <button type="button" aria-label={(recording === action ? 'Set shortcut for ' : 'Change shortcut for ') + label}
          onClick={() => { setRecording(recording === action ? undefined : action); hotkeys.changeNotice(''); }}
          onKeyDown={event => {
            if (recording !== action) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape' || hotkeys.record(action, event)) setRecording(undefined);
          }}
          onBlur={() => setRecording(current => current === action ? undefined : current)}>
          {recording === action ? 'Press a key…' : 'Change'}
        </button>
        {customized && <button type="button" aria-label={'Reset shortcut for ' + label} onClick={() => hotkeys.resetAction(action)}>Reset</button>}
      </div>)}
    </div>)}
  </section>;
}

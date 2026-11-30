import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { DesktopPreferences, HardwareAcceleration, Preferences, PreferencesPatch, SettingsState } from './project-api';
import { setScopeAcceleration } from './scope-gpu';

export const defaultDesktopPreferences: DesktopPreferences = {
  startup: 'home', gridStep: 16, minimap: true, resourceIndicators: true,
  previewQuality: 'balanced', playbackVolume: 100, loopMedia: true,
};
export const DesktopPreferencesContext = createContext(defaultDesktopPreferences);

export function useDesktopPreferences() {
  return useContext(DesktopPreferencesContext);
}

function mergePreferences(value: Preferences, patch: PreferencesPatch): Preferences {
  return { snapToGrid: patch.snapToGrid ?? value.snapToGrid, desktop: { ...value.desktop, ...patch.desktop } };
}

export function useSettings() {
  const api = window.forge?.project;
  const [state, setState] = useState<SettingsState>();
  const [busy, setBusy] = useState(Boolean(api));
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<Preferences>({ snapToGrid: true, desktop: defaultDesktopPreferences });
  const [draft, setDraft] = useState<PreferencesPatch>();
  const pending = useRef(false);

  const adopt = useCallback((value: SettingsState) => {
    setState(current => !current || value.revision >= current.revision ? value : current);
    setMessage('');
  }, []);

  const refresh = useCallback(async () => {
    if (!api || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const reply = await api.readSettings();
      if (reply.ok) adopt(reply.value);
      else setMessage(reply.error.message);
    } catch {
      setMessage('Could not load application settings.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [adopt, api]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function update(patch: PreferencesPatch) {
    if (!api) {
      setPreview(value => mergePreferences(value, patch));
      return;
    }
    if (!state || pending.current) return;
    pending.current = true;
    setBusy(true);
    setDraft(patch);
    setMessage('');
    try {
      const reply = await api.saveSettings({ baseRevision: state.revision, preferences: patch });
      if (reply.ok) adopt(reply.value);
      else {
        if (reply.error.code === 'SETTINGS_CHANGED') {
          const latest = await api.readSettings();
          if (latest.ok) adopt(latest.value);
        }
        setMessage(reply.error.message);
      }
    } catch {
      setMessage('Could not confirm the settings change.');
    } finally {
      pending.current = false;
      setBusy(false);
      setDraft(undefined);
    }
  }

  const saved = state?.preferences ?? preview;
  const preferences = draft ? mergePreferences(saved, draft) : saved;
  return {
    preferences, loaded: !api || Boolean(state), snap: preferences.snapToGrid,
    canToggle: !api || Boolean(state) && !busy, toggleSnap: () => update({ snapToGrid: !preferences.snapToGrid }),
    update, message, refresh, adopt, busy,
  };
}

export function useHardwareAcceleration() {
  const api = window.forge?.project;
  const [value, setValue] = useState<HardwareAcceleration>();
  const [draft, setDraft] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function apply(state: HardwareAcceleration) {
    setScopeAcceleration(state.enabled);
    setValue(state);
    setError('');
  }

  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.readHardwareAcceleration().then(reply => {
      if (!current) return;
      if (reply.ok) apply(reply.value);
      else setError(reply.error.message);
    }).catch(() => { if (current) setError('Could not read the hardware acceleration setting.'); });
    return () => { current = false; };
  }, [api]);

  async function update(enabled: boolean) {
    if (!api || busy) return;
    setBusy(true);
    setDraft(enabled);
    try {
      const reply = await api.saveHardwareAcceleration(enabled);
      if (reply.ok) apply(reply.value);
      else setError(reply.error.message);
    } catch {
      setError('Could not save the hardware acceleration setting.');
    } finally {
      setDraft(undefined);
      setBusy(false);
    }
  }
  return { value, enabled: draft ?? value?.enabled, busy, error, update };
}

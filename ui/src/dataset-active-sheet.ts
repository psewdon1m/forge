import { useCallback, useSyncExternalStore } from 'react';
import type { DatasetWorkbook } from './project-api';

const selectedSheets = new Map<string, string | undefined>();
const listeners = new Map<string, Set<() => void>>();

export function useDatasetActiveSheet(projectId: string, nodeId: string, workbook: DatasetWorkbook, editableSheetCount: number) {
  const key = `forge.dataset-sheet:${projectId}:${nodeId}`;
  const subscribe = useCallback((listener: () => void) => {
    const group = listeners.get(key) ?? new Set<() => void>();
    group.add(listener);
    listeners.set(key, group);
    return () => {
      group.delete(listener);
      if (!group.size) listeners.delete(key);
    };
  }, [key]);
  const read = useCallback(() => {
    if (selectedSheets.has(key)) return selectedSheets.get(key);
    try { return localStorage.getItem(key) ?? undefined; }
    catch { return undefined; }
  }, [key]);
  const select = useCallback((name?: string) => {
    selectedSheets.set(key, name);
    try {
      if (name === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, name);
    } catch {
      // The live selection is still shared when storage is unavailable.
    }
    listeners.get(key)?.forEach(listener => listener());
  }, [key]);

  const name = useSyncExternalStore(subscribe, read);
  const preferred = workbook.sheets.findIndex(sheet => sheet.name === name);
  const first = workbook.sheets[0];
  const index = preferred >= 0 ? preferred : editableSheetCount === 1 && workbook.sheets.length > 1 && first && !first.columns.length
    && !first.widths && !first.heights ? 1 : 0;
  return { index, sheet: workbook.sheets.at(index), select };
}

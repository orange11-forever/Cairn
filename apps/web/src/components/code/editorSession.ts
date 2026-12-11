import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { FileDocument } from '../../api/workspace.ts';

export interface EditorDraft {
  id: string;
  document: Omit<FileDocument, 'revision'> & { revision: string | null };
  content: string;
  savedRevision?: string;
}
interface ProjectEditors { tabs: EditorDraft[]; active: string | null; events: string[] }
const empty: ProjectEditors = { tabs: [], active: null, events: [] };
const stores = new WeakMap<AbortSignal, ReturnType<typeof createStore>>();
function createStore(signal: AbortSignal) {
  let projects = new Map<string, ProjectEditors>();
  const listeners = new Set<() => void>();
  let activeRefs = 0;
  let attached = false;
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if ([...projects.values()].some(project => project.tabs.some(isDirty))) event.preventDefault();
  };
  const clear = () => {
    projects = new Map();
    detach();
    listeners.forEach(listener => listener());
  };
  const detach = () => {
    if (!attached) return;
    attached = false;
    window.removeEventListener('beforeunload', beforeUnload);
    signal.removeEventListener('abort', clear);
  };
  const attach = () => {
    if (signal.aborted) {
      projects = new Map();
      return;
    }
    if (attached) return;
    attached = true;
    window.addEventListener('beforeunload', beforeUnload);
    signal.addEventListener('abort', clear, { once: true });
  };
  return {
    retain() {
      activeRefs += 1;
      attach();
      return () => {
        activeRefs = Math.max(0, activeRefs - 1);
        if (activeRefs === 0) detach();
      };
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get(projectId: string) { return signal.aborted ? empty : (projects.get(projectId) ?? empty); },
    isDirty(projectId: string) { return !signal.aborted && (projects.get(projectId) ?? empty).tabs.some(isDirty); },
    update(projectId: string, apply: (value: ProjectEditors) => ProjectEditors) {
      if (signal.aborted) return;
      projects.set(projectId, apply(projects.get(projectId) ?? empty));
      listeners.forEach(listener => listener());
    },
  };
}
function getStore(signal: AbortSignal) {
  let store = stores.get(signal);
  if (!store) { store = createStore(signal); stores.set(signal, store); }
  return store;
}
export function isDirty(draft: EditorDraft) { return draft.document.revision === null || draft.content !== draft.document.content; }
export function useEditorDirty(signal: AbortSignal, projectId: string) {
  const store = getStore(signal);
  useEffect(() => store.retain(), [store]);
  return useSyncExternalStore(store.subscribe, () => store.isDirty(projectId));
}
export function useEditorSession(signal: AbortSignal, projectId: string) {
  const store = getStore(signal);
  useEffect(() => store.retain(), [store]);
  const snapshot = useSyncExternalStore(store.subscribe, () => store.get(projectId));
  const update = useCallback(
    (apply: (value: ProjectEditors) => ProjectEditors) => store.update(projectId, apply),
    [store, projectId],
  );
  return { ...snapshot, update };
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  GitCompareArrows,
  RefreshCw,
  Save,
  Settings2,
  X,
} from "lucide-react";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import {
  fetchFileDiff,
  fetchFileTree,
  fetchWorkspaceChanges,
  readWorkspaceFile,
  saveWorkspaceFile,
  type FileDocument,
} from "../../api/workspace.ts";
import { useSession } from "../../session/SessionContext.tsx";
import { ResizeHandle } from "../ResizeHandle.tsx";
import type { AgentComparison } from "./CodingPanel.tsx";
import { isDirty, useEditorSession, type EditorDraft } from "./editorSession.ts";

const loadMonacoEditor = () => import("./MonacoEditor.tsx");
const MonacoEditor = lazy(loadMonacoEditor);

type Comparison = {
  kind: "git" | "conflict" | "agent";
  path: string;
  original: string;
  modified: string;
  draftId?: string;
  disk?: FileDocument;
  label?: string;
};

interface FileTreeFolder {
  name: string;
  prefix: string;
  folders: FileTreeFolder[];
  files: string[];
}

const EMPTY_PATHS: readonly string[] = [];

function buildTree(paths: readonly string[], prefix = ""): FileTreeFolder {
  const groups = new Map<string, string[]>();
  const files: string[] = [];
  for (const path of paths) {
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      files.push(path);
    } else {
      const name = rest.slice(0, slash);
      let children = groups.get(name);
      if (children === undefined) {
        children = [];
        groups.set(name, children);
      }
      children.push(path);
    }
  }
  const folders: FileTreeFolder[] = [];
  for (const [name, children] of groups) {
    folders.push(buildTree(children, `${prefix}${name}/`));
  }
  return {
    name: prefix === "" ? "" : (prefix.slice(0, -1).split("/").pop() ?? ""),
    prefix,
    folders,
    files,
  };
}

const FileTree = memo(function FileTree({
  node,
  selected,
  open,
}: {
  node: FileTreeFolder;
  selected?: string;
  open: (path: string) => void;
}) {
  return (
    <ul className="code-tree">
      {node.folders.map(folder => (
        <li key={folder.name}>
          <details open={node.prefix === ""}>
            <summary>
              <ChevronRight size={12} aria-hidden="true" />
              <Folder size={14} aria-hidden="true" />
              {folder.name}
            </summary>
            <FileTree
              node={folder}
              selected={selected?.startsWith(folder.prefix) ? selected : undefined}
              open={open}
            />
          </details>
        </li>
      ))}
      {node.files.map(path => (
        <li key={path}>
          <button
            type="button"
            className={selected === path ? "is-selected" : ""}
            title={path}
            onClick={() => open(path)}
          >
            <FileCode2 size={14} aria-hidden="true" />
            <span>{path.slice(node.prefix.length)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
});

export function RepositoryEditorPanel({
  projectId,
  localPath,
  onConnection,
  locked = false,
  agentComparison,
  refreshVersion,
}: {
  projectId: string;
  localPath: string;
  onConnection: () => void;
  locked?: boolean;
  agentComparison?: AgentComparison | null;
  refreshVersion?: string | null;
}) {
  const { session, reportSessionError } = useSession();
  const reportSessionErrorRef = useRef(reportSessionError);
  reportSessionErrorRef.current = reportSessionError;
  const state = useEditorSession(session!.signal, projectId);
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");
  const [newPath, setNewPath] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [sidebar, setSidebar] = useState<"files" | "changes">("files");
  const [closeId, setCloseId] = useState<string | null>(null);
  const layout = useRef<HTMLDivElement>(null);
  const explorer = useRef<HTMLElement>(null);
  const [explorerWidth, setExplorerWidth] = useState<number | null>(null);
  const writable = session!.identity.membership.role !== "viewer" && !locked;

  // Warm the ~1 MB editor chunk while the user browses the tree, so the first file opens without a long wait.
  useEffect(() => {
    // Prefetch only: a failure here is reported by the Suspense load when a file is actually opened.
    const handle = window.setTimeout(() => {
      loadMonacoEditor().catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(handle);
  }, []);

  useEffect(() => {
    if (agentComparison) {
      setComparison({
        kind: "agent",
        path: agentComparison.path,
        original: agentComparison.before,
        modified: agentComparison.after,
        label: agentComparison.label,
      });
    }
  }, [agentComparison]);

  useEffect(() => {
    if (!refreshVersion) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session!.signal]);
    const clean = state.tabs.filter(item => !isDirty(item));
    void Promise.all(
      clean.map(async item => {
        try {
          const document = await readWorkspaceFile(projectId, item.document.path, signal);
          if (signal.aborted) return;
          state.update(current => ({
            ...current,
            tabs: current.tabs.map(tab =>
              tab.id === item.id &&
              !isDirty(tab) &&
              tab.document.revision === item.document.revision &&
              document.workspaceId === tab.document.workspaceId
                ? { ...tab, document, content: document.content, savedRevision: undefined }
                : tab,
            ),
          }));
        } catch (failure) {
          if (!signal.aborted) {
            reportSessionErrorRef.current(failure, signal);
            setError(
              failure instanceof Error
                ? failure.message
                : "运行结束后读取文件失败，请刷新文件",
            );
          }
        }
      }),
    );
    return () => controller.abort();
    // Refresh once per completed run; preserve edits made while requests are in flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshVersion, projectId, session]);

  const combine = (signal: AbortSignal) => AbortSignal.any([signal, session!.signal]);
  const tree = useQuery({
    queryKey: ["editor-tree", session!.generation, projectId, localPath],
    retry: false,
    queryFn: ({ signal }) => fetchFileTree(projectId, combine(signal)),
  });
  const changes = useQuery({
    queryKey: ["editor-changes", session!.generation, projectId, localPath],
    retry: false,
    queryFn: ({ signal }) => fetchWorkspaceChanges(projectId, combine(signal)),
  });

  const draft = state.tabs.find(item => item.id === state.active);
  const stale = Boolean(
    draft && tree.data && draft.document.workspaceId !== tree.data.workspaceId,
  );
  const log = (message: string) =>
    state.update(current => ({
      ...current,
      events: [`${new Date().toLocaleTimeString("zh-CN")}  ${message}`, ...current.events].slice(
        0,
        40,
      ),
    }));

  async function action(run: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError(null);
    setCloseId(null);
    try {
      await run();
    } catch (failure) {
      if (!session!.signal.aborted) {
        reportSessionError(failure, session!.signal);
        const message = failure instanceof Error ? failure.message : "操作失败";
        setError(message);
        log(message);
      }
    } finally {
      setPending(false);
    }
  }

  const select = (id: string) => {
    state.update(current => ({ ...current, active: id }));
    setComparison(null);
    setError(null);
    setCloseId(null);
  };

  function opened(document: EditorDraft["document"]) {
    const id = `${document.workspaceId}:${document.path}`;
    state.update(current => ({
      ...current,
      active: id,
      tabs: current.tabs.some(item => item.id === id)
        ? current.tabs
        : [...current.tabs, { id, document, content: document.content }],
    }));
    setComparison(null);
  }

  function open(path: string) {
    if (pending) return;
    const existing = state.tabs.find(
      item => item.document.workspaceId === tree.data?.workspaceId && item.document.path === path,
    );
    if (existing) {
      select(existing.id);
      return;
    }
    void action(async () => {
      opened(await readWorkspaceFile(projectId, path, session!.signal));
    });
  }

  function create() {
    if (!newPath?.trim() || !tree.data) return;
    const path = newPath.trim();
    if (tree.data.paths.includes(path)) {
      setError("同名文件已存在，请从文件树打开。");
      return;
    }
    opened({ path, workspaceId: tree.data.workspaceId, content: "", revision: null });
    setNewPath(null);
  }

  async function refresh() {
    setComparison(null);
    await Promise.all([tree.refetch(), changes.refetch()]);
  }

  function save() {
    if (!draft || !writable || stale || !tree.data || pending || !isDirty(draft)) return;
    const current = draft;
    void action(async () => {
      const document = await saveWorkspaceFile(
        projectId,
        {
          workspaceId: current.document.workspaceId,
          path: current.document.path,
          revision: current.document.revision,
          content: current.content,
        },
        session!.identity.csrfToken,
        session!.signal,
      );
      state.update(value => ({
        ...value,
        tabs: value.tabs.map(item =>
          item.id === current.id ? { ...item, document, savedRevision: document.revision } : item,
        ),
      }));
      log(`已手动保存 ${document.path}`);
      await Promise.all([
        tree.refetch(),
        changes.refetch(),
        queryClient.invalidateQueries({
          queryKey: ["code-sources", session!.generation, projectId],
        }),
      ]);
    });
  }

  function showDiff(path: string) {
    void action(async () => {
      const diff = await fetchFileDiff(projectId, path, session!.signal);
      const current = state.tabs.find(
        item => item.document.workspaceId === diff.workspaceId && item.document.path === path,
      );
      setComparison({
        kind: "git",
        path,
        original: diff.original,
        modified: current?.content ?? diff.modified,
        draftId: current?.id,
      });
    });
  }

  function compareDisk() {
    if (!draft || stale) return;
    const current = draft;
    void action(async () => {
      const disk = await readWorkspaceFile(projectId, current.document.path, session!.signal);
      if (disk.workspaceId !== current.document.workspaceId) {
        throw new Error("仓库或分支已变化，请刷新文件树；原草稿已保留。");
      }
      setComparison({
        kind: "conflict",
        path: disk.path,
        original: disk.content,
        modified: current.content,
        draftId: current.id,
        disk,
      });
    });
  }

  function acceptBase() {
    if (!comparison?.disk || !comparison.draftId) return;
    const { disk, draftId } = comparison;
    state.update(current => ({
      ...current,
      tabs: current.tabs.map(item => (item.id === draftId ? { ...item, document: disk } : item)),
    }));
    setComparison(null);
    setError(null);
    log(`已核对 ${disk.path} 的磁盘版本，草稿尚未保存`);
  }

  function close(id: string, discard = false) {
    const current = state.tabs.find(item => item.id === id);
    if (current && isDirty(current) && !discard) {
      setCloseId(id);
      return;
    }
    state.update(value => {
      const tabs = value.tabs.filter(item => item.id !== id);
      return {
        ...value,
        tabs,
        active: value.active === id ? tabs.at(-1)?.id ?? null : value.active,
      };
    });
    setCloseId(null);
    setComparison(null);
  }

  const openRef = useRef(open);
  openRef.current = open;
  const handleOpen = useCallback((path: string) => {
    openRef.current(path);
  }, []);

  const allPaths = tree.data?.paths ?? EMPTY_PATHS;
  const visiblePaths = useMemo(() => {
    if (!filter) return allPaths;
    const query = filter.toLowerCase();
    return allPaths.filter(path => path.toLowerCase().includes(query));
  }, [allPaths, filter]);
  const fileTree = useMemo(() => buildTree(allPaths), [allPaths]);
  const rootName = localPath.split(/[\\/]/).filter(Boolean).pop() ?? localPath;

  return (
    <div
      className="code-editor-layout"
      ref={layout}
      style={
        {
          "--code-files-width": explorerWidth === null ? undefined : `${explorerWidth}px`,
        } as CSSProperties
      }
    >
      <aside className="code-editor-explorer" aria-label="项目文件" ref={explorer}>
        <div className="code-explorer-heading">
          <span className="code-explorer-root" title={localPath}>
            <Folder size={14} aria-hidden="true" />
            {rootName}
          </span>
          <div>
            <button
              type="button"
              aria-label="新建文件"
              title="新建文件"
              disabled={!writable || !tree.data || pending}
              onClick={() => setNewPath("")}
            >
              <FilePlus2 size={15} />
            </button>
            <button
              type="button"
              aria-label="刷新文件与差异"
              title="刷新文件与差异"
              disabled={pending || tree.isFetching}
              onClick={() => void action(refresh)}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              aria-label="管理仓库关联"
              title="管理仓库关联"
              onClick={onConnection}
            >
              <Settings2 size={15} />
            </button>
          </div>
        </div>

        <div className="code-explorer-switch" aria-label="文件列表视图">
          <button
            type="button"
            aria-pressed={sidebar === "files"}
            onClick={() => setSidebar("files")}
          >
            文件
          </button>
          <button
            type="button"
            aria-pressed={sidebar === "changes"}
            onClick={() => setSidebar("changes")}
          >
            变更 {changes.data?.files.length ?? ""}
          </button>
        </div>

        {newPath !== null && (
          <form
            className="code-new-file"
            onSubmit={event => {
              event.preventDefault();
              create();
            }}
          >
            <label htmlFor="new-code-path">新文件相对路径</label>
            <input
              id="new-code-path"
              autoFocus
              placeholder="src/example.ts"
              value={newPath}
              onChange={event => setNewPath(event.target.value)}
            />
            <div>
              <button type="submit">创建草稿</button>
              <button type="button" onClick={() => setNewPath(null)}>
                取消
              </button>
            </div>
            <small>父目录需已存在；保存后写入磁盘。</small>
          </form>
        )}

        {sidebar === "files" ? (
          <>
            <label className="code-file-filter">
              <span className="workbench-sr-only">搜索项目文件</span>
              <input
                placeholder="搜索文件…"
                value={filter}
                onChange={event => setFilter(event.target.value)}
              />
            </label>
            <div className="code-tree-scroll">
              {filter ? (
                <ul className="code-tree">
                  {visiblePaths.map(path => (
                    <li key={path}>
                      <button type="button" title={path} onClick={() => open(path)}>
                        <FileCode2 size={14} />
                        <span>{path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <FileTree node={fileTree} selected={draft?.document.path} open={handleOpen} />
              )}
            </div>
            {tree.isPending ? (
              <p className="code-explorer-empty" role="status">
                正在读取文件…
              </p>
            ) : (
              !visiblePaths.length && <p className="code-explorer-empty">没有匹配的文件</p>
            )}
          </>
        ) : (
          <div className="code-tree-scroll">
            <p className="code-explorer-empty">
              点击文件，对照 HEAD 查看差异。来源未记录的改动显示为工作目录变更。
            </p>
            <ul className="code-tree">
              {changes.data?.files.map(file => (
                <li key={file.path}>
                  <button type="button" onClick={() => showDiff(file.path)} title={file.path}>
                    <code>{file.status.trim()}</code>
                    <span>{file.path}</span>
                  </button>
                </li>
              ))}
            </ul>
            {changes.data?.files.length === 0 && (
              <p className="code-explorer-empty">工作目录没有变更</p>
            )}
          </div>
        )}

        {(tree.error || changes.error) && (
          <p className="code-notice code-notice-error" role="alert">
            {(tree.error ?? changes.error)?.message}
          </p>
        )}
      </aside>

      <ResizeHandle
        axis="x"
        className="code-files-resizer"
        label="调整文件列表宽度"
        pane={explorer}
        min={160}
        max={() => (layout.current?.clientWidth ?? 0) - 288}
        onResize={setExplorerWidth}
        onReset={() => setExplorerWidth(null)}
      />

      <div className="code-editor-main">
        {locked && (
          <p className="code-operation-status" role="status">
            Agent 正在运行，编辑暂时锁定；可以查看源码与差异，停止或结束后继续编辑。
          </p>
        )}

        <div className="code-document-tabs" role="tablist" aria-label="打开的文件">
          {state.tabs.map((item, tabIndex) => {
            const active = state.active === item.id && !comparison;
            return (
              <div key={item.id} className={active ? "is-active" : ""}>
                <button
                  type="button"
                  role="tab"
                  id={`file-tab-${tabIndex}`}
                  aria-controls="code-document-panel"
                  aria-selected={active}
                  tabIndex={state.active === item.id ? 0 : -1}
                  title={item.document.path}
                  onClick={() => select(item.id)}
                  onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const nextIndex =
                      event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? state.tabs.length - 1
                          : (tabIndex + (event.key === "ArrowLeft" ? -1 : 1) + state.tabs.length) %
                            state.tabs.length;
                    select(state.tabs[nextIndex]!.id);
                    document.getElementById(`file-tab-${nextIndex}`)?.focus();
                  }}
                >
                  <FileCode2 size={14} />
                  {item.document.path.split("/").pop()}
                  {isDirty(item) && <span className="code-dirty" aria-label="未保存" />}
                </button>
                <button
                  type="button"
                  aria-label={`关闭 ${item.document.path}`}
                  disabled={pending}
                  onClick={() => close(item.id)}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>

        {closeId && (
          <div className="code-inline-confirm" role="alert">
            <p>此文件有未保存内容。关闭会丢弃该草稿。</p>
            <button type="button" onClick={() => close(closeId, true)}>
              丢弃草稿并关闭
            </button>
            <button type="button" onClick={() => setCloseId(null)}>
              继续编辑
            </button>
          </div>
        )}

        {error && (
          <div className="code-notice code-notice-error" role="alert">
            {error}
            {draft && !stale && (
              <button type="button" disabled={pending} onClick={compareDisk}>
                对照磁盘版本
              </button>
            )}
          </div>
        )}

        {stale && (
          <p className="code-notice" role="status">
            仓库关联、分支或 HEAD 已变化。此标签保留原草稿，请从文件树重新打开文件核对，再复制需要保留的内容。
          </p>
        )}

        {pending && (
          <p className="code-operation-status" role="status">
            正在处理文件…
          </p>
        )}

        {comparison ? (
          <>
            <div className="code-editor-toolbar">
              <strong>{comparison.path}</strong>
              <span>
                {comparison.kind === "agent"
                  ? comparison.label
                  : comparison.kind === "git"
                    ? "HEAD → 工作目录 / 当前草稿"
                    : "磁盘版本 → 保留的草稿"}
              </span>
              <button type="button" onClick={() => setComparison(null)}>
                返回编辑
              </button>
            </div>
            {comparison.kind === "conflict" && (
              <div className="code-inline-confirm">
                <p>先核对两侧内容。采用磁盘基线会保留右侧草稿，之后仍需手动保存。</p>
                <button type="button" disabled={pending} onClick={acceptBase}>
                  采用磁盘基线，保留草稿
                </button>
              </div>
            )}
            <Suspense fallback={<p role="status">正在加载差异编辑器…</p>}>
              <MonacoEditor
                key={`diff:${comparison.path}`}
                path={comparison.path}
                original={comparison.original}
                value={comparison.modified}
                readOnly
              />
            </Suspense>
          </>
        ) : draft ? (
          <div
            id="code-document-panel"
            role="tabpanel"
            aria-labelledby={`file-tab-${state.tabs.indexOf(draft)}`}
            className="code-document-panel"
          >
            <div className="code-editor-toolbar">
              <strong title={draft.document.path}>{draft.document.path}</strong>
              <span>
                {isDirty(draft)
                  ? "未保存"
                  : draft.savedRevision === draft.document.revision
                    ? "已手动保存"
                    : "磁盘版本"}
              </span>
              <button type="button" disabled={pending || stale} onClick={compareDisk}>
                对照磁盘
              </button>
              <button
                type="button"
                disabled={pending || stale}
                onClick={() => showDiff(draft.document.path)}
              >
                <GitCompareArrows size={14} />
                差异
              </button>
              <button
                type="button"
                className="code-save-button"
                title="保存 (Ctrl/Cmd+S)"
                disabled={!writable || stale || !tree.data || pending || !isDirty(draft)}
                onClick={save}
              >
                <Save size={14} />
                保存
              </button>
            </div>
            <Suspense fallback={<p role="status">正在加载代码编辑器…</p>}>
              <MonacoEditor
                key={draft.id}
                path={draft.document.path}
                value={draft.content}
                readOnly={!writable}
                onChange={content =>
                  state.update(current => ({
                    ...current,
                    tabs: current.tabs.map(item =>
                      item.id === draft.id ? { ...item, content } : item,
                    ),
                  }))
                }
                onSave={save}
              />
            </Suspense>
          </div>
        ) : (
          <div className="code-editor-empty">
            <FileCode2 size={32} strokeWidth={1.3} />
            <h2>打开文件，开始编写</h2>
            <p>
              从左侧选择或搜索文件 · <kbd>Ctrl / ⌘ + S</kbd> 保存
            </p>
            <p className="code-editor-empty-note">
              未保存草稿仅保留在本次会话，退出登录或关闭应用前请先保存。
            </p>
          </div>
        )}

        <details className="code-operations">
          <summary>
            操作记录 <span>{state.events.length}</span>
          </summary>
          {state.events.length ? (
            <ol>
              {state.events.map((event, index) => (
                <li key={index}>{event}</li>
              ))}
            </ol>
          ) : (
            <p>当前会话尚无手动保存记录。Agent 的修改和命令输出位于编程 Agent 面板。</p>
          )}
        </details>
      </div>
    </div>
  );
}

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Eraser, Folder, Info, Play, ShieldAlert, Square, TerminalSquare } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { closeTerminal, fetchFileTree, fetchTerminal, resizeTerminal, startTerminal, writeTerminal, type TerminalSnapshot } from '../../api/workspace.ts';
import { useSession } from '../../session/SessionContext.tsx';
import '@xterm/xterm/css/xterm.css';
import '../../../styles/terminal.css';

export function TerminalPanel({ projectId, workspaceId, localPath }: {
  projectId: string; workspaceId?: string; localPath: string;
}) {
  const { session, reportSessionError } = useSession();
  const reportSessionErrorRef = useRef(reportSessionError);
  reportSessionErrorRef.current = reportSessionError;
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const current = useRef<TerminalSnapshot | null>(null);
  const offset = useRef(0);
  const input = useRef<(data: string) => void>(() => {});
  const [snapshot, setSnapshot] = useState<TerminalSnapshot | null>(null);
  const [ready, setReady] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [connection, setConnection] = useState(0);
  const control = useRef<AbortController | null>(null);
  const running = snapshot?.status === 'running';

  useEffect(() => {
    if (!host.current || !session) return;
    const controller = new AbortController();
    control.current = controller;
    const signal = AbortSignal.any([controller.signal, session.signal]);
    let polling: ReturnType<typeof setTimeout> | undefined;
    let resizing: ReturnType<typeof setTimeout> | undefined;
    let sending = false;
    let queued = '';
    let suspended = false;
    const view = new Terminal({ cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2, fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, "Liberation Mono", monospace', fontSize: 13, lineHeight: 1.5, scrollback: 2000, screenReaderMode: true, disableStdin: true, allowProposedApi: false });
    const fit = new FitAddon();
    view.loadAddon(fit);
    view.open(host.current);
    terminal.current = view;
    current.current = null;
    offset.current = 0;
    setReady(false);
    setError(null);
    setCopyError(null);

    function fail(cause: unknown) {
      if (signal.aborted) return;
      reportSessionErrorRef.current(cause, signal);
      suspended = true;
      queued = '';
      view.options.disableStdin = true;
      setError(cause instanceof Error ? cause.message : '终端连接失败，请重新连接以核对会话状态。');
    }

    function theme() {
      if (!host.current) return;
      const styles = getComputedStyle(host.current);
      view.options.theme = {
        background: styles.getPropertyValue('--terminal-background').trim(),
        foreground: styles.getPropertyValue('--terminal-foreground').trim(),
        cursor: styles.getPropertyValue('--terminal-accent').trim(), selectionBackground: '#383452',
        black: '#1d2230', red: '#f587a3', green: '#9ac76f', yellow: '#e7bb79',
        blue: '#8caaf5', magenta: '#ab98ef', cyan: '#7bc5b4', white: '#e0e5ee',
        brightBlack: '#7d8ba7', brightRed: '#ff9cae', brightGreen: '#b9e58e', brightYellow: '#f3d398',
        brightBlue: '#a4baff', brightMagenta: '#c1b3ff', brightCyan: '#8de0c5', brightWhite: '#f5f7ff',
      };
    }

    async function send() {
      if (sending || suspended || signal.aborted) return;
      sending = true;
      try {
        while (queued && current.current?.status === 'running' && !signal.aborted) {
          const chunk = Array.from(queued).slice(0, 1024).join('');
          queued = queued.slice(chunk.length);
          await writeTerminal(projectId, current.current.id, chunk, session!.identity.csrfToken, signal);
        }
      } catch (cause) { fail(cause); }
      finally { sending = false; }
    }

    input.current = data => {
      if (suspended || signal.aborted || current.current?.status !== 'running') return;
      if (queued.length + data.length > 32768) { fail(new Error('待发送输入过长，请重新连接后分段粘贴。')); return; }
      queued += data;
      void send();
    };
    const onData = view.onData(data => input.current(data));
    view.attachCustomKeyEventHandler(event => {
      if (event.type === 'keydown' && event.ctrlKey && event.shiftKey && event.code === 'KeyC') {
        setCopyError(null);
        const write = navigator.clipboard?.writeText(view.getSelection());
        if (!write) {
          if (!signal.aborted) setCopyError('当前环境不支持剪贴板写入。');
        } else {
          void write.catch(() => {
            if (!signal.aborted) setCopyError('无法复制到剪贴板，请检查剪贴板权限。');
          });
        }
        return false;
      }
      return true;
    });
    const onResize = view.onResize(({ cols, rows }) => {
      clearTimeout(resizing);
      resizing = setTimeout(() => {
        if (!suspended && current.current?.status === 'running') {
          void resizeTerminal(projectId, current.current.id, Math.min(cols, 500), Math.min(rows, 200), session.identity.csrfToken, signal).catch(fail);
        }
      }, 100);
    });
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth) fit.fit(); });
    observer.observe(host.current);
    const themes = new MutationObserver(theme);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    theme();
    if (host.current.clientWidth) fit.fit();

    let inFlight = false;
    let hasPolled = false;

    function scheduleNext(value: TerminalSnapshot | null) {
      clearTimeout(polling);
      polling = undefined;
      if (suspended || signal.aborted || value === null || document.visibilityState === 'hidden') return;
      polling = setTimeout(() => {
        polling = undefined;
        void poll();
      }, value.status === 'running' ? 200 : 1000);
    }

    async function poll() {
      if (inFlight || suspended || signal.aborted) return;
      inFlight = true;
      try {
        const value = await fetchTerminal(projectId, offset.current, signal);
        if (signal.aborted) return;
        hasPolled = true;
        if (value?.id !== current.current?.id) {
          view.reset();
          queued = '';
          offset.current = 0;
          if (value?.status === 'running') {
            await resizeTerminal(projectId, value.id, Math.min(view.cols, 500), Math.min(view.rows, 200), session!.identity.csrfToken, signal);
          }
          if (value && value.startOffset > 0) {
            current.current = value;
            if (!suspended && !signal.aborted && document.visibilityState !== 'hidden') {
              polling = setTimeout(() => {
                polling = undefined;
                void poll();
              }, 0);
            }
            return;
          }
        }
        if (value) {
          if (value.startOffset > offset.current) {
            view.reset();
            view.writeln('[较早输出已超出会话缓冲区，仅显示最近内容]');
          }
          if (value.output) await new Promise<void>(resolve => view.write(value.output, resolve));
          offset.current = value.nextOffset;
        }
        current.current = value;
        setSnapshot(value);
        setReady(true);
        view.options.disableStdin = suspended || value?.status !== 'running';
        scheduleNext(value);
      } catch (cause) { fail(cause); }
      finally { inFlight = false; }
    }

    const onVisibilityChange = () => {
      if (signal.aborted || suspended) return;
      if (document.visibilityState === 'hidden') {
        clearTimeout(polling);
        polling = undefined;
      } else if (!inFlight && (!hasPolled || current.current !== null)) {
        clearTimeout(polling);
        polling = undefined;
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.visibilityState !== 'hidden') void poll();
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimeout(polling);
      clearTimeout(resizing);
      observer.disconnect();
      themes.disconnect();
      onData.dispose();
      onResize.dispose();
      view.dispose();
      terminal.current = null;
      input.current = () => {};
    };
  }, [projectId, localPath, session, connection]);

  async function start() {
    if (!session || !workspaceId || !control.current) return;
    setBusy(true);
    setError(null);
    const signal = AbortSignal.any([control.current.signal, session.signal]);
    try {
      const workspace = await fetchFileTree(projectId, signal);
      await startTerminal(projectId, { workspaceId: workspace.workspaceId, allowExecution: true, cols: Math.min(terminal.current?.cols ?? 100, 500), rows: Math.min(terminal.current?.rows ?? 24, 200) }, session.identity.csrfToken, signal);
      setConfirming(false);
      setConnection(value => value + 1);
    } catch (cause) {
      if (!signal.aborted) {
        reportSessionError(cause, signal);
        setError(cause instanceof Error ? cause.message : '无法启动终端');
      }
    }
    finally { setBusy(false); }
  }

  async function stop() {
    if (!session || !snapshot || !control.current) return;
    setBusy(true);
    control.current.abort();
    if (terminal.current) terminal.current.options.disableStdin = true;
    try {
      const result = await closeTerminal(projectId, snapshot.id, session.identity.csrfToken, session.signal);
      current.current = result;
      setSnapshot(result);
      if (terminal.current) terminal.current.options.disableStdin = true;
      setConnection(value => value + 1);
    } catch (cause) {
      if (!session.signal.aborted) {
        reportSessionError(cause, session.signal);
        setError(cause instanceof Error ? cause.message : '关闭终端失败');
      }
    }
    finally { setBusy(false); }
  }

  const status = error ? '连接异常' : !ready ? '正在连接' : !snapshot ? '未启动' : running ? '运行中' : snapshot.status === 'failed' ? '已中断' : snapshot.status === 'stopped' ? '已关闭' : `已退出 · ${snapshot.exitCode ?? '未知退出码'}`;
  const directory = snapshot?.localPath ?? localPath;
  const folder = directory.split(/[\\/]/).filter(Boolean).pop() ?? directory;
  // Until a session exists the terminal is a single bar, leaving the height to the editor.
  const collapsed = !snapshot && !error;
  return <section className="code-terminal" aria-label="项目交互终端" data-running={running} data-collapsed={collapsed ? 'true' : undefined}>
    <header className="terminal-toolbar">
      <h2><TerminalSquare size={15} aria-hidden="true" />终端</h2>
      <span className={`terminal-status${running ? ' is-running' : ''}${error ? ' is-error' : ''}`} role="status"><span aria-hidden="true" />{status}</span>
      <span className="terminal-location" title={directory}><Folder size={13} aria-hidden="true" />{folder}{snapshot?.shell && <span className="terminal-shell">{snapshot.shell}</span>}</span>
      <div className="terminal-actions">
        {snapshot && <button type="button" className="terminal-icon" aria-label="清屏" title="清除可见输出" disabled={!ready} onClick={() => terminal.current?.clear()}><Eraser size={14} aria-hidden="true" /></button>}
        {running && <><button type="button" className="terminal-icon" aria-label="中断 Ctrl+C" title="中断当前命令（Ctrl+C），保留会话" disabled={busy || !!error} onClick={() => { input.current('\x03'); terminal.current?.focus(); }}><Square size={12} aria-hidden="true" /></button><button className="terminal-close" type="button" title="结束会话与子进程" disabled={busy} onClick={() => void stop()}>结束会话</button></>}
        {ready && !running && !confirming && <button type="button" className="terminal-launch" disabled={!workspaceId || busy || !!error} onClick={() => setConfirming(true)}><Play size={12} aria-hidden="true" />{snapshot ? '重新启动' : '启动终端'}</button>}
        <details className="terminal-help"><summary aria-label="使用说明" title="使用说明"><Info size={14} aria-hidden="true" /></summary><div className="terminal-help-body">
          <p><kbd>Ctrl+C</kbd> 中断 · <kbd>Ctrl+Shift+C</kbd> 复制</p>
          <p>切换页面保留会话；退出账号或关闭应用会结束进程。拖动编辑器与终端之间的分隔线调整高度。终端中的文件修改需在编辑器中刷新查看。</p>
          <p>项目目录：<code>{directory}</code></p>
        </div></details>
      </div>
    </header>
    {confirming && !running && <div className="terminal-confirm" role="group" aria-label="确认终端执行权限">
      <ShieldAlert size={16} aria-hidden="true" />
      <p>终端会以当前系统用户权限执行你输入的命令，可访问该用户有权限的文件和网络。</p>
      <button type="button" disabled={busy} onClick={() => setConfirming(false)}>取消</button>
      <button type="button" className="terminal-confirm-start" disabled={!workspaceId || busy || !!error} onClick={() => void start()}>{busy ? '正在启动…' : '允许并启动'}</button>
    </div>}
    {error && <div className="terminal-error" role="alert">{error}<button type="button" disabled={busy} onClick={() => setConnection(value => value + 1)}>重新连接</button></div>}
    {copyError && <div className="terminal-error" role="alert">{copyError}<button type="button" onClick={() => setCopyError(null)}>关闭</button></div>}
    {snapshot?.error && <p className="terminal-error" role="alert">{snapshot.error}</p>}
    <div className="terminal-surface">
      <div className="terminal-screen" ref={host} aria-label="终端输入与输出" hidden={!snapshot} />
    </div>
  </section>;
}

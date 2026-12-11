import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/editor/editor.all.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme('cairn-light', {
  base: 'vs', inherit: true,
  rules: [
    { token: 'comment', foreground: '64746A' },
    { token: 'keyword', foreground: '7352BA' },
    { token: 'string', foreground: 'A74C5E' },
    { token: 'number', foreground: '99651B' },
    { token: 'type', foreground: '246B91' },
  ],
  colors: {
    'editor.background': '#FFFFFF', 'editor.foreground': '#252633',
    'editor.lineHighlightBackground': '#F8F7FC', 'editor.lineHighlightBorder': '#F8F7FC',
    'editorLineNumber.foreground': '#807D91', 'editorLineNumber.activeForeground': '#6356CC',
    'editor.selectionBackground': '#EBE7FB', 'editorIndentGuide.background1': '#E9E6F2',
  },
});
monaco.editor.defineTheme('cairn-dark', {
  base: 'vs-dark', inherit: true,
  rules: [
    { token: 'comment', foreground: '8E9A9E' },
    { token: 'keyword', foreground: 'B4A7FF' },
    { token: 'string', foreground: 'B9CD8A' },
    { token: 'number', foreground: 'DBAA82' },
    { token: 'type', foreground: '79CBC0' },
  ],
  colors: {
    'editor.background': '#20212B', 'editor.foreground': '#ECECF3',
    'editor.lineHighlightBackground': '#292A37', 'editor.lineHighlightBorder': '#292A37',
    'editorLineNumber.foreground': '#9090A4', 'editorLineNumber.activeForeground': '#B4A7FF',
    'editor.selectionBackground': '#413A60', 'editorIndentGuide.background1': '#363746',
  },
});
const LANGUAGE_LOADERS: Record<string, () => Promise<unknown>> = {
  typescript: () => import('monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js'),
  javascript: () => import('monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js'),
  python: () => import('monaco-editor/esm/vs/basic-languages/python/python.contribution.js'),
  css: () => import('monaco-editor/esm/vs/basic-languages/css/css.contribution.js'),
  scss: () => import('monaco-editor/esm/vs/basic-languages/scss/scss.contribution.js'),
  less: () => import('monaco-editor/esm/vs/basic-languages/less/less.contribution.js'),
  html: () => import('monaco-editor/esm/vs/basic-languages/html/html.contribution.js'),
  xml: () => import('monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js'),
  markdown: () => import('monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js'),
  mdx: () => import('monaco-editor/esm/vs/basic-languages/mdx/mdx.contribution.js'),
  yaml: () => import('monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'),
  sql: () => import('monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js'),
  shell: () => import('monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js'),
  powershell: () => import('monaco-editor/esm/vs/basic-languages/powershell/powershell.contribution.js'),
  bat: () => import('monaco-editor/esm/vs/basic-languages/bat/bat.contribution.js'),
  dockerfile: () => import('monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution.js'),
  rust: () => import('monaco-editor/esm/vs/basic-languages/rust/rust.contribution.js'),
  go: () => import('monaco-editor/esm/vs/basic-languages/go/go.contribution.js'),
  java: () => import('monaco-editor/esm/vs/basic-languages/java/java.contribution.js'),
  kotlin: () => import('monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution.js'),
  cpp: () => import('monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js'),
  csharp: () => import('monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution.js'),
  ruby: () => import('monaco-editor/esm/vs/basic-languages/ruby/ruby.contribution.js'),
  php: () => import('monaco-editor/esm/vs/basic-languages/php/php.contribution.js'),
  swift: () => import('monaco-editor/esm/vs/basic-languages/swift/swift.contribution.js'),
  dart: () => import('monaco-editor/esm/vs/basic-languages/dart/dart.contribution.js'),
  lua: () => import('monaco-editor/esm/vs/basic-languages/lua/lua.contribution.js'),
  ini: () => import('monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js'),
  graphql: () => import('monaco-editor/esm/vs/basic-languages/graphql/graphql.contribution.js'),
  protobuf: () => import('monaco-editor/esm/vs/basic-languages/protobuf/protobuf.contribution.js'),
  hcl: () => import('monaco-editor/esm/vs/basic-languages/hcl/hcl.contribution.js'),
};

const EXTENSION_LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', cts: 'typescript', mts: 'typescript',
  js: 'javascript', jsx: 'javascript', cjs: 'javascript', mjs: 'javascript',
  py: 'python', pyw: 'python', pyi: 'python',
  css: 'css', scss: 'scss', less: 'less',
  html: 'html', htm: 'html',
  xml: 'xml', svg: 'xml', xsd: 'xml',
  md: 'markdown', markdown: 'markdown', mdx: 'mdx',
  yaml: 'yaml', yml: 'yaml',
  sql: 'sql',
  sh: 'shell', bash: 'shell', zsh: 'shell',
  ps1: 'powershell', psm1: 'powershell',
  bat: 'bat', cmd: 'bat',
  rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'cpp', h: 'cpp', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', rb: 'ruby', php: 'php', swift: 'swift', dart: 'dart', lua: 'lua',
  ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', toml: 'ini', env: 'ini',
  graphql: 'graphql', gql: 'graphql', proto: 'protobuf', tf: 'hcl', hcl: 'hcl',
};

const FILENAME_LANGUAGES: Record<string, string> = {
  Dockerfile: 'dockerfile',
  dockerfile: 'dockerfile',
};

const pendingLanguages = new Map<string, Promise<void>>();

function detectLanguage(path: string): string {
  const name = path.split('/').pop() ?? path;
  if (FILENAME_LANGUAGES[name]) return FILENAME_LANGUAGES[name];
  if (name.startsWith('Dockerfile.')) return 'dockerfile';
  const dot = name.lastIndexOf('.');
  if (dot >= 0) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (EXTENSION_LANGUAGES[ext]) return EXTENSION_LANGUAGES[ext];
  }
  return monaco.languages.getLanguages().find(item => item.filenames?.includes(name) || item.extensions?.includes('.' + name.split('.').pop()))?.id ?? 'plaintext';
}

function ensureLanguageLoaded(id: string): Promise<void> | null {
  if (id === 'plaintext' || monaco.languages.getLanguages().some(item => item.id === id)) return null;
  const loader = LANGUAGE_LOADERS[id];
  if (!loader) return null;
  let pending = pendingLanguages.get(id);
  if (!pending) {
    pending = loader().then(() => undefined, () => {
      pendingLanguages.delete(id);
    });
    pendingLanguages.set(id, pending);
  }
  return pending;
}

export interface MonacoProps {
  path: string;
  value: string;
  original?: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
}
export default function MonacoEditor({ path, value, original, readOnly = false, onChange, onSave }: MonacoProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onChange, onSave });
  latest.current = { onChange, onSave };
  const instance = useRef<monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor | null>(null);
  const model = useRef<monaco.editor.ITextModel | null>(null);
  useEffect(() => {
    let disposed = false;
    const langId = detectLanguage(path);
    const pendingLanguage = ensureLanguageLoaded(langId);
    const initialLanguage = pendingLanguage === null ? langId : 'plaintext';
    const current = monaco.editor.createModel(value, initialLanguage);
    model.current = current;
    const theme = () => monaco.editor.setTheme(document.documentElement.dataset.theme === 'dark' ? 'cairn-dark' : 'cairn-light');
    theme();
    const observer = new MutationObserver(theme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true, minimap: { enabled: false }, fontSize: 13, lineHeight: 21,
      scrollBeyondLastLine: false, readOnly, padding: { top: 14 }, tabSize: 2,
      ariaLabel: `代码编辑器 ${path}`, unicodeHighlight: { ambiguousCharacters: false },
    };
    let baseline: monaco.editor.ITextModel | undefined;
    if (original !== undefined) {
      baseline = monaco.editor.createModel(original, initialLanguage);
      const diff = monaco.editor.createDiffEditor(host.current!, { ...options, readOnly: true, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: true });
      diff.setModel({ original: baseline, modified: current });
      instance.current = diff;
    } else {
      const editor = monaco.editor.create(host.current!, { ...options, model: current });
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => latest.current.onSave?.());
      instance.current = editor;
    }
    if (pendingLanguage !== null) {
      void pendingLanguage.then(() => {
        if (disposed) return;
        if (!current.isDisposed()) monaco.editor.setModelLanguage(current, langId);
        if (baseline && !baseline.isDisposed()) monaco.editor.setModelLanguage(baseline, langId);
      });
    }
    const subscription = current.onDidChangeContent(() => latest.current.onChange?.(current.getValue()));
    return () => { disposed = true; subscription.dispose(); observer.disconnect(); instance.current?.dispose(); current.dispose(); baseline?.dispose(); instance.current = null; model.current = null; };
    // Document identity and view mode control lifetime; content updates preserve the cursor and undo stack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, original]);
  useEffect(() => { if (model.current && model.current.getValue() !== value) model.current.setValue(value); }, [value]);
  useEffect(() => { instance.current?.updateOptions({ readOnly }); }, [readOnly]);
  return <div className="code-monaco" ref={host} />;
}

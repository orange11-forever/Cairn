import { CircleHelp, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { MascotFigure } from "./MascotFigure.tsx";
import type { MascotState } from "./MascotFigure.tsx";

const PAGE_COPY = {
  tasks: {
    title: "项目任务助手",
    description: "我会陪你查看项目任务，并提示当前状态可以执行的下一步操作。",
  },
  knowledge: {
    title: "项目知识助手",
    description: "我会陪你查看当前项目的资料状态，并提示摄取或检索的下一步操作。",
  },
  code: {
    title: "代码与架构助手",
    description: "我会陪你查看仓库关联、架构解析和编程 Agent 的运行状态。",
  },
  agents: {
    title: "智能体助手",
    description: "集中配置当前项目的智能体，并在知识问答和代码工作区使用。",
  },
} as const;

export function MascotAssistant({
  page,
  defaultState = "idle",
  children,
}: {
  page: keyof typeof PAGE_COPY;
  defaultState?: MascotState;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const copy = PAGE_COPY[page];
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      (closeRef.current ?? panelRef.current)?.focus();
    } else if (!open && wasOpen) {
      triggerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node) === false) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const closePanel = () => {
    setOpen(false);
  };

  return (
    <div className="mascot-assistant" ref={rootRef}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label="打开岑宁助手"
        className="mascot-assistant-trigger"
        onClick={() => { setHasOpened(true); setOpen((current) => !current); }}
        ref={triggerRef}
        type="button"
      >
        <MascotFigure label="岑宁，Cairn 知识向导" state={defaultState} />
      </button>

      {hasOpened ? (
        <section
          hidden={!open}
          aria-label="岑宁助手"
          className="mascot-assistant-panel"
          data-workspace={children ? "true" : undefined}
          id={panelId}
          ref={panelRef}
          role="dialog"
          tabIndex={-1}
          onClick={event => { if ((event.target as Element).closest("a[href]")) closePanel(); }}
        >
          <div className="mascot-assistant-heading">
            <span aria-hidden="true" className="mascot-assistant-icon">
              <CircleHelp size={18} strokeWidth={1.8} />
            </span>
            <h2>{copy.title}</h2>
            <button
              aria-label="关闭岑宁助手"
              className="icon-button mascot-assistant-close"
              onClick={closePanel}
              ref={closeRef}
              type="button"
            >
              <X aria-hidden="true" size={18} strokeWidth={1.8} />
            </button>
          </div>
          {children ?? <div className="mascot-assistant-body">
            <MascotFigure label="岑宁，Cairn 助手" state={defaultState} variant="half" />
            <p>{copy.description}</p>
          </div>}
        </section>
      ) : null}
    </div>
  );
}

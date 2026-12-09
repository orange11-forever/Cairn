import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  scope?: "app" | "route";
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[error-boundary]", error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;

    const scope = this.props.scope ?? "route";
    const message =
      scope === "app"
        ? "应用渲染遇到意外错误，请重试或重新加载页面。"
        : "当前页面渲染失败或资源已更新，请重试或重新加载页面。";
    const content = (
      <div className="session-restore-error">
        {scope === "app" ? <h1>页面加载异常</h1> : <h2>页面加载异常</h2>}
        <p className="form-error" role="alert">
          {message}
        </p>
        <div className="error-boundary-actions">
          <button type="button" className="retry-btn" onClick={this.handleRetry}>
            重试
          </button>
          <button type="button" className="retry-btn" onClick={this.handleReload}>
            重新加载
          </button>
        </div>
      </div>
    );

    if (scope === "app") {
      return <main className="session-status-page">{content}</main>;
    }
    return (
      <section className="error-boundary-route" aria-label="页面加载异常">
        {content}
      </section>
    );
  }
}

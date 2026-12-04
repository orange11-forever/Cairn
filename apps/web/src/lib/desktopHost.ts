export interface DesktopHost {
  postMessage(message: string): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}

export function getDesktopHost(): DesktopHost | undefined {
  return (window as Window & { chrome?: { webview?: DesktopHost } }).chrome?.webview;
}

export function isDesktopHost(): boolean {
  return getDesktopHost() !== undefined;
}

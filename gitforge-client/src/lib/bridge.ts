// The IPC bridge exposed by preload.js; undefined outside Electron.
export interface Bridge {
    invoke: <T = unknown>(channel: string, ...args: unknown[]) => Promise<T>;
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void;
    removeAllListeners: (channel: string) => void;
}

export const getBridge = (): Bridge | undefined =>
    typeof window !== 'undefined' ? (window as Window & { gitforge?: Bridge }).gitforge : undefined;

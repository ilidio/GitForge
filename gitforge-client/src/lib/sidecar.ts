// fetch() for the local .NET sidecar: adds the per-launch token that the
// Electron main process generated. Outside Electron no header is sent.

type ElectronWindow = Window & {
    require?: (module: string) => { ipcRenderer: { invoke: (channel: string) => Promise<string> } };
};

let tokenPromise: Promise<string | null> | null = null;

function getToken(): Promise<string | null> {
    const load = async () => {
        const electron = typeof window !== 'undefined' ? (window as ElectronWindow).require : undefined;
        return electron ? electron('electron').ipcRenderer.invoke('sidecar:getToken') : null;
    };
    tokenPromise ??= load().catch(() => {
        tokenPromise = null; // try again on the next request
        return null;
    });
    return tokenPromise;
}

export async function sidecarFetch(url: string, init?: RequestInit): Promise<Response> {
    const token = await getToken();
    if (!token) return init ? fetch(url, init) : fetch(url);
    return fetch(url, { ...init, headers: { ...init?.headers, 'X-GitForge-Token': token } });
}

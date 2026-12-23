export interface SignatureInfo {
    label: string;
    title: string;
    ok: boolean;
}

// git's %G? codes; "N" (unsigned) has no badge.
const STATES: Record<string, SignatureInfo> = {
    G: { label: 'Verified', title: 'Good signature', ok: true },
    U: { label: 'Signed', title: 'Good signature from a key of unknown trust', ok: true },
    B: { label: 'Bad signature', title: 'The signature does not match the commit', ok: false },
    E: { label: 'Unverifiable', title: 'Signed, but git cannot verify the signature', ok: false },
    X: { label: 'Expired signature', title: 'Good signature that has expired', ok: false },
    Y: { label: 'Expired key', title: 'Signed with an expired key', ok: false },
    R: { label: 'Revoked key', title: 'Signed with a revoked key', ok: false },
};

export const signatureInfo = (code?: string): SignatureInfo | null => (code && STATES[code]) || null;

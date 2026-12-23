// Classifies working tree entries by the status labels the IPC layer produces.
export const isConflicted = (f: { status: string }) => f.status.includes('Conflicted');

export const isStaged = (f: { status: string }) => f.status.includes('Staged') || f.status.includes('Index');

/** Everything listed under "Unstaged Changes", conflicts included. */
export const isUnstaged = (f: { status: string }) =>
    f.status.includes('Unstaged') || f.status.includes('Workdir') || f.status.includes('Untracked')
    || f.status === 'Modified' || isConflicted(f);

/** Safe for bulk stage/discard: staging a conflicted file would mark it resolved. */
export const isStageable = (f: { status: string }) => isUnstaged(f) && !isConflicted(f);

export const hasConflictMarkers = (text = '') =>
    /^<{7}/m.test(text) && /^={7}/m.test(text) && /^>{7}/m.test(text);

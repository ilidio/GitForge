/**
 * Decides how "Magic Undo" reverts the last reflog entry. It never hard resets,
 * so uncommitted changes survive (`reset --keep` aborts instead of overwriting them).
 */
export type UndoPlan =
    | { kind: 'reset'; mode: 'soft' | 'keep'; target: string; message: string }
    | { kind: 'checkout'; target: string; message: string }
    | { kind: 'none'; message: string };

const none = (message: string): UndoPlan => ({ kind: 'none', message });

const USE_REFLOG = 'Use the Reflog dialog to pick the state you want to return to.';

/** @param reflog output of `git reflog --pretty=format:"%H|%gd|%gs"`, newest first. */
export function planUndo(reflog: string): UndoPlan {
    const [current, previous] = reflog.split('\n').filter(Boolean).map((line) => {
        const [sha, , ...subject] = line.split('|');
        return { sha, subject: subject.join('|') };
    });
    if (!current) return none('Nothing to undo.');

    const { subject } = current;
    // e.g. "commit (amend)", "checkout", "merge feature", "pull --rebase (finish)"
    const action = subject.split(':')[0];
    const command = action.split(' ')[0];

    if (action === 'commit (initial)') return none('The initial commit cannot be undone.');

    if (command === 'checkout') {
        const move = /^checkout: moving from (\S+) to (\S+)$/.exec(subject);
        // A leading "-" would be read by git as an option.
        if (!move || move[1] === 'HEAD' || move[1].startsWith('-') || move[1] === move[2]) {
            return none(`Cannot tell what to return to after "${subject}". ${USE_REFLOG}`);
        }
        const from = move[1];
        const detaches = /^[0-9a-f]{40}$/.test(from) ? ' This leaves HEAD detached.' : '';
        return {
            kind: 'checkout',
            target: from,
            message: `Undo "${subject}"?\n\nThis checks out ${from} again. No branch is moved.${detaches}`,
        };
    }

    if (command === 'rebase' || /\((start|pick|reword|edit|squash|fixup|continue|finish|abort)\)/.test(action)) {
        return none(`A rebase cannot be undone automatically. ${USE_REFLOG}`);
    }

    const isCommit = action === 'commit' || action === 'commit (amend)';
    const isKeep = ['merge', 'pull', 'reset', 'cherry-pick', 'revert'].includes(command)
        || action === 'commit (merge)' || action === 'commit (cherry-pick)';
    if (!isCommit && !isKeep) return none(`"${subject}" cannot be undone automatically. ${USE_REFLOG}`);
    if (!previous) return none('There is no earlier state to return to.');

    const short = previous.sha.slice(0, 7);
    if (isCommit) {
        return {
            kind: 'reset',
            mode: 'soft',
            target: previous.sha,
            message: `Undo "${subject}"?\n\nThis moves HEAD back to ${short} (soft reset). The committed changes stay staged and your files are not modified.`,
        };
    }
    // Unstaging or stashing is logged as a reset that leaves HEAD where it was.
    if (previous.sha === current.sha) {
        return none(`"${subject}" did not move HEAD, so there is nothing to undo.`);
    }
    return {
        kind: 'reset',
        mode: 'keep',
        target: previous.sha,
        message: `Undo "${subject}"?\n\nThis moves HEAD back to ${short} (reset --keep). Uncommitted changes are kept, but staged ones become unstaged. Git aborts if they would be overwritten.`,
    };
}

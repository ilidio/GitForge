import { describe, it, expect } from 'vitest';
import { planUndo } from '../undo';

const NOW = 'a'.repeat(40);
const BEFORE = 'b'.repeat(40);
const reflog = (subject: string, before = BEFORE) =>
    `${NOW}|HEAD@{0}|${subject}\n${before}|HEAD@{1}|commit: previous`;

describe('planUndo', () => {
    it.each(['commit: feat: x|y', 'commit (amend): msg'])('soft resets after "%s"', (subject) => {
        const plan = planUndo(reflog(subject));
        expect(plan).toMatchObject({ kind: 'reset', mode: 'soft', target: BEFORE });
        expect(plan.message).toContain(subject);
    });

    it.each([
        'merge feature: Fast-forward',
        "merge main: Merge made by the 'ort' strategy.",
        'commit (merge): resolved',
        'commit (cherry-pick): picked',
        'pull -q: Fast-forward',
        'reset: moving to HEAD~1',
        'cherry-pick: d',
        'revert: Revert "d"',
    ])('uses reset --keep after "%s"', (subject) => {
        expect(planUndo(reflog(subject))).toMatchObject({ kind: 'reset', mode: 'keep', target: BEFORE });
    });

    it('returns to the previous branch without moving any', () => {
        expect(planUndo(reflog('checkout: moving from main to feature/x')))
            .toMatchObject({ kind: 'checkout', target: 'main' });
    });

    it('warns when returning to a detached HEAD', () => {
        const plan = planUndo(reflog(`checkout: moving from ${BEFORE} to main`));
        expect(plan).toMatchObject({ kind: 'checkout', target: BEFORE });
        expect(plan.message).toContain('detached');
    });

    it.each([
        'rebase (finish): returning to refs/heads/t',
        'rebase -i (pick): e',
        'pull -q --rebase (finish): returning to refs/heads/main',
        'commit (initial): init',
        'clone: from /tmp/up',
        'checkout: moving from HEAD to main',
    ])('does nothing after "%s"', (subject) => {
        expect(planUndo(reflog(subject)).kind).toBe('none');
    });

    it('does nothing for a reset that left HEAD in place', () => {
        expect(planUndo(reflog('reset: moving to HEAD', NOW)).kind).toBe('none');
    });

    it('does nothing with an empty or single-entry reflog', () => {
        expect(planUndo('').kind).toBe('none');
        expect(planUndo(`${NOW}|HEAD@{0}|commit: only`).kind).toBe('none');
    });
});

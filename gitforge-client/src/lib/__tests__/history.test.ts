import { describe, it, expect } from 'vitest';
import { filterHistory, isFilterActive } from '../historyFilter';
import { hasConflictMarkers, isStageable, isStaged, isUnstaged } from '../status';

const commits = [
    { id: 'abc123', author: 'Ana', message: 'Fix login', timestamp: '2026-03-01 10:00:00 +0000' },
    { id: 'def456', author: 'Rui', message: 'Add graph', timestamp: '2026-04-02 10:00:00 +0000' },
];

describe('filterHistory', () => {
    it('combines message/SHA, author and date', () => {
        const ids = (text: string, author = '', date = '') => filterHistory(commits, { text, author, date }).map(c => c.id);
        expect(ids('login')).toEqual(['abc123']);
        expect(ids('def')).toEqual(['def456']);
        expect(ids('', 'ru', '2026-04')).toEqual(['def456']);
        expect(ids('login', 'rui')).toEqual([]);
        expect(isFilterActive({ text: ' ', author: '', date: '' })).toBe(false);
    });
});

describe('status helpers', () => {
    it('lists conflicts as unstaged but never bulk-stages them', () => {
        const conflict = { status: 'Conflicted' };
        expect(isUnstaged(conflict)).toBe(true);
        expect(isStaged(conflict)).toBe(false);
        expect(isStageable(conflict)).toBe(false);
        expect(isStaged({ status: 'Unstaged' })).toBe(false);
    });

    it('detects conflict markers only at line starts', () => {
        expect(hasConflictMarkers('<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n')).toBe(true);
        expect(hasConflictMarkers('const s = "<<<<<<< ======= >>>>>>>";')).toBe(false);
    });
});

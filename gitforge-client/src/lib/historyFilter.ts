import type { CommitInfo } from './types';

export interface HistoryFilter {
    text: string;
    author: string;
    /** Prefix of an ISO date: YYYY, YYYY-MM or YYYY-MM-DD. */
    date: string;
}

export const isFilterActive = (f: HistoryFilter) => !!(f.text.trim() || f.author.trim() || f.date.trim());

export function filterHistory(commits: CommitInfo[], f: HistoryFilter): CommitInfo[] {
    const text = f.text.trim().toLowerCase();
    const author = f.author.trim().toLowerCase();
    const date = f.date.trim();
    return commits.filter(c =>
        (!text || c.message.toLowerCase().includes(text) || c.id.toLowerCase().startsWith(text))
        && (!author || c.author.toLowerCase().includes(author))
        && (!date || (c.timestamp || c.date || '').startsWith(date)));
}

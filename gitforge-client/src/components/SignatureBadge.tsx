import { signatureInfo } from '@/lib/signature';

export default function SignatureBadge({ code }: { code?: string }) {
    const info = signatureInfo(code);
    if (!info) return null;
    return (
        <span
            title={info.title}
            className={`text-[10px] px-1.5 py-0.5 rounded-full border whitespace-nowrap ${info.ok
                ? 'border-green-500/40 text-green-700 dark:text-green-400'
                : 'border-amber-500/40 text-amber-700 dark:text-amber-400'}`}
        >
            {info.label}
        </span>
    );
}

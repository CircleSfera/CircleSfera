import type { ReactNode } from 'react';

interface Props {
  label: string;
  children: ReactNode;
}

// A short fact of a case staff decide: its name and its value on one line.
// Placed inside a <dl>.
export function CaseLine({ label, children }: Props) {
  return (
    <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
      <dt className="text-xs font-medium text-white/60 shrink-0 pt-0.5">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-white font-semibold text-right">
        {children}
      </dd>
    </div>
  );
}

// A text of a case, as it was written, under its name.
export function CaseText({ label, children }: Props) {
  return (
    <div className="py-2.5 border-b border-white/5">
      <dt className="text-xs font-medium text-white/60 mb-1.5">{label}</dt>
      <dd className="text-sm text-white/80 whitespace-pre-wrap break-words">
        {children}
      </dd>
    </div>
  );
}

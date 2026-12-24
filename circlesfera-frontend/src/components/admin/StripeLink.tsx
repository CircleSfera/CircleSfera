import { ExternalLink } from 'lucide-react';

// Opens a record at the payment provider, in a tab of its own.
export function StripeLink({
  page,
  id,
  label,
}: {
  page: 'disputes' | 'payments' | 'subscriptions';
  id: string;
  label: string;
}) {
  return (
    <a
      href={`https://dashboard.stripe.com/${page}/${encodeURIComponent(id)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-white/12 bg-transparent px-5 text-center text-sm font-semibold leading-tight text-white transition-all hover:bg-white/6 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
    >
      {label}
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
}

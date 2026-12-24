import { ExternalLink } from 'lucide-react';
import { buttonLook } from '../ui/buttonLook';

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
      className={buttonLook('outline')}
    >
      {label}
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
}

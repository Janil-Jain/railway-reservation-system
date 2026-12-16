import { useMutation } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../../lib/api.js';
import { formatMoney } from '../../lib/format.js';
import { ErrorNote } from '../../ui/ErrorNote.js';

/**
 * Development stand-in for a payment gateway's hosted page. A real gateway would show its own
 * page and redirect back; this one calls the API's dev-only fake checkout.
 */
export function FakeCheckoutPage() {
  const { intentId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const back = params.get('return')?.startsWith('/')
    ? (params.get('return') as string)
    : '/bookings';
  const amount = Number(params.get('amount') ?? 0);

  const complete = useMutation({
    mutationFn: (outcome: 'SUCCEEDED' | 'FAILED') =>
      api(`/v1/dev/fake-checkout/${intentId}`, { method: 'POST', body: { outcome } }),
    onSuccess: (_d, outcome) =>
      void navigate(`${back}?payment=${outcome === 'SUCCEEDED' ? 'paid' : 'declined'}`),
  });

  return (
    <section className="gateway" aria-label="Test payment gateway">
      <h1>Test payment gateway</h1>
      <p>This is a development gateway. No real money moves.</p>
      {amount > 0 && (
        <p>
          Amount <strong className="num">{formatMoney(amount)}</strong>
        </p>
      )}
      <ErrorNote error={complete.error} />
      <div className="row">
        <button
          className="button"
          type="button"
          disabled={complete.isPending}
          onClick={() => complete.mutate('SUCCEEDED')}
        >
          Pay {amount > 0 ? formatMoney(amount) : ''}
        </button>
        <button
          className="button quiet"
          type="button"
          disabled={complete.isPending}
          onClick={() => complete.mutate('FAILED')}
        >
          Decline payment
        </button>
      </div>
    </section>
  );
}

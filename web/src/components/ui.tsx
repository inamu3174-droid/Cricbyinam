import type { ReactNode } from 'react';

export const cx = (...a: Array<string | false | null | undefined>) => a.filter(Boolean).join(' ');

export function Card({ title, action, children, className }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('card', className)}>
      {(title || action) && (
        <header className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold tracking-wide text-slate-200">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function LiveDot({ on = true }: { on?: boolean }) {
  return <span className={cx('inline-block h-2 w-2 rounded-full', on ? 'bg-live animate-pulseDot' : 'bg-mute-2')} aria-hidden />;
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'live' | 'warn' | 'bad'; children: ReactNode }) {
  const t = { neutral: 'border-line-2 text-mute', live: 'border-live-dim text-live', warn: 'border-warn/50 text-warn', bad: 'border-bad/50 text-bad' }[tone];
  return <span className={cx('inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 text-[11px] font-medium', t)}>{children}</span>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-xs text-mute-2">{hint}</span>}
    </label>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-line-2 px-6 py-10 text-center">
      <p className="text-sm font-medium text-slate-200">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-md text-sm text-mute">{body}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <div className="flex items-center gap-2 py-8 text-sm text-mute" role="status"><span className="h-4 w-4 animate-spin rounded-full border-2 border-line-2 border-t-live" />{label}…</div>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="rounded-lg border border-bad/40 bg-[#221316] p-4 text-sm" role="alert">
      <p className="text-red-200">{message}</p>
      {onRetry && <button className="btn mt-3" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="label">{label}</div>
      <div className="num mt-1 text-2xl font-semibold">{value}</div>
      {sub && <div className="text-xs text-mute">{sub}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: Array<{ id: T; label: string; badge?: number }> }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-line" role="tablist">
      {items.map((i) => (
        <button key={i.id} role="tab" aria-selected={value === i.id} onClick={() => onChange(i.id)}
          className={cx('relative whitespace-nowrap px-3.5 py-2.5 text-sm font-medium transition', value === i.id ? 'text-white' : 'text-mute hover:text-slate-200')}>
          {i.label}
          {!!i.badge && <span className="ml-1.5 rounded-full bg-warn px-1.5 text-[11px] font-semibold text-ink">{i.badge}</span>}
          {value === i.id && <span className="absolute inset-x-2 -bottom-px h-0.5 bg-live" />}
        </button>
      ))}
    </div>
  );
}

export const fmt = {
  rate: (n: number | null) => (n === null ? '—' : n.toFixed(2)),
  sr: (n: number | null) => (n === null ? '—' : n.toFixed(1)),
};

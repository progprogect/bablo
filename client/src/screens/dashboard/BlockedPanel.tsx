import { useEffect, useState } from "react";
import type { RiskLock } from "../../api/types";

export function pickEffectiveLock(locks: RiskLock[]): RiskLock | null {
  if (locks.length === 0) return null;
  return locks.reduce((longest, current) =>
    new Date(current.until) > new Date(longest.until) ? current : longest,
  );
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return "0:00";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function LockCountdown({ until, onExpired }: { until: string; onExpired: () => void }) {
  const end = Date.parse(until);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (end <= now) onExpired();
  }, [end, now, onExpired]);

  return (
    <span className="text-2xl font-semibold tabular-nums text-amber-700">{formatRemaining(end - now)}</span>
  );
}

export function BlockedPanel({ lock, onExpired }: { lock: RiskLock; onExpired: () => void }) {
  return (
    <div className="mx-4 flex flex-col items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center">
      <p className="text-sm text-amber-700">
        {lock.type === "intuitive_intervention" ? <strong>{lock.reason}</strong> : lock.reason}
      </p>
      <LockCountdown until={lock.until} onExpired={onExpired} />
    </div>
  );
}

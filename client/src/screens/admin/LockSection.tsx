import { useEffect, useRef, useState } from "react";
import { dismissAdminLock, getAdminLocks, type AdminLocks } from "../../api/client";
import { subscribeToEvents } from "../../api/sse";

export function LockSection() {
  const [data, setData] = useState<AdminLocks | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const seq = useRef(0);

  async function load() {
    const id = ++seq.current;
    try {
      const current = await getAdminLocks();
      if (seq.current === id) setData(current);
    } catch {
      if (seq.current === id) setError("Не удалось обновить ограничения");
    }
  }

  useEffect(() => {
    void load();
    const unsubscribe = subscribeToEvents({ onRefresh: () => void load() });
    window.addEventListener("focus", load);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", load);
    };
  }, []);

  function format(date: string) {
    const shifted = new Date(Date.parse(date) + (data?.tzOffsetMinutes ?? 0) * 60000);
    return shifted.toLocaleString("ru-RU", {
      timeZone: "UTC", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  }

  async function dismiss(item: AdminLocks["items"][number]) {
    const until = format(item.expires);
    if (!window.confirm(`Снять ограничение до ${until}?\n\n${item.reason}\n\nДругие ограничения останутся в силе.`)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await dismissAdminLock(item.key);
      ++seq.current;
      setData(current => current && { ...current, items: current.items.filter(row => row.key !== item.key) });
      setMessage(`Ограничение снято до ${until}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось снять ограничение");
    } finally {
      setBusy(false);
      void load();
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-card p-4 shadow-sm">
      <h2 className="text-sm font-medium text-ink">Ограничения торговли</h2>
      <div aria-live="polite" className="mt-2 text-xs">
        {message && <p className="text-emerald-700">{message}</p>}
        {error && <p className="text-red-600">{error}</p>}
        {!data && !error && <p>Загрузка…</p>}
        {data?.items.length === 0 && !error && <p>Активных блокировок нет</p>}
      </div>
      {data?.items.map(item => (
        <div key={item.key} className="mt-3 border-t border-line pt-3">
          <p className="text-sm text-ink">{item.symbol && item.symbol + " · "}{item.reason}</p>
          <p className="mt-1 text-xs text-slate-500">До {format(item.until)} по времени плана</p>
          {item.dismissible === false ? (
            <p className="mt-1 text-xs text-slate-500">Досрочно снять нельзя</p>
          ) : (
            <button type="button" disabled={busy} onClick={() => dismiss(item)}
              className="mt-1 py-2 text-sm font-medium text-red-600 disabled:opacity-50">
              Снять на сегодня
            </button>
          )}
        </div>
      ))}
      <button type="button" disabled={busy} onClick={() => { setError(""); void load(); }}
        className="mt-2 text-xs font-medium text-accent">Обновить список</button>
    </section>
  );
}

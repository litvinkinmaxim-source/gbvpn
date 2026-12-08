'use client';

import { useState } from 'react';

/**
 * Admin tools. The admin token is typed in by an operator and kept only in
 * memory — never baked into the client bundle as NEXT_PUBLIC_*.
 */
export default function AdminPage() {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE ?? 'http://127.0.0.1:8080';
  const [token, setToken] = useState('');
  const [telegramId, setTelegramId] = useState('');
  const [deltaGb, setDeltaGb] = useState('');
  const [reason, setReason] = useState('support');
  const [result, setResult] = useState<string | null>(null);

  async function submit() {
    const deltaBytes = String(Math.round(Number(deltaGb) * 1e9));
    const res = await fetch(`${apiBase}/admin/adjust`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ telegramId: Number(telegramId), deltaBytes, reason }),
    });
    const payload = await res.json();
    setResult(
      res.ok ? `ok, баланс: ${(Number(payload.balanceBytes) / 1e9).toFixed(2)} ГБ` : `ошибка: ${JSON.stringify(payload)}`,
    );
  }

  async function stats() {
    const res = await fetch(`${apiBase}/admin/stats`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await res.json();
    setResult(res.ok ? JSON.stringify(payload) : `ошибка: ${JSON.stringify(payload)}`);
  }

  return (
    <main className="wrap">
      <div className="card">
        <p className="label">Админ-токен</p>
        <input
          type="password"
          placeholder="ADMIN_TOKEN"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <p className="muted">Токен не сохраняется и не попадает в сборку.</p>
      </div>

      <div className="card">
        <p className="label">Корректировка баланса</p>
        <input placeholder="telegram id" value={telegramId} onChange={(e) => setTelegramId(e.target.value)} />
        <input
          placeholder="± гигабайты"
          inputMode="decimal"
          value={deltaGb}
          onChange={(e) => setDeltaGb(e.target.value)}
        />
        <input placeholder="причина" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn" onClick={() => void submit()}>
          Применить
        </button>
        <button className="btn secondary" onClick={() => void stats()}>
          Статистика
        </button>
        {result && (
          <p className="code" style={{ marginTop: 10 }}>
            {result}
          </p>
        )}
      </div>
    </main>
  );
}
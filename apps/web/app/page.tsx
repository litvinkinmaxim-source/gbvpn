'use client';

import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';

/** Local copy of the display helpers: keeps the client bundle free of the
 *  workspace package (whose links/encoding code is server-side only). */
const GB = 1_000_000_000n;
const MB = 1_000_000n;

function formatBytes(bytes: bigint): string {
  if (bytes >= GB) {
    const value = Number(bytes) / 1e9;
    return `${value < 10 ? value.toFixed(2) : value.toFixed(1)}`.replace(/\.?0+$/, '') + ' ГБ';
  }
  if (bytes >= MB) return `${(Number(bytes) / 1e6).toFixed(1)}`.replace(/\.?0+$/, '') + ' МБ';
  return `${bytes} Б`;
}

interface Cabinet {
  telegramId: string;
  state: string;
  balanceBytes: string;
  usedBytes: string;
  uploadedBytes: string;
  subUrl: string;
  packages: { code: string; title: string; gbBytes: string; bonusPercent: number; priceStars: number }[];
  orders: { id: string; packageCode: string; amount: number; status: string; createdAt: string }[];
}

declare global {
  interface Window {
    Telegram?: { WebApp?: { initData: string; ready?: () => void; expand?: () => void } };
  }
}

export default function CabinetPage() {
  const [cabinet, setCabinet] = useState<Cabinet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const botName = process.env.NEXT_PUBLIC_BOT_NAME ?? 'gbvpn_bot';

  useEffect(() => {
    window.Telegram?.WebApp?.ready?.();
    window.Telegram?.WebApp?.expand?.();
  }, []);

  useEffect(() => {
    const initData = window.Telegram?.WebApp?.initData ?? '';
    if (!initData) {
      setError('Откройте кабинет из Telegram-бота (мини-приложение).');
      return;
    }
    fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    })
      .then(async (res) => {
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error ?? 'failed');
        setCabinet(payload as Cabinet);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (cabinet?.subUrl) {
      QRCode.toDataURL(cabinet.subUrl, { width: 220, margin: 1, color: { light: '#ffffff' } })
        .then(setQr)
        .catch(() => setQr(null));
    }
  }, [cabinet?.subUrl]);

  const balance = useMemo(
    () => (cabinet ? BigInt(cabinet.balanceBytes) : 0n),
    [cabinet],
  );

  if (error) {
    return (
      <main className="wrap">
        <div className="card">
          <p className="label">Ошибка</p>
          <p>{error}</p>
          <a className="btn" href={`https://t.me/${botName}`}>
            Открыть бота
          </a>
        </div>
      </main>
    );
  }

  if (!cabinet) {
    return (
      <main className="wrap">
        <div className="card">Загрузка…</div>
      </main>
    );
  }

  return (
    <main className="wrap">
      <div className="card">
        <p className="label">Осталось трафика</p>
        <div className={`balance ${balance < 300_000_000n ? 'warn' : ''}`}>
          {formatBytes(balance)}
        </div>
        <p className="muted">Оплата за скачанные гигабайты · 1 ГБ = 10⁹ байт</p>
        <a className="btn" href={`https://t.me/${botName}?start=cabinet`}>
          Пополнить в боте
        </a>
      </div>

      <div className="card">
        <p className="label">Расход</p>
        <div className="row">
          <span>Скачано (тарифицируется)</span>
          <span>{formatBytes(BigInt(cabinet.usedBytes))}</span>
        </div>
        <div className="row">
          <span>Загружено (бесплатно)</span>
          <span>{formatBytes(BigInt(cabinet.uploadedBytes))}</span>
        </div>
        {cabinet.state === 'depleted' && (
          <p className="warn">Доступ отключён: баланс на нуле. Пополните трафик, чтобы включить снова.</p>
        )}
      </div>

      <div className="card">
        <p className="label">Пакеты</p>
        {cabinet.packages.map((p) => (
          <div className="row" key={p.code}>
            <span>
              {p.title}
              {p.bonusPercent > 0 && <span className="muted"> +{p.bonusPercent}% бонус</span>}
            </span>
            <span>⭐ {p.priceStars}</span>
          </div>
        ))}
        <p className="muted">Оплата — в боте, командa /buy.</p>
      </div>

      <div className="card">
        <p className="label">Подключение</p>
        {qr && (
          <div className="qr">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt="QR подписки" width={220} height={220} />
          </div>
        )}
        <div className="code">{cabinet.subUrl}</div>
        <button
          className="btn secondary"
          onClick={() => void navigator.clipboard.writeText(cabinet.subUrl)}
        >
          Скопировать ссылку подписки
        </button>
        <a className="btn secondary" href={`hiddify://import/${encodeURIComponent(cabinet.subUrl)}`}>
          Импорт в Hiddify
        </a>
        <p className="muted">
          Клиент сам выбирает рабочий профиль: Reality → CDN → UDP. Остаток видно в приложении.
        </p>
      </div>

      {cabinet.orders.length > 0 && (
        <div className="card">
          <p className="label">Последние платежи</p>
          {cabinet.orders.slice(0, 5).map((o) => (
            <div className="row" key={o.id}>
              <span>{o.packageCode}</span>
              <span className="muted">
                {o.status} · {new Date(o.createdAt).toLocaleDateString('ru-RU')}
              </span>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
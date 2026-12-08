import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import Script from 'next/script';

export const metadata: Metadata = {
  title: 'Личный кабинет · GB VPN',
  description: 'Оплата за полученные гигабайты',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru">
      <head>
        <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
      </head>
      <body>{children}</body>
    </html>
  );
}
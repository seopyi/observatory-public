import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '개인 세계 관측소',
  description:
    '세계의 구조적 변화와 자본시장, 현장 관찰을 연결해 판단을 축적하는 개인 시스템',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body className="antialiased">{children}</body>
    </html>
  );
}

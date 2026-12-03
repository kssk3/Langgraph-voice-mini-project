import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "음성 메모 → 메일 초안",
  description: "음성 메모를 올리면 받는 사람·제목·본문을 정리한 메일 초안을 만들어 줍니다.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}

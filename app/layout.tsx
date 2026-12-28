import type { Metadata } from "next";
import "./style.css";
export const metadata: Metadata = { title: "Threads Outreach", description: "Исследование публичных обсуждений Threads и подготовка ответов" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="ru"><body>{children}</body></html>; }

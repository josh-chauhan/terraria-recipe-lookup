import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Terraria Recipe Lookup",
  description: "Search Terraria items, recipes, and ingredient trees from the official wiki data.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

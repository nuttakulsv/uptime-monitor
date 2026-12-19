import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pulsewatch — Website monitoring",
  description: "Monitor availability, response times, and incidents across your client websites.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}

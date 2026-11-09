import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/700.css";
import { config } from "@/config";
import "./globals.css";

export const metadata: Metadata = {
  title: "Evenly",
  description: "Splitwise records who owes what. Evenly collects it.",
  applicationName: "Evenly",
  appleWebApp: { capable: true, title: "Evenly", statusBarStyle: "black-translucent" },
  robots: { index: false, follow: false },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: "#0b0b0c",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        {config.testModeOnly && <div className="test-banner">Test mode · no real money moves</div>}
        {children}
      </body>
    </html>
  );
}

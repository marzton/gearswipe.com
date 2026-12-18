import type { Metadata } from "next";
import { fontVariables } from "@/lib/fonts";
import "./globals.css";
import { CartSprayOverlay } from "@/components/cart-spray";

export const metadata: Metadata = {
  title: {
    default: "GearSwipe — Quality survives the swipe.",
    template: "%s — GearSwipe",
  },
  description:
    "GearSwipe finds products worth owning, tests what marketing doesn't, and revisits them after the hype is gone.",
  other: {
    "google-adsense-account": "ca-pub-5105781580031290",
    "facebook-domain-verification": "adn6juuah7w36660w02uaq1gx905py",
  },
};

export const viewport = {
  themeColor: "#111111",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${fontVariables} antialiased`}>
        {children}
        <CartSprayOverlay />
      </body>
    </html>
  );
}

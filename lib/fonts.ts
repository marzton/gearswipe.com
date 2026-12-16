import { IBM_Plex_Mono, IBM_Plex_Sans, Oswald } from "next/font/google";

// The GearSwipe brand system, loaded once at the root so every route shares
// it instead of each page pulling its own copy (or falling back to system
// fonts, as most pages did before this file existed).
export const oswald = Oswald({
  variable: "--font-oswald",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const fontVariables = `${oswald.variable} ${plexSans.variable} ${plexMono.variable}`;

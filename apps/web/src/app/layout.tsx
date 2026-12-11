import type { Metadata } from "next";
import { DM_Sans } from "next/font/google";
import { GeistMono } from "geist/font/mono";
import { cn } from "@/lib/utils";
import "./globals.css";

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-dm-sans",
});

export const metadata: Metadata = {
  title: {
    default: "Hextrail",
    template: "%s | Hextrail",
  },
  description: "Local-first AI agent observability and debugging.",
  icons: {
    icon: "/icon.svg",
  },
};

/**
 * Root layout.
 *
 * Deliberately knows nothing about the session. It renders only the document
 * shell — `<html>`, `<body>`, fonts — so its output is identical for every
 * visitor. Anything session-dependent lives in a nested layout under a route
 * group, which is what keeps the two render trees from disagreeing.
 *
 * This used to call `getSession()` and render the dashboard shell for
 * everyone. That meant `/login` rendered a sidebar for a signed-out visitor,
 * and because the root layout's output depended on a cookie, the server HTML
 * and the client's first render could differ — a hydration mismatch with no
 * way to fix it except by removing the session read from here.
 */
const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem("hextrail-theme-mode");var marketing=location.pathname==="/"||location.pathname.indexOf("/landing")===0;var d=m==="dark"?true:m==="light"?false:!marketing;document.documentElement.classList.toggle("dark",d);document.documentElement.removeAttribute("data-theme");}catch(e){document.documentElement.classList.add("dark");}})();`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("font-sans", dmSans.variable, GeistMono.variable)}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

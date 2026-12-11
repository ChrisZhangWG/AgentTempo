import type { Metadata } from "next";
import "./globals.css";
// One board stylesheet replaces the former studio / session-signals / polish /
// microinteractions / studio-workspace layers. See tempo.css for the tokens.
import "./tempo.css";

export const metadata: Metadata = {
  title: "AgentTempo — Workstreams and Agent Status",
  description: "A local, human-first workspace for coordinating multiple Codex sessions.",
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body id="studio-app"
        className="antialiased"
      >
        {children}
      </body>
    </html>
  );
}

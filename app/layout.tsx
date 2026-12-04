import type { Metadata } from "next";
import { Nunito, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-nunito",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Just Monika — Chat",
  description:
    "Converse com a Monika na sala espacial de Doki Doki Literature Club usando NVIDIA Nemotron.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={`${nunito.variable} ${jetbrainsMono.variable}`}>
      <body className="font-[family-name:var(--font-nunito)] antialiased select-none">
        {children}
      </body>
    </html>
  );
}

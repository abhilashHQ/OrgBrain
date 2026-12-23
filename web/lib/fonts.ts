import { Funnel_Display, Funnel_Sans, Spline_Sans_Mono } from "next/font/google"

const display = Funnel_Display({ subsets: ["latin"], variable: "--font-funnel-display", display: "swap" })
const sans = Funnel_Sans({ subsets: ["latin"], variable: "--font-funnel-sans", display: "swap" })
const mono = Spline_Sans_Mono({ subsets: ["latin"], variable: "--font-spline-mono", display: "swap" })

/** Class names that put orgbrain's three type families on <html>. */
export const orgbrainFonts = `${display.variable} ${sans.variable} ${mono.variable}`

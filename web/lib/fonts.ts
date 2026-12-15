import { Inter, Pixelify_Sans } from "next/font/google"
import localFont from "next/font/local"

// The woff2 is fetched by scripts/fetch-fonts.mjs before dev and build; see that file for why it isn't committed.
export const generalSans = localFont({
  src: "./fonts/GeneralSans-Variable.woff2",
  weight: "200 700",
  variable: "--font-general-sans",
  display: "swap",
})

export const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" })

export const pixelify = Pixelify_Sans({ subsets: ["latin"], weight: ["500"], variable: "--font-pixelify" })

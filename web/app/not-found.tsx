import Link from "next/link"

import { AuthPage } from "@/components/ob/auth-card"

export default function NotFound() {
  return (
    <AuthPage wide>
      <h1>There’s nothing at this address</h1>
      <p className="p">The page moved, or it was never written down.</p>
      <Link href="/" className="btn pri lg">Back to chat</Link>
    </AuthPage>
  )
}

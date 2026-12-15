import { AuthCard } from "@/components/ob/auth-card"

export default async function Page({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params
  return <AuthCard mode="invite" token={token} />
}

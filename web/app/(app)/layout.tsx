import { Shell } from "@/components/ob/shell"
import "./orgbrain.css"

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="ob shell">
      <Shell>{children}</Shell>
    </div>
  )
}

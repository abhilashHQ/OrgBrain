import { OrgbrainError, type ConnectorKind, type Device, type Flow, type OrgbrainClient, type Role } from "@/lib/orgbrain"

export function connectScopes(kind: ConnectorKind, role: Role) {
  return kind.scopes.filter((scope) => scope === "personal" || role === "admin")
}

export function connectorApp(kind: string) {
  if (kind === "github_pat") return "github"
  return kind === "gmail" || kind === "google_drive" ? "google" : kind
}

/** The app a connector kind fills. GitHub has two ways in and is one app on the page. */
export function appOf(kind: string) {
  return kind === "github_pat" ? "github" : kind
}

export function watchDevice(device: Device, poll: OrgbrainClient["connectionFlow"], done: (flow: Flow) => void) {
  const controller = new AbortController()
  const interval = device.interval * 1000
  let timer = setTimeout(check, interval)
  const expiry = setTimeout(() => finish({ status: "expired" }), device.expires_in * 1000)

  function stop() {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(expiry)
  }

  function finish(flow: Flow) {
    if (controller.signal.aborted) return
    stop()
    done(flow)
  }

  async function check() {
    try {
      const result = await poll(device.flow_id, controller.signal)
      if (result.status !== "pending") finish(result)
      else if (!controller.signal.aborted) timer = setTimeout(check, interval)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof TypeError || (error instanceof OrgbrainError && error.status >= 500)) {
        timer = setTimeout(check, interval)
      } else {
        finish({ status: "failed", error: "poll_failed" })
      }
    }
  }

  return stop
}

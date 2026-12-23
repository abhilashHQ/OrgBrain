"use client"

import { X } from "lucide-react"
import { useEffect, useState, type FormEvent, type ReactNode } from "react"

import { Avatar, CopyValue, RoleSelect, Skeleton } from "@/components/ob/bits"
import { errorText, sentence, shortDate } from "@/lib/format"
import { useMe } from "@/lib/identity"
import { orgbrain, type Invite, type Member, type Role, type Token } from "@/lib/orgbrain"

export function Section({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <section className="set" aria-label={title}>
      <div>
        <h2>{title}</h2>
        <p>{about}</p>
      </div>
      <div>{children}</div>
    </section>
  )
}

function useSaving() {
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function save(action: () => Promise<void>) {
    setError("")
    setBusy(true)
    try {
      await action()
    } catch (e) {
      setError(errorText(e, "Couldn’t save. Try again."))
    } finally {
      setBusy(false)
    }
  }
  return { error, setError, busy, save }
}

const LOAD_ERROR = "Couldn’t load this. Reload the page to try again."

export function Members() {
  const { user } = useMe()
  const [members, setMembers] = useState<Member[] | null>(null)
  const { error, setError, busy, save } = useSaving()

  useEffect(() => {
    let live = true
    orgbrain.members().then((rows) => live && setMembers(rows)).catch(() => live && setError(LOAD_ERROR))
    return () => {
      live = false
    }
  }, [setError])

  function change(member: Member, role?: Role) {
    void save(async () => {
      if (role) await orgbrain.setRole(member.id, role)
      else await orgbrain.removeMember(member.id)
      if (member.id === user.id) {
        window.location.reload()
        return
      }
      setMembers(await orgbrain.members())
    })
  }

  return (
    <Section title="Members" about="Admins approve notes, connect apps and invite people.">
      {error ? <p className="er" role="alert">{error}</p> : null}
      {members ? (
        <fieldset disabled={busy} className="min-w-0">
          <ul className="list">
            {members.map((member) => (
              <li key={member.id} className="pr">
                <Avatar name={member.name} />
                <div className="grow">
                  <b className="t">{member.name}{member.id === user.id ? " (you)" : ""}</b>
                  <p className="t">{member.email}</p>
                </div>
                <RoleSelect label={`Role for ${member.name}`} role={member.role} onChange={(role) => change(member, role)} />
                <button type="button" className="ib" aria-label={`Remove ${member.name}`} onClick={() => change(member)}>
                  <X className="i" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : error ? null : <Skeleton rows={[72, 54]} />}
    </Section>
  )
}

export function Invites() {
  const [invites, setInvites] = useState<Invite[] | null>(null)
  const [role, setRole] = useState<Role>("member")
  const [link, setLink] = useState("")
  const { error, setError, busy, save } = useSaving()

  useEffect(() => {
    let live = true
    orgbrain.invites().then((rows) => live && setInvites(rows)).catch(() => live && setError(LOAD_ERROR))
    return () => {
      live = false
    }
  }, [setError])

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const email = String(new FormData(form).get("email"))
    void save(async () => {
      setLink((await orgbrain.invite(email, role)).url)
      form.reset()
      setInvites(await orgbrain.invites())
    })
  }

  return (
    <Section title="Invites" about="Links work once and expire after 7 days.">
      {error ? <p className="er" role="alert">{error}</p> : null}
      <form className="ln" onSubmit={create}>
        <input name="email" type="email" aria-label="Invite email" placeholder="teammate@company.com" required />
        <RoleSelect label="Invite role" role={role} onChange={setRole} />
        <button className="btn pri" disabled={busy}>Create link</button>
      </form>
      {link ? <CopyValue key={link} value={link} label="Send this link to your teammate" /> : null}
      {invites ? (
        <ul className="list">
          {invites.map((invite) => (
            <li key={invite.token_hash} className="pr">
              <div className="grow">
                <b className="t">{invite.email}</b>
                <p>{sentence(invite.role)}, expires {shortDate(invite.expires_at)}</p>
              </div>
              <button type="button" className="btn sec" disabled={busy} aria-label={`Revoke the invite for ${invite.email}`}
                onClick={() => save(async () => {
                  await orgbrain.revokeInvite(invite.token_hash)
                  setLink("")
                  setInvites(await orgbrain.invites())
                })}>
                Revoke
              </button>
            </li>
          ))}
          {invites.length ? null : <li className="pr muted">No pending invites</li>}
        </ul>
      ) : null}
    </Section>
  )
}

export function Tokens() {
  const [tokens, setTokens] = useState<Token[] | null>(null)
  const [secret, setSecret] = useState("")
  const { error, setError, busy, save } = useSaving()

  useEffect(() => {
    let live = true
    orgbrain.tokens().then((rows) => live && setTokens(rows)).catch(() => live && setError(LOAD_ERROR))
    return () => {
      live = false
    }
  }, [setError])

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const name = String(new FormData(form).get("name"))
    void save(async () => {
      setSecret((await orgbrain.createToken(name)).token)
      form.reset()
      setTokens(await orgbrain.tokens())
    })
  }

  return (
    <Section title="API tokens" about="For MCP clients and scripts. A token can search what you can.">
      {error ? <p className="er" role="alert">{error}</p> : null}
      <form className="ln" onSubmit={create}>
        <input name="name" aria-label="Token name" placeholder="Token name" required maxLength={128} />
        <button className="btn pri" disabled={busy}>Create token</button>
      </form>
      {secret ? <CopyValue key={secret} value={secret} label="Copy it now, you won’t see it again" /> : null}
      {tokens ? (
        <ul className="list">
          {tokens.map((token) => (
            <li key={token.id} className="pr">
              <div className="grow">
                <b className="t">{token.name}</b>
                <p>{token.last_used_at ? `Last used ${shortDate(token.last_used_at)}` : "Never used"}</p>
              </div>
              <button type="button" className="btn sec" disabled={busy} aria-label={`Revoke ${token.name}`}
                onClick={() => save(async () => {
                  await orgbrain.revokeToken(token.id)
                  setSecret("")
                  setTokens(await orgbrain.tokens())
                })}>
                Revoke
              </button>
            </li>
          ))}
          {tokens.length ? null : <li className="pr muted">No active tokens</li>}
        </ul>
      ) : null}
    </Section>
  )
}

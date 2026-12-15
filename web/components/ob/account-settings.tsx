"use client"

import { useEffect, useState, type FormEvent } from "react"

import { useMe } from "@/lib/identity"
import { orgbrain, type Invite, type Member, type Role, type Token } from "@/lib/orgbrain"

const PANEL = "ob-card mt-6 flex flex-col gap-4 p-6"
const ROW = "flex flex-wrap items-center gap-3 border-t border-ob-line pt-4"
const INPUT = "h-10 min-w-0 flex-1 rounded-[14px] bg-ob-panel px-3 max-sm:basis-full"
const ACTION = "ob-pill bg-ob-ink px-4 leading-10 font-medium text-white disabled:opacity-50"
const REMOVE = "text-[13px] text-ob-ink-2 underline underline-offset-2 hover:text-ob-error-ink"

function CopyValue({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState("")
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback("copied")
    } catch {
      setFeedback("select the text and copy it manually")
    }
  }
  return (
    <div className="ob-panel p-4">
      <label className="block text-[13px]">
        {label}
        <input readOnly value={value} onFocus={(e) => e.target.select()} className="ob-mono mt-2 w-full rounded-lg bg-ob-bg p-2" />
      </label>
      <button type="button" onClick={copy} className="mt-2 text-[13px] underline">copy</button>
      <span role="status" className="ml-2 text-[13px] text-ob-ink-2">{feedback}</span>
    </div>
  )
}

function RoleSelect({ label, role, onChange }: { label: string; role: Role; onChange: (role: Role) => void }) {
  return (
    <select aria-label={label} value={role} onChange={(e) => onChange(e.target.value as Role)}
      className="h-10 rounded-[12px] bg-ob-panel px-3 text-[13px]">
      <option value="member">member</option>
      <option value="admin">admin</option>
    </select>
  )
}

export function AccountSettings() {
  const { role, user } = useMe()
  const admin = role === "admin"
  const [members, setMembers] = useState<Member[]>([])
  const [invites, setInvites] = useState<Invite[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  const [inviteRole, setInviteRole] = useState<Role>("member")
  const [link, setLink] = useState("")
  const [secret, setSecret] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    const failed = () => live && setError("couldn't load account settings. reload to try again.")
    if (admin) {
      orgbrain.members().then((rows) => live && setMembers(rows)).catch(failed)
      orgbrain.invites().then((rows) => live && setInvites(rows)).catch(failed)
    }
    orgbrain.tokens().then((rows) => live && setTokens(rows)).catch(failed)
    return () => {
      live = false
    }
  }, [admin])

  async function save(action: () => Promise<void>) {
    setError("")
    setBusy(true)
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn't save. try again.")
    } finally {
      setBusy(false)
    }
  }

  function changeMember(member: Member, next?: Role) {
    void save(async () => {
      if (next) await orgbrain.setRole(member.id, next)
      else await orgbrain.removeMember(member.id)
      if (member.id === user.id) {
        window.location.reload()
        return
      }
      setMembers(await orgbrain.members())
    })
  }

  function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const email = String(new FormData(form).get("email"))
    void save(async () => {
      setLink((await orgbrain.invite(email, inviteRole)).url)
      form.reset()
      setInvites(await orgbrain.invites())
    })
  }

  function createToken(event: FormEvent<HTMLFormElement>) {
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
    <fieldset disabled={busy} className="min-w-0">
      {error ? <p role="alert" className="mt-5 text-ob-error-ink">{error}</p> : null}
      {admin ? (
        <>
          <section className={PANEL} aria-label="members">
            <h2 className="text-[16px] font-medium">members</h2>
            {members.map((member) => (
              <div key={member.id} className={ROW}>
                <div className="min-w-0 flex-1 max-sm:basis-full">
                  <p className="truncate">{member.name}{member.id === user.id ? " (you)" : ""}</p>
                  <p className="truncate text-[13px] text-ob-ink-2">{member.email}</p>
                </div>
                <RoleSelect label={`role for ${member.email}`} role={member.role} onChange={(next) => changeMember(member, next)} />
                <button type="button" className={REMOVE} onClick={() => changeMember(member)}>remove</button>
              </div>
            ))}
          </section>

          <section className={PANEL} aria-label="invites">
            <h2 className="text-[16px] font-medium">invites</h2>
            <form onSubmit={createInvite} className="flex flex-wrap gap-2">
              <input name="email" type="email" aria-label="invite email" placeholder="teammate@example.com" required className={INPUT} />
              <RoleSelect label="invite role" role={inviteRole} onChange={setInviteRole} />
              <button className={ACTION}>create link</button>
            </form>
            {link ? <CopyValue key={link} value={link} label="share this link with your teammate. it expires in 7 days." /> : null}
            {invites.length ? invites.map((invite) => (
              <div className={ROW} key={invite.token_hash}>
                <div className="min-w-0 flex-1">
                  <p className="truncate">{invite.email}</p>
                  <p className="text-[13px] text-ob-ink-2">{invite.role} · expires {new Date(invite.expires_at).toLocaleDateString()}</p>
                </div>
                <button type="button" className={REMOVE} onClick={() => save(async () => {
                  await orgbrain.revokeInvite(invite.token_hash)
                  setLink("")
                  setInvites(await orgbrain.invites())
                })}>revoke</button>
              </div>
            )) : <p className="ob-meta">no pending invites</p>}
          </section>
        </>
      ) : null}

      <section className={PANEL} aria-label="api tokens">
        <h2 className="text-[16px] font-medium">api tokens</h2>
        <form onSubmit={createToken} className="flex flex-wrap gap-2">
          <input name="name" aria-label="token name" placeholder="token name" required maxLength={128} className={INPUT} />
          <button className={ACTION}>create token</button>
        </form>
        {secret ? <CopyValue key={secret} value={secret} label="copy this token now. you won't see it again." /> : null}
        {tokens.length ? tokens.map((token) => (
          <div key={token.id} className={ROW}>
            <div className="min-w-0 flex-1">
              <p className="truncate">{token.name}</p>
              <p className="text-[13px] text-ob-ink-2">
                {token.last_used_at ? `last used ${new Date(token.last_used_at).toLocaleDateString()}` : "never used"}
              </p>
            </div>
            <button type="button" className={REMOVE} onClick={() => save(async () => {
              await orgbrain.revokeToken(token.id)
              setSecret("")
              setTokens(await orgbrain.tokens())
            })}>revoke</button>
          </div>
        )) : <p className="ob-meta">no active tokens in this workspace</p>}
      </section>
    </fieldset>
  )
}

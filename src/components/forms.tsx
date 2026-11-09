"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { requestCodeAction, resendCodeAction, saveNameAction, verifyCodeAction } from "@/app/actions/auth";
import { createGroupAction, inviteMemberAction, regenerateLinkAction } from "@/app/actions/groups";
import type { FormState } from "@/app/actions/result";

export function Submit({ children, className = "btn primary block" }: { children: React.ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending ? "Working…" : children}
    </button>
  );
}

function ErrorBox({ state }: { state: FormState }) {
  return state?.error ? (
    <p className="error" role="alert">
      {state.error}
    </p>
  ) : null;
}

export function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="linkbox">
      <input readOnly value={link} aria-label="Personal link" onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        className="btn sm primary"
        onClick={async () => {
          try {
            if (navigator.share) await navigator.share({ title: "Your Evenly link", url: link });
            else {
              await navigator.clipboard.writeText(link);
              setCopied(true);
            }
          } catch {
            /* share sheet closed */
          }
        }}
      >
        {copied ? "Copied" : "Share"}
      </button>
    </div>
  );
}

export function LoginForm() {
  const [state, action] = useActionState(requestCodeAction, undefined);
  const [dest, setDest] = useState("");
  return (
    <form action={action}>
      <ErrorBox state={state} />
      <label className="field">
        <span>Email or phone</span>
        <input className="input" name="destination" autoComplete="email" inputMode="email" placeholder="you@purdue.edu" value={dest} onChange={(e) => setDest(e.target.value)} required autoFocus />
      </label>
      <Submit>Send me a code</Submit>
    </form>
  );
}

export function VerifyForm({ destination }: { destination: string }) {
  const [state, action] = useActionState(verifyCodeAction, undefined);
  const [resent, resend] = useActionState(resendCodeAction, undefined);
  return (
    <>
      <form action={action}>
        <ErrorBox state={state} />
        <p className="muted" style={{ marginBottom: 16 }}>
          We sent a 6-digit code to <b style={{ color: "var(--text)" }}>{destination}</b>.
        </p>
        <label className="field">
          <span>Code</span>
          <input className="input code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus />
        </label>
        <Submit>Continue</Submit>
      </form>
      <form action={resend} className="mt">
        <ErrorBox state={resent} />
        {resent?.name === "sent" && <p className="muted" style={{ textAlign: "center", marginBottom: 8 }}>New code sent.</p>}
        <Submit className="btn ghost block">Send a new code</Submit>
      </form>
    </>
  );
}

export function NameForm() {
  const [state, action] = useActionState(saveNameAction, undefined);
  const [name, setName] = useState("");
  return (
    <form action={action}>
      <ErrorBox state={state} />
      <label className="field">
        <span>Your name</span>
        <input className="input" name="name" autoComplete="given-name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
      </label>
      <Submit>Continue</Submit>
    </form>
  );
}

export function NewGroupForm() {
  const [state, action] = useActionState(createGroupAction, undefined);
  const [name, setName] = useState("");
  return (
    <form action={action}>
      <ErrorBox state={state} />
      <label className="field">
        <span>Group name</span>
        <input className="input" name="name" placeholder="Apt 4B" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      <Submit>Create group</Submit>
    </form>
  );
}

export function InviteForm({ groupId }: { groupId: string }) {
  const [state, action] = useActionState(inviteMemberAction, undefined);
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  if (state?.link) {
    return (
      <div className="notice">
        <b>{state.name} is in.</b> Send them their personal link. It&apos;s shown only once, so share it now. Anyone with it can act as {state.name} in this group.
        <CopyLink link={state.link} />
        <button className="btn sm ghost mt" type="button" onClick={() => location.reload()}>
          Add someone else
        </button>
      </div>
    );
  }
  return (
    <form action={action}>
      <input type="hidden" name="groupId" value={groupId} />
      <ErrorBox state={state} />
      <div className="row">
        <label className="field">
          <span>Name</span>
          <input className="input" name="name" placeholder="Rahul" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
      </div>
      <label className="field">
        <span>Email or phone (optional — we&apos;ll send them their link)</span>
        <input className="input" name="contact" placeholder="rahul@purdue.edu or 765 555 0134" value={contact} onChange={(e) => setContact(e.target.value)} />
      </label>
      <Submit>Add to group</Submit>
    </form>
  );
}

export function RegenerateLinkForm({ memberId, name }: { memberId: string; name: string }) {
  const [state, action] = useActionState(regenerateLinkAction, undefined);
  if (state?.link) return <CopyLink link={state.link} />;
  return (
    <form action={action}>
      <input type="hidden" name="memberId" value={memberId} />
      <ErrorBox state={state} />
      <Submit className="btn sm">New link for {name}</Submit>
    </form>
  );
}

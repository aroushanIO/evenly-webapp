import Link from "next/link";
import { formatCents } from "@/lib/money";

const COLORS = ["#c8f135", "#7dd3fc", "#f9a8d4", "#fdba74", "#c4b5fd", "#86efac", "#fcd34d", "#a5b4fc"];

export function Avatar({ name, seed }: { name: string; seed: string }) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span className="avatar" style={{ background: COLORS[h % COLORS.length] }} aria-hidden>
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Logo() {
  return (
    <Link href="/" className="logo">
      <i />
      Evenly
    </Link>
  );
}

export function Back({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link className="back" href={href}>
      ‹ {children}
    </Link>
  );
}

/** + means the group owes them, − means they owe. */
export function Balance({ cents, size = "sm" }: { cents: number; size?: "sm" | "lg" }) {
  const cls = cents > 0 ? "owed" : cents < 0 ? "owe" : "muted";
  const label = cents > 0 ? "is owed" : cents < 0 ? "owes" : "even";
  if (size === "lg") return <span className={`display ${cls}`} style={{ fontSize: 34, fontWeight: 700 }}>{formatCents(Math.abs(cents))}</span>;
  return (
    <div className={`right ${cls}`}>
      {cents === 0 ? "$0.00" : formatCents(Math.abs(cents))}
      <small>{label}</small>
    </div>
  );
}

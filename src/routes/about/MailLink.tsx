// src/routes/about/MailLink.tsx
// Issue #161 — a mailto link whose visible text is the address itself, so
// the address can be read, copied, or typed into another mail client.
export function MailLink({ address }: { address: string }) {
  return <a href={`mailto:${address}`}>{address}</a>;
}

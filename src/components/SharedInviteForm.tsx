"use client";

import { useEffect, useRef } from "react";

export function AutoInviteForm({ action, token, kind, autoEnter }: {
  action: (data: FormData) => Promise<void>; token: string; kind: string; autoEnter: boolean;
}) {
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (autoEnter && !submitted.current) {
      submitted.current = true;
      form.current?.requestSubmit();
    }
  }, [autoEnter]);
  return <form ref={form} action={action} className="mt-6">
    <input type="hidden" name="token" value={token} />
    <input type="hidden" name="kind" value={kind} />
    <button type="submit" className="min-h-14 w-full rounded-2xl bg-accent px-5 py-3 text-sm font-black text-black transition hover:bg-accent-light">Entrar na pelada →</button>
  </form>;
}

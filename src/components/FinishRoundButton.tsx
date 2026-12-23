"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { CheckCircle2, X } from "@/components/icons";
import { finishRound } from "@/lib/actions/rounds";
import { useDialogViewport } from "@/lib/useDialogViewport";
import type { AppFeeConfig, ExpenseItem, PaymentRecipient } from "@/lib/actions/payments";

export function FinishRoundButton({ roundId, roundVersion, status, canManage, recipients = [], expenseItems = [], appFee, participantCount = 0, quickMode = false }: { roundId: string; roundVersion?: string; status: string; canManage: boolean; recipients?: PaymentRecipient[]; expenseItems?: ExpenseItem[]; appFee?: AppFeeConfig; participantCount?: number; quickMode?: boolean }) {
  const router = useRouter();
  const [expectedVersion, setExpectedVersion] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const [pix, setPix] = useState("");
  const [paymentTotal, setPaymentTotal] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<string[]>([]);
  useDialogViewport(open, () => !loading && setOpen(false));

  if (status === "finished") {
    return (
      <div className="mt-6 space-y-2">
        <div className="w-full bg-surface border border-accent/20 text-accent font-bold py-4 rounded-xl flex items-center justify-center gap-2">
          <CheckCircle2 className="w-5 h-5" />
          Rodada Encerrada
        </div>
        <Link
          href={`/pagamentos?rodada=${roundId}`}
          className="block text-center text-xs font-bold text-muted hover:text-accent"
        >
          Ver pagamentos desta rodada
        </Link>
      </div>
    );
  }

  if (!canManage) return null;

  async function handleFinish() {
    if (!pix.trim() && !recipientId) {
      setError("Informe a chave PIX antes de encerrar a rodada.");
      return;
    }
    const total = Number(paymentTotal.replace(",", "."));
    if (!Number.isFinite(total) || total <= 0) {
      setError("Informe o valor total da pelada.");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const result = await finishRound(
        roundId, pix, total, { id: recipientId || null, name: recipientName || null },
        { expenseItemIds: selectedExpenseIds, expectedVersion },
      );
      if (!result.success) {
        setError(result.error || "Não foi possível encerrar a rodada.");
        return;
      }
      setOpen(false);
      if ("archived" in result && result.archived) router.push("/lobby?archived=1");
      else router.refresh();
    } catch {
      setError("Não foi possível confirmar o encerramento. Confira o status da rodada antes de tentar novamente.");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button
        onClick={() => { setExpectedVersion(roundVersion); setOpen(true); }}
        className="w-full mt-6 bg-surface border border-danger/30 hover:bg-danger/10 text-danger font-bold py-4 rounded-xl transition-all active:scale-[0.98] flex items-center justify-center gap-2"
      >
        <CheckCircle2 className="w-5 h-5" />
        Encerrar Rodada
      </button>

      {open && typeof document !== "undefined" && createPortal(
        <div className="mobile-dialog-backdrop bg-black/75 backdrop-blur-sm animate-fade-in" onMouseDown={(event) => event.target === event.currentTarget && !loading && setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="finish-round-title" className="mobile-dialog-panel mobile-dialog-scroll max-w-md rounded-2xl border border-border bg-surface p-4 shadow-2xl animate-fade-in-up sm:p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="finish-round-title" className="text-lg font-black text-foreground">Encerrar a rodada?</h2>
                <p className="mt-1 text-xs leading-5 text-muted">
                  {quickMode
                    ? "O placar e os scouts ficarão no histórico temporário. Informe o PIX para organizar os pagamentos; a sessão será excluída em até 7 dias, ou 3 dias após todos pagarem."
                    : "Os pontos serao consolidados. Informe o PIX de quem vai receber o valor da pelada."}
                </p>
              </div>
              <button onClick={() => setOpen(false)} disabled={loading} aria-label="Fechar" className="rounded-full p-2 text-muted hover:bg-surface-hover">
                <X className="h-5 w-5" />
              </button>
            </div>

            <label htmlFor="payment-pix" className="mt-5 block text-xs font-bold uppercase tracking-wider text-muted">Chave PIX</label>
            {recipients.length > 0 && <label className="mt-2 block text-xs font-bold uppercase tracking-wider text-muted">PIX cadastrado<select value={recipientId} onChange={(event) => { const value = event.target.value; setRecipientId(value); const selected = recipients.find((item) => item.id === value); if (selected) { setPix(selected.pix_key); setRecipientName(selected.name); } }} className="mt-2 w-full rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground"><option value="">Digitar outro PIX</option>{recipients.filter((item) => item.is_active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
            {!recipientId && <label className="mt-3 block text-xs font-bold uppercase tracking-wider text-muted">Nome de quem recebe<input value={recipientName} onChange={(event) => setRecipientName(event.target.value)} placeholder="Ex.: João Silva" className="mt-2 w-full rounded-xl border border-border bg-background px-4 py-3 text-sm normal-case text-foreground outline-none focus:border-accent" /></label>}
            <input
              id="payment-pix"
              value={pix}
              onChange={(event) => setPix(event.target.value)}
              disabled={Boolean(recipientId)}
              placeholder="CPF, telefone, e-mail ou chave aleatoria"
              maxLength={200}
              className="mt-2 w-full rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground outline-none focus:border-accent"
            />

            <label htmlFor="payment-total" className="mt-4 block text-xs font-bold uppercase tracking-wider text-muted">Valor total da pelada</label>
            <div className="relative mt-2">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted">R$</span>
              <input
                id="payment-total"
                type="number"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                value={paymentTotal}
                onChange={(event) => setPaymentTotal(event.target.value)}
                placeholder="0,00"
                className="w-full rounded-xl border border-border bg-background py-3 pl-12 pr-4 text-sm text-foreground outline-none focus:border-accent"
              />
            </div>

            {appFee && appFee.amountPerPlayer > 0 && <div className="mt-4 rounded-xl border border-accent/25 bg-accent/5 p-3 text-xs text-muted"><strong className="block text-foreground">Custo do app</strong><span>{participantCount} jogador{participantCount === 1 ? "" : "es"} × R$ {appFee.amountPerPlayer.toFixed(2).replace(".", ",")} = <b className="text-accent">R$ {(participantCount * appFee.amountPerPlayer).toFixed(2).replace(".", ",")}</b></span></div>}

            {expenseItems.length > 0 && <fieldset className="mt-5 space-y-2"><legend className="text-xs font-bold uppercase tracking-wider text-muted">Itens extras desta rodada</legend><p className="text-[11px] leading-5 text-muted">Selecione quantos quiser. Uma parcela de cada item será dividida entre os {participantCount} participantes.</p>{expenseItems.map((item) => { const checked = selectedExpenseIds.includes(item.id); const installmentAmount = Number(item.total_amount) / item.installment_count; return <label key={item.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${checked ? "border-accent bg-accent/5" : "border-border bg-background"}`}><input type="checkbox" checked={checked} onChange={() => setSelectedExpenseIds((current) => checked ? current.filter((id) => id !== item.id) : [...current, item.id])} className="mt-1 accent-[var(--color-accent)]" /><span className="min-w-0 flex-1"><strong className="block text-sm text-foreground">{item.name}</strong><span className="mt-1 block text-[11px] text-muted">Parcela {item.paid_installments + 1}/{item.installment_count} · R$ {installmentAmount.toFixed(2).replace(".", ",")} · PIX de {item.recipient?.name || "destinatário"}</span>{participantCount > 0 && <span className="mt-1 block text-[11px] font-bold text-accent">aprox. R$ {(installmentAmount / participantCount).toFixed(2).replace(".", ",")} por jogador</span>}</span></label>; })}</fieldset>}

            {error && <p role="alert" className="mt-3 rounded-lg bg-danger/10 p-3 text-xs font-bold text-danger">{error}</p>}

            <div className="mt-5 grid grid-cols-2 gap-3">
              <button onClick={() => setOpen(false)} disabled={loading} className="rounded-xl border border-border py-3 text-sm font-bold text-foreground disabled:opacity-50">
                Cancelar
              </button>
              <button onClick={handleFinish} disabled={loading} className="rounded-xl bg-danger py-3 text-sm font-bold text-white disabled:opacity-50">
                {loading ? "Encerrando..." : "Confirmar"}
              </button>
            </div>
          </div>
        </div>, document.body
      )}
    </>
  );
}

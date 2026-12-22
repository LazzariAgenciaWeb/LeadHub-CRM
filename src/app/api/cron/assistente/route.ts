import { NextRequest, NextResponse } from "next/server";
import { dispatchDueReminders, sendDailySummaries, sendEveningDigests } from "@/lib/personal-assistant/reminders";
import { expireStaleHotTasks } from "@/lib/leads/expire-hot-tasks";
import { runContextQueue, runContextWatch } from "@/lib/personal-assistant/context";

/**
 * GET/POST /api/cron/assistente
 *
 * Assistente pessoal:
 *   - (sempre) dispara lembretes vencidos (AssistantNote) → WhatsApp + push
 *   - (sem mode) pesquisa de contexto dos itens recém-anotados ("O que encontrei")
 *   - (sem mode) reavalia itens já pesquisados quando chega novidade (mensagem, email, tarefa, pagamento)
 *   - (?mode=daily) resumo do dia por usuário, 1x/dia a partir das 8h (fuso do
 *     sistema); idempotente via Setting `assistant_daily_sent:<userId>`.
 *   - (?mode=daily) a partir das 17h, os avisos de rotina que sobraram na fila.
 *   - (?mode=daily) fecha "🔥 cliente abriu o link" com mais de 48h (expire-hot-tasks).
 *   - (?mode=daily&force=1) reenvia mesmo se já foi hoje (teste).
 *
 * Agendamento: start.sh chama a cada 60s sem mode (lembretes) e a cada 300s
 * com mode=daily. Respeita `Authorization: Bearer <CRON_SECRET>` se existir.
 */
async function handle(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${cronSecret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const mode = req.nextUrl.searchParams.get("mode");
  const force = req.nextUrl.searchParams.get("force") === "1";
  try {
    const reminders = await dispatchDueReminders();
    const daily = mode === "daily" ? await sendDailySummaries(force) : null;
    const evening = mode === "daily" ? await sendEveningDigests() : null;
    const hotTasks = mode === "daily" ? await expireStaleHotTasks() : null;
    // Só na chamada de 60s: a de 5 min rodaria em paralelo com ela.
    const context = mode ? null : await runContextQueue().catch((e) => { console.error("[cron/assistente] contexto:", e); return null; });
    // Reavaliação por evento: só no que sobrou do orçamento deste minuto.
    const watch = mode || !context ? null : await runContextWatch(2 - context.researched - context.failed).catch((e) => { console.error("[cron/assistente] vigia:", e); return null; });
    return NextResponse.json({ ok: true, reminders, daily, evening, hotTasks, context, watch });
  } catch (e: any) {
    console.error("[cron/assistente]", e);
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;

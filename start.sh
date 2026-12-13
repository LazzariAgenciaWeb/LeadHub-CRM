#!/bin/sh
set -e

echo "⏳ Applying database migrations..."
node /app/node_modules/prisma/build/index.js db push --skip-generate --accept-data-loss 2>/dev/null || \
  node /app/node_modules/.bin/prisma db push --skip-generate --accept-data-loss 2>/dev/null || \
  echo "⚠️  Could not run prisma db push — skipping (schema may already be up to date)"

# Backfill de módulos → exceções da assinatura.
# Precisa rodar ANTES de o servidor atender: `assertModule` deixou de olhar os
# Company.module* e passou a usar só plano + exceções, então empresa cujo acesso
# vinha de flag manual perderia o módulo no primeiro request. Idempotente:
# só grava onde a flag diverge do plano e nunca sobrescreve exceção existente.
# Roda contra o servidor já no ar (sleep curto) — a janela é de segundos.
(
  sleep 12
  echo "[Backfill módulos] iniciando..."
  if [ -n "$CRON_SECRET" ]; then
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/migrate-module-exceptions" \
      -H "Authorization: Bearer ${CRON_SECRET}" --max-time 120 2>&1)
  else
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/migrate-module-exceptions" --max-time 120 2>&1)
  fi
  echo "[Backfill módulos] $RES"
) &

# Backfill de acesso ao sistema (2026-08-26): `hasSystemAccess`/`fullSystemAccess`
# viraram default true, mas `db push` não mexe em linha existente — sem isto o
# cliente cadastrado antes continuaria preso ao Meu Espaço. Idempotente.
(
  sleep 18
  echo "[Backfill acesso] iniciando..."
  if [ -n "$CRON_SECRET" ]; then
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-acesso-cliente" \
      -H "Authorization: Bearer ${CRON_SECRET}" --max-time 120 2>&1)
  else
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-acesso-cliente" --max-time 120 2>&1)
  fi
  echo "[Backfill acesso] $RES"
) &

# Backfill do modo de atendimento (2026-08-29): o modo virou cache derivado do
# plano, mas antes só era aplicado quando o plano MUDAVA — e o select do
# cadastro da empresa nunca gravava. Empresa com plano de Caixa de Entrada
# completa ficava presa em VISAO e o cliente não conseguia enviar mensagem.
# Idempotente: só toca em quem diverge do default do plano.
(
  sleep 24
  echo "[Backfill modo atendimento] iniciando..."
  if [ -n "$CRON_SECRET" ]; then
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-modo-atendimento" \
      -H "Authorization: Bearer ${CRON_SECRET}" --max-time 180 2>&1)
  else
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-modo-atendimento" --max-time 180 2>&1)
  fi
  echo "[Backfill modo atendimento] $RES"
) &

# Backfill de despedidas (2026-10-22): conversa em que o cliente só agradeceu/
# se despediu DEPOIS da nossa resposta deixa de contar como "esperando resposta".
# Idempotente.
(
  sleep 30
  echo "[Backfill despedidas] iniciando..."
  RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-despedidas" \
    ${CRON_SECRET:+-H "Authorization: Bearer ${CRON_SECRET}"} --max-time 300 2>&1)
  echo "[Backfill despedidas] $RES"
) &

# Backfill do integrationId nos dados de marketing (2026-09-08): as tabelas de
# GA4/Search Console/Meu Negócio passaram a carregar QUAL conexão gerou cada
# linha (é o que permite 2+ propriedades por empresa). O `db push` cria a coluna
# com o default 'legacy'; este passo adota o histórico na conexão certa onde a
# empresa tem uma só daquele provider — sem ele o seletor de propriedade do
# relatório apareceria vazio pra todo cliente antigo. Idempotente.
(
  sleep 30
  echo "[Backfill integrationId marketing] iniciando..."
  if [ -n "$CRON_SECRET" ]; then
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-integration-id" \
      -H "Authorization: Bearer ${CRON_SECRET}" --max-time 300 2>&1)
  else
    RES=$(curl -s -X POST "http://localhost:3000/api/admin/backfill-integration-id" --max-time 300 2>&1)
  fi
  echo "[Backfill integrationId marketing] $RES"
) &

# Helper de curl que adiciona Authorization SE CRON_SECRET estiver definido.
# Antes mandávamos -H "" quando o secret estava vazio — curl quebra silenciosamente
# com header vazio, fazendo as cron pararem sem aviso.
cron_curl() {
  if [ -n "$CRON_SECRET" ]; then
    curl -s -H "Authorization: Bearer ${CRON_SECRET}" "$@"
  else
    curl -s "$@"
  fi
}

# Inicia sync BDR em background: aguarda 60s para o servidor subir, depois roda a cada 24h
if [ -n "$BDR_SYNC_COMPANY_ID" ]; then
  echo "🔄 BDR Sync habilitado — sincronizará a cada 24h"
  (
    sleep 60
    while true; do
      echo "[BDR Sync] $(date) — iniciando sincronização..."
      curl -s -X POST "http://localhost:3000/api/sync/bdr" \
        -H "Authorization: Bearer ${SYNC_SECRET:-leadhub-sync-secret}" \
        -H "Content-Type: application/json" \
        --max-time 120 || echo "[BDR Sync] Falha na sincronização"
      echo "[BDR Sync] Próxima sincronização em 24h"
      sleep 86400
    done
  ) &
else
  echo "ℹ️  BDR_SYNC_COMPANY_ID não definido — sync BDR desabilitado"
fi

# Cron: SLA — move conversas OPEN → PENDING após o tempo configurado por empresa
# Frequência: a cada 90 segundos (config: SLA_INTERVAL_SECONDS)
SLA_INTERVAL_SECONDS="${SLA_INTERVAL_SECONDS:-90}"
echo "⏱️  Cron SLA habilitado — rodará a cada ${SLA_INTERVAL_SECONDS}s"
(
  sleep 30
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/sla" --max-time 30 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron SLA] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$SLA_INTERVAL_SECONDS"
  done
) &

# Cron: Mensagens agendadas (lembretes de reunião do agente IA)
# Frequência: a cada 2 minutos (config: SCHEDULED_MSGS_INTERVAL_SECONDS)
SCHEDULED_MSGS_INTERVAL_SECONDS="${SCHEDULED_MSGS_INTERVAL_SECONDS:-120}"
echo "📅 Cron Mensagens Agendadas habilitado — rodará a cada ${SCHEDULED_MSGS_INTERVAL_SECONDS}s"
(
  sleep 40
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/scheduled-messages" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Msgs Agendadas] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$SCHEDULED_MSGS_INTERVAL_SECONDS"
  done
) &

# Cron: Lembretes de aprovação de peças no grupo do cliente
# Frequência: a cada 15 minutos (config: APPROVAL_INTERVAL_SECONDS). A rota só
# dispara em dia útil, 9h–18h.
APPROVAL_INTERVAL_SECONDS="${APPROVAL_INTERVAL_SECONDS:-900}"
echo "✅ Cron Aprovações habilitado — rodará a cada ${APPROVAL_INTERVAL_SECONDS}s"
(
  sleep 70
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/aprovacoes" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Aprovações] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$APPROVAL_INTERVAL_SECONDS"
  done
) &

# Cron: Relatório mensal do cliente no grupo de WhatsApp
# A rota só envia no 1º dia útil do mês (até o dia 7), 9h–18h, uma vez por
# cliente. Frequência: a cada hora (config: CLIENT_REPORT_INTERVAL_SECONDS).
CLIENT_REPORT_INTERVAL_SECONDS="${CLIENT_REPORT_INTERVAL_SECONDS:-3600}"
echo "✅ Cron Relatório mensal habilitado — rodará a cada ${CLIENT_REPORT_INTERVAL_SECONDS}s"
(
  sleep 95
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/relatorio-mensal" --max-time 300 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Relatório mensal] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$CLIENT_REPORT_INTERVAL_SECONDS"
  done
) &

# Cron: Chamados resolvidos sem confirmação do cliente → fecha sozinho
# Prazo: 3 dias úteis (lib/ticket-confirm). Frequência: a cada 15 minutos
# (config: TICKET_CONFIRM_INTERVAL_SECONDS).
TICKET_CONFIRM_INTERVAL_SECONDS="${TICKET_CONFIRM_INTERVAL_SECONDS:-900}"
echo "✅ Cron Confirmação de chamados habilitado — rodará a cada ${TICKET_CONFIRM_INTERVAL_SECONDS}s"
(
  sleep 80
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/chamados-confirmacao" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Confirmação de chamados] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$TICKET_CONFIRM_INTERVAL_SECONDS"
  done
) &

# Cron: Cobrança — avisos e vencimento do anual no Pix (scope=pix: não mexe em trial/inadimplência)
# Frequência: a cada 6 horas (config: BILLING_INTERVAL_SECONDS).
BILLING_INTERVAL_SECONDS="${BILLING_INTERVAL_SECONDS:-21600}"
echo "💳 Cron Cobrança habilitado — rodará a cada ${BILLING_INTERVAL_SECONDS}s"
(
  sleep 110
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/billing?scope=pix" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Cobrança] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$BILLING_INTERVAL_SECONDS"
  done
) &

# Cron: Assistente pessoal — lembretes (a cada 60s) e resumo diário (a cada 5min,
# a rota só envia 1x/dia a partir das 8h). Config: ASSISTANT_INTERVAL_SECONDS
ASSISTANT_INTERVAL_SECONDS="${ASSISTANT_INTERVAL_SECONDS:-60}"
echo "🤖 Cron Assistente pessoal habilitado — lembretes a cada ${ASSISTANT_INTERVAL_SECONDS}s, resumo diário checado a cada 300s"
(
  sleep 50
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/assistente" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Assistente] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$ASSISTANT_INTERVAL_SECONDS"
  done
) &
(
  sleep 90
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/assistente?mode=daily" --max-time 300 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Assistente diário] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep 300
  done
) &

# Cron: Resgate de conversas paradas (agente de IA)
# Frequência: a cada 5 minutos (config: REVIVAL_INTERVAL_SECONDS)
REVIVAL_INTERVAL_SECONDS="${REVIVAL_INTERVAL_SECONDS:-300}"
echo "🎣 Cron Resgate de conversas habilitado — rodará a cada ${REVIVAL_INTERVAL_SECONDS}s"
(
  sleep 90
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/agent-revival" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Resgate] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$REVIVAL_INTERVAL_SECONDS"
  done
) &

# Cron: IA de etapas do CRM — lê a conversa do WhatsApp e sugere/aplica a etapa
# do lead (só empresas que ligaram em Configurações → CRM / Pipeline).
# Frequência: a cada 5 minutos (config: CRM_AI_STAGE_INTERVAL_SECONDS)
CRM_AI_STAGE_INTERVAL_SECONDS="${CRM_AI_STAGE_INTERVAL_SECONDS:-300}"
echo "🧭 Cron IA de etapas do CRM habilitado — rodará a cada ${CRM_AI_STAGE_INTERVAL_SECONDS}s"
(
  sleep 120
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/crm-ai-stage" --max-time 240 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron IA etapas] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$CRM_AI_STAGE_INTERVAL_SECONDS"
  done
) &

# Cron: Respostas com IA a comentários do Instagram — classifica/escreve a fila
# e publica o agendado em ritmo humano (teto por hora por conta).
# Frequência: a cada 60 segundos (config: IG_AI_REPLIES_INTERVAL_SECONDS)
IG_AI_REPLIES_INTERVAL_SECONDS="${IG_AI_REPLIES_INTERVAL_SECONDS:-60}"
echo "💬 Cron IA de comentários IG habilitado — rodará a cada ${IG_AI_REPLIES_INTERVAL_SECONDS}s"
(
  sleep 65
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/ig-ai-replies" --max-time 150 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron IA comentários IG] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$IG_AI_REPLIES_INTERVAL_SECONDS"
  done
) &

# Cron: Sync de instâncias — busca status real na Evolution e atualiza no banco
# Frequência: a cada 5 minutos (config: SYNC_INSTANCES_INTERVAL_SECONDS)
SYNC_INSTANCES_INTERVAL_SECONDS="${SYNC_INSTANCES_INTERVAL_SECONDS:-300}"
echo "🔄 Cron Sync Instâncias habilitado — rodará a cada ${SYNC_INSTANCES_INTERVAL_SECONDS}s (1ª execução em ~45s)"
(
  sleep 45
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/sync-instances" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron Sync Instâncias] $(date) — OK · $BODY"
    else
      echo "[Cron Sync Instâncias] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$SYNC_INSTANCES_INTERVAL_SECONDS"
  done
) &

# Cron: Sync de Marketing (GA4 + Search Console) — puxa dados de todas
# integrações ACTIVE com accountId definido. Roda 1x ao dia.
# Frequência: 24h (config: MARKETING_SYNC_INTERVAL_SECONDS)
MARKETING_SYNC_INTERVAL_SECONDS="${MARKETING_SYNC_INTERVAL_SECONDS:-86400}"
echo "📊 Cron Marketing Sync habilitado — rodará a cada ${MARKETING_SYNC_INTERVAL_SECONDS}s (1ª execução em ~120s)"
(
  sleep 120
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/marketing-sync" --max-time 600 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron Marketing Sync] $(date) — OK · $BODY"
    else
      echo "[Cron Marketing Sync] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$MARKETING_SYNC_INTERVAL_SECONDS"
  done
) &

# Cron: Bling Sync (ERP) — vincula cadastros por CNPJ e espelha contas a
# receber (boletos, baixas) + NFS-e no financeiro. Só age nas conexões com o
# sync automático LIGADO em Configurações → Bling (conectar não liga).
# Frequência: 30 min (config: BLING_SYNC_INTERVAL_SECONDS)
BLING_SYNC_INTERVAL_SECONDS="${BLING_SYNC_INTERVAL_SECONDS:-1800}"
echo "🧾 Cron Bling Sync habilitado — rodará a cada ${BLING_SYNC_INTERVAL_SECONDS}s (1ª execução em ~180s)"
(
  sleep 180
  while true; do
    RES=$(cron_curl -X GET "http://localhost:3000/api/cron/bling-sync" --max-time 600 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron Bling Sync] $(date) — OK · $BODY"
    else
      echo "[Cron Bling Sync] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$BLING_SYNC_INTERVAL_SECONDS"
  done
) &

# Cron: Email Marketing — processa fila de EmailRecipient PENDING das campanhas
# em SENDING, respeitando cadência (janela horária, dias da semana, quota/h).
# Frequência: a cada 60 segundos (config: EMAIL_WORKER_INTERVAL_SECONDS).
EMAIL_WORKER_INTERVAL_SECONDS="${EMAIL_WORKER_INTERVAL_SECONDS:-60}"
echo "📧 Cron Email Worker habilitado — rodará a cada ${EMAIL_WORKER_INTERVAL_SECONDS}s"
(
  sleep 75
  while true; do
    RES=$(cron_curl -X POST "http://localhost:3000/api/cron/email-worker" --max-time 300 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    if [ "$HTTP_CODE" != "200" ]; then
      echo "[Cron Email Worker] $(date) — falha HTTP $HTTP_CODE"
    fi
    sleep "$EMAIL_WORKER_INTERVAL_SECONDS"
  done
) &

# Cron: Meta Conversions API — reprocessa eventos PENDING/FAILED (falha de rede
# ou erro transitório do Meta) com backoff. Idempotente por (companyId,eventId).
# Frequência: a cada 5 minutos (config: META_CAPI_RETRY_INTERVAL_SECONDS).
META_CAPI_RETRY_INTERVAL_SECONDS="${META_CAPI_RETRY_INTERVAL_SECONDS:-300}"
echo "📊 Cron Meta CAPI Retry habilitado — rodará a cada ${META_CAPI_RETRY_INTERVAL_SECONDS}s (1ª execução em ~150s)"
(
  sleep 150
  while true; do
    RES=$(cron_curl -X POST "http://localhost:3000/api/cron/meta-capi-retry" --max-time 120 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron Meta CAPI Retry] $(date) — OK · $BODY"
    else
      echo "[Cron Meta CAPI Retry] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$META_CAPI_RETRY_INTERVAL_SECONDS"
  done
) &

# Cron: IMAP Sync — importa emails novos da caixa de entrada de cada empresa
# com CompanyImapConfig ativa (Atender → E-mail).
# Frequência: a cada 3 minutos (config: IMAP_SYNC_INTERVAL_SECONDS).
IMAP_SYNC_INTERVAL_SECONDS="${IMAP_SYNC_INTERVAL_SECONDS:-180}"
echo "📥 Cron IMAP Sync habilitado — rodará a cada ${IMAP_SYNC_INTERVAL_SECONDS}s (1ª execução em ~90s)"
(
  sleep 90
  while true; do
    RES=$(cron_curl -X POST "http://localhost:3000/api/cron/imap-sync" --max-time 240 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron IMAP Sync] $(date) — OK · $BODY"
    else
      echo "[Cron IMAP Sync] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$IMAP_SYNC_INTERVAL_SECONDS"
  done
) &

# Cron: Domínios próprios das Páginas do Negócio — reconfere apontamento de DNS
# e emissão do certificado na Cloudflare enquanto o domínio não está no ar.
# Frequência: a cada 10 minutos (config: DOMINIOS_INTERVAL_SECONDS).
DOMINIOS_INTERVAL_SECONDS="${DOMINIOS_INTERVAL_SECONDS:-600}"
echo "🌐 Cron Domínios habilitado — rodará a cada ${DOMINIOS_INTERVAL_SECONDS}s (1ª execução em ~100s)"
(
  sleep 100
  while true; do
    RES=$(cron_curl -X POST "http://localhost:3000/api/cron/dominios" --max-time 180 -w "\n%{http_code}" 2>&1)
    HTTP_CODE=$(echo "$RES" | tail -n 1)
    BODY=$(echo "$RES" | sed '$d')
    if [ "$HTTP_CODE" = "200" ]; then
      echo "[Cron Domínios] $(date) — OK · $BODY"
    else
      echo "[Cron Domínios] $(date) — falha HTTP $HTTP_CODE · $BODY"
    fi
    sleep "$DOMINIOS_INTERVAL_SECONDS"
  done
) &

echo "🚀 Starting LeadHub..."
exec node server.js

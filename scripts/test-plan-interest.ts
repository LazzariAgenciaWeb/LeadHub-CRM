/** Interesse nos planos: uma linha por empresa, com a situação certa. Rodar: npm run test:plan-interest */
import assert from "node:assert/strict";
import { summarizePlanInterest, type PlanInterestEvent } from "../src/lib/plan-interest";

const ev = (companyId: string, type: string, min: number, extra: Partial<PlanInterestEvent> = {}): PlanInterestEvent => ({
  companyId, type, toPlan: null, metadata: { userName: "Ana", userEmail: "ana@x.com" }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, min)), ...extra,
});

const rows = summarizePlanInterest([
  ev("viu", "plans_viewed", 1),
  ev("erro", "plans_viewed", 2),
  ev("erro", "checkout_failed", 3, { toPlan: "ESSENCIAL", metadata: { method: "pix", error: "pix inativo" } }),
  ev("aberto", "checkout_failed", 4, { toPlan: "ORGANIZATION" }),
  ev("aberto", "checkout_started", 5, { toPlan: "ORGANIZATION", metadata: { method: "cartao" } }),
  // Fora de ordem de propósito.
  ev("pagou", "subscribed", 8, { toPlan: "ESSENCIAL" }),
  ev("pagou", "checkout_started", 7, { toPlan: "ESSENCIAL" }),
  // Mensalidade antiga não é contratação nova.
  ev("antigo", "payment_succeeded", 1),
  ev("antigo", "checkout_started", 9, { toPlan: "ESSENCIAL" }),
  ev("so-pagou", "payment_succeeded", 9),
]);
const by = Object.fromEntries(rows.map((r) => [r.companyId, r]));

assert.deepEqual(rows.map((r) => r.companyId), ["antigo", "pagou", "aberto", "erro", "viu"]);
assert.equal(by.viu.status, "so-viu");
assert.equal(by.viu.user?.email, "ana@x.com");
assert.equal(by.erro.status, "nao-abriu");
assert.equal(by.erro.error, "pix inativo");
assert.equal(by.erro.method, "pix");
assert.deepEqual([by.erro.views, by.erro.clicks], [1, 1]);
assert.equal(by.aberto.status, "nao-concluiu");
assert.equal(by.aberto.error, null);
assert.equal(by.pagou.status, "contratou");
assert.equal(by.antigo.status, "nao-concluiu");
console.log("Tudo certo.");

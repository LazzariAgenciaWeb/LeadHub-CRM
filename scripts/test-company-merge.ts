/**
 * Mesclagem de empresas (src/lib/company-merge.ts), no banco local:
 * junta dois clientes de uma agência de teste e confere que nada fica pra trás
 * — chamados, projetos, documentos, cofre, campos, financeiro, página do
 * negócio — e que a ficha do destino é completada sem sobrescrever o que ela
 * já tinha.
 *
 * Cria uma agência de teste isolada e apaga tudo no fim.
 * Rodar: npm run test:company-merge
 */
import { prisma } from "@/lib/prisma";
import { mergeCompany } from "@/lib/company-merge";

let falhas = 0;
function check(nome: string, ok: boolean, extra?: unknown) {
  if (ok) console.log(`  ok  ${nome}`);
  else {
    falhas++;
    console.log(`  FALHOU  ${nome}`, extra ?? "");
  }
}

async function main() {
  const tag = `merge-test-${Date.now()}`;
  const agencia = await prisma.company.create({ data: { name: `Agência ${tag}`, slug: `${tag}-ag` } });
  const origem = await prisma.company.create({
    data: {
      name: "Cliente Origem",
      slug: `${tag}-src`,
      parentCompanyId: agencia.id,
      document: "11.111.111/0001-11",
      blingContactId: `${tag}-bling`,
      driveFolderUrl: "https://drive/origem",
      phone: "1100000000",
      billingNotes: "nota origem",
    },
  });
  const destino = await prisma.company.create({
    data: {
      name: "Cliente Destino",
      slug: `${tag}-dst`,
      parentCompanyId: agencia.id,
      phone: "2200000000",
    },
  });

  try {
    const setor = await prisma.setor.create({ data: { name: "Setor", companyId: agencia.id } });
    const projeto = await prisma.setorClickupList.create({
      data: { setorId: setor.id, name: "Projeto origem", clientCompanyId: origem.id },
    });
    const chamado = await prisma.ticket.create({
      data: { title: "Chamado", description: "x", companyId: agencia.id, clientCompanyId: origem.id },
    });
    const doc = await prisma.clientDocument.create({
      data: { companyId: agencia.id, clientCompanyId: origem.id, type: "CONTRATO", title: "Contrato" },
    });
    const cofre = await prisma.companySecureNote.create({
      data: { companyId: origem.id, title: "Senha", contentEncrypted: "enc" },
    });
    const campo = await prisma.companyCustomFieldDef.create({
      data: { name: "Plano", key: "plano", ownerCompanyId: agencia.id },
    });
    const valorOrigem = await prisma.companyCustomValue.create({
      data: { companyId: origem.id, fieldId: campo.id, value: "origem" },
    });
    // Destino já tem valor pro mesmo campo: o dele vence.
    await prisma.companyCustomValue.create({ data: { companyId: destino.id, fieldId: campo.id, value: "destino" } });
    const bio = await prisma.bioPage.create({
      data: { companyId: origem.id, slug: `${tag}-bio`, title: "Bio" },
    });
    const servico = await prisma.clientService.create({ data: { clientCompanyId: origem.id, label: "Site" } });
    const fatura = await prisma.clientInvoice.create({
      data: { clientCompanyId: origem.id, description: "Mensal", amountCents: 1000, dueDate: new Date() },
    });

    const res = await mergeCompany(origem.id, destino.id);
    console.log("transferred (≠0):", Object.fromEntries(Object.entries(res.transferred).filter(([, v]) => v)));
    console.log("conflicts (≠0):", Object.fromEntries(Object.entries(res.conflicts).filter(([, v]) => v)));

    check("origem apagada", !(await prisma.company.findUnique({ where: { id: origem.id } })));
    check("projeto vai pro destino",
      (await prisma.setorClickupList.findUnique({ where: { id: projeto.id } }))?.clientCompanyId === destino.id);
    check("chamado vai pro destino",
      (await prisma.ticket.findUnique({ where: { id: chamado.id } }))?.clientCompanyId === destino.id);
    check("documento sobrevive no destino",
      (await prisma.clientDocument.findUnique({ where: { id: doc.id } }))?.clientCompanyId === destino.id);
    check("cofre sobrevive no destino",
      (await prisma.companySecureNote.findUnique({ where: { id: cofre.id } }))?.companyId === destino.id);
    check("página do negócio vai pro destino",
      (await prisma.bioPage.findUnique({ where: { id: bio.id } }))?.companyId === destino.id);
    check("serviço contratado vai pro destino",
      (await prisma.clientService.findUnique({ where: { id: servico.id } }))?.clientCompanyId === destino.id);
    check("cobrança vai pro destino",
      (await prisma.clientInvoice.findUnique({ where: { id: fatura.id } }))?.clientCompanyId === destino.id);
    const valores = await prisma.companyCustomValue.findMany({ where: { companyId: destino.id, fieldId: campo.id } });
    check("campo repetido: fica só o valor do destino",
      valores.length === 1 && valores[0].value === "destino" &&
        !(await prisma.companyCustomValue.findUnique({ where: { id: valorOrigem.id } })), valores);

    const ficha = await prisma.company.findUnique({ where: { id: destino.id } });
    check("CNPJ copiado pro destino vazio", ficha?.document === "11.111.111/0001-11");
    check("vínculo Bling copiado", ficha?.blingContactId === `${tag}-bling`);
    check("pasta do Drive copiada", ficha?.driveFolderUrl === "https://drive/origem");
    check("telefone do destino mantido", ficha?.phone === "2200000000");
    check("observação de cobrança copiada", ficha?.billingNotes === "nota origem");
  } finally {
    // Limpeza: apagar a agência leva os clientes e o resto por cascata.
    await prisma.ticket.deleteMany({ where: { companyId: agencia.id } });
    await prisma.company.deleteMany({ where: { parentCompanyId: agencia.id } });
    await prisma.company.delete({ where: { id: agencia.id } });
  }

  console.log(falhas ? `\n${falhas} falha(s)` : "\nTudo certo.");
  process.exit(falhas ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

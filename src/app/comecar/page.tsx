import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { BIO_SEGMENTS, bioSlugProblem } from "@/lib/bio-page";
import { appBase } from "@/lib/bio-page-server";
import { PLANS, pageLinePlanFromSlug } from "@/lib/plans";
import ComecarForm from "./ComecarForm";
import MetaPixel from "./MetaPixel";

// Cadastro público do plano grátis da Página do Negócio.
// ?ref=slug = veio pelo selo "Feito com GoHub" de outra página.

export const metadata: Metadata = {
  title: "Crie sua página grátis | GoHub",
  description: "Link na bio com vitrine e perguntas que transformam visita em contato. Grátis, sem cartão.",
};

export default async function ComecarPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string | string[]; plano?: string | string[]; lh_ref?: string | string[] }>;
}) {
  const session = await getServerSession(authOptions);
  if (session) redirect("/");

  const { ref, plano, lh_ref: linkRef } = await searchParams;
  // Veio por "Começar com o Pro"/"Escolher Mini Site" no site.
  const chosen = pageLinePlanFromSlug(typeof plano === "string" ? plano : null);
  const refSlug = typeof ref === "string" ? ref.trim().toLowerCase() : "";
  // Só mostra "indicado por" se a página existe e está no ar.
  const referrer = refSlug && !bioSlugProblem(refSlug)
    ? await prisma.bioPage.findFirst({ where: { slug: refSlug, published: true }, select: { slug: true, title: true } })
    : null;

  // Pixel da campanha do GoHub (padrão: Pixel Azz Agência).
  const pixelId = process.env.META_PIXEL_GOHUB || "1352963198827202";
  return (
    <>
    <MetaPixel pixelId={pixelId} />
    <ComecarForm
      segments={[...BIO_SEGMENTS]}
      refSlug={referrer?.slug ?? null}
      refTitle={referrer?.title ?? null}
      linkCode={typeof linkRef === "string" ? linkRef : null}
      appBase={appBase()}
      plan={chosen ? { slug: chosen.toLowerCase(), label: PLANS[chosen].label, price: PLANS[chosen].priceMonthly } : null}
    />
    </>
  );
}

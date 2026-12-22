import { prisma } from "@/lib/prisma";

/** Só gente da própria agência; SUPER_ADMIN não atende cliente. */
export async function isValidLead(userId: string, companyId: string | null): Promise<boolean> {
  if (!companyId) return false;
  return !!(await prisma.user.findFirst({
    where: { id: userId, companyId, role: { not: "SUPER_ADMIN" } }, select: { id: true },
  }));
}

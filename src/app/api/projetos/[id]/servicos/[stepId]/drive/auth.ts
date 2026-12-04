import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { assertModule } from "@/lib/billing";
import { getEffectiveSession } from "@/lib/effective-session";
import { getViewer, canSeeProject } from "@/lib/visibility";
import { isClientPortalUser } from "@/lib/client-portal";

/** Etapa da agência do usuário, num projeto que ele enxerga. Portal do cliente fica de fora. */
export async function driveStep(projectId: string, stepId: string) {
  const session = await getEffectiveSession();
  if (!session) return { error: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return { error: gate.response };
  const user = session.user as { id?: string; name?: string | null; role?: string; companyId?: string };

  const step = await prisma.projectService.findUnique({
    where:  { id: stepId },
    select: {
      id: true, projectId: true, driveFolderId: true, driveFolderName: true,
      project: {
        select: {
          visibility: true, setorId: true,
          setor:       { select: { companyId: true } },
          members:     { select: { userId: true } },
          accessUsers: { select: { userId: true } },
        },
      },
    },
  });
  if (!step || step.projectId !== projectId) return { error: NextResponse.json({ error: "Etapa não encontrada" }, { status: 404 }) };
  if (user.role !== "SUPER_ADMIN" && step.project.setor.companyId !== user.companyId) {
    return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  }
  if (await isClientPortalUser(session)) return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: step.project.visibility, setorId: step.project.setorId,
    memberIds: step.project.members.map((m) => m.userId), accessUserIds: step.project.accessUsers.map((a) => a.userId),
  })) return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };

  return { step, user: { id: user.id ?? null, name: user.name ?? null } };
}

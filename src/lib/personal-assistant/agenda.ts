import { prisma } from "@/lib/prisma";
import { listPrimaryEvents, type GoogleCalendarEvent } from "@/lib/google-calendar";
import { startOfTodayInSystemTZ, endOfTodayInSystemTZ } from "@/lib/datetime";

const TZ = process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo";

export interface AgendaItem { time: string | null; title: string; meet: boolean }

/**
 * Agenda de hoje (Google Calendar) pro resumo das 8h — serve pra ver se tem
 * REUNIÃO. Fica de fora o que é rotina recorrente sem ninguém além de você
 * (blocos de "tarefa", foco, academia…). Série recorrente COM outros
 * participantes continua (é reunião de verdade: semanal com cliente etc.).
 * Também saem: cancelado e o que você recusou.
 *
 * Sem agenda conectada (ou erro do Google) → null; o resumo segue sem ela.
 */
export async function getTodayAgenda(userId: string, now = new Date()): Promise<AgendaItem[] | null> {
  const conn = await prisma.userGoogleConnection.findUnique({
    where: { userId_service: { userId, service: "calendar" } },
    select: { id: true, status: true },
  });
  if (!conn || conn.status !== "ACTIVE") return null;
  let events: GoogleCalendarEvent[];
  try {
    events = await listPrimaryEvents(conn.id, startOfTodayInSystemTZ(now), endOfTodayInSystemTZ(now), 30);
  } catch (e) {
    console.error("[assistente/agenda]", (e as Error).message);
    return null;
  }
  return events.filter(isMeetingWorthShowing).map((e) => ({
    time: e.start.dateTime ? new Date(e.start.dateTime).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }) : null,
    title: e.summary?.trim() || "(sem título)",
    meet: !!e.hangoutLink,
  }));
}

export function isMeetingWorthShowing(e: GoogleCalendarEvent): boolean {
  if (e.status === "cancelled") return false;
  const me = e.attendees?.find((a) => a.self);
  if (me?.responseStatus === "declined") return false;
  const others = (e.attendees ?? []).filter((a) => !a.self).length;
  if (e.recurringEventId && others === 0) return false; // rotina recorrente só sua
  return true;
}

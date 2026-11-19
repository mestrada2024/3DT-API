import { ChatQueue, ChatTicket, PrismaClient } from "@prisma/client";

/**
 * Notificaciones internas (campana del encabezado) — pedido
 * 2026-10-27: "cuando el cliente escriba la palabra agente, que llegue
 * una notificación a los supervisores y agentes de la cola
 * seleccionada". Una fila por destinatario, así cada uno la marca
 * leída por su cuenta.
 */

export const NOTIFICATION_AGENT_REQUEST = "agent_request";
export const NOTIFICATION_CLIENT_MESSAGE = "client_message";
export const NOTIFICATION_TICKET_ASSIGNED = "ticket_assigned";

const QUEUE_ROLES = ["user", "supervisor"];

/**
 * Avisa a los agentes y supervisores activos de la cola. Si la cola no
 * tiene ninguno, avisa a root/admin para que el pedido no se pierda
 * (caso real al implementarlo: la cola "Prueba" solo tenía
 * asignaciones de usuarios ya borrados). Devuelve a quiénes avisó.
 */
export async function notifyAgentRequest(
  prisma: PrismaClient,
  ticket: ChatTicket,
  queue: ChatQueue | null
): Promise<{ userIds: number[]; fallbackToAdmins: boolean }> {

  const memberIds = queue
    ? (await prisma.userQueue.findMany({ where: { queueId: queue.id }, select: { userId: true } })).map((m) => m.userId)
    : [];

  let recipients = memberIds.length
    ? await prisma.user.findMany({
        where: { id: { in: memberIds }, active: true, role: { in: QUEUE_ROLES } },
        select: { id: true }
      })
    : [];

  const fallbackToAdmins = recipients.length === 0;

  if (fallbackToAdmins) {
    recipients = await prisma.user.findMany({
      where: { active: true, role: { in: ["root", "admin"] } },
      select: { id: true }
    });
  }

  /**
   * Último mensaje con contenido: se saltea el propio pedido ("agente")
   * y las opciones de menú ("1", "0", "menu") — en la primera prueba
   * real la notificación mostraba "Último mensaje: \"1\"".
   */
  const recentClientMessages = await prisma.chatMessage.findMany({
    where: { ticketId: ticket.id, senderType: "cliente" },
    orderBy: { id: "desc" },
    take: 10,
    select: { body: true }
  });

  const lastClientMessage = recentClientMessages
    .slice(1)
    .find((m) => !/^\s*(\d{1,2}|menu|menú|volver|opciones|inicio)\s*$/i.test(m.body));

  const queueName = queue?.name ?? "sin cola";
  const who = ticket.createdByUsername || ticket.requesterName || "Un cliente";

  const title = `${who} pidió un agente — ${queueName}`;

  const body =
    `Ticket #${ticket.id}: ${ticket.subject}` +
    (lastClientMessage ? `\nÚltimo mensaje: "${lastClientMessage.body.slice(0, 140)}"` : "") +
    (fallbackToAdmins ? `\n(La cola ${queueName} no tiene agentes ni supervisores activos asignados.)` : "");

  if (recipients.length > 0) {
    await prisma.chatNotification.createMany({
      data: recipients.map((r) => ({
        userId: r.id,
        ticketId: ticket.id,
        type: NOTIFICATION_AGENT_REQUEST,
        title,
        body
      }))
    });
  }

  return { userIds: recipients.map((r) => r.id), fallbackToAdmins };
}

/**
 * Destinatarios con permiso para ver la cola: sus agentes y
 * supervisores activos; si no tiene ninguno, root/admin.
 */
async function queueRecipients(prisma: PrismaClient, queueId: number | null): Promise<number[]> {

  const memberIds = queueId !== null
    ? (await prisma.userQueue.findMany({ where: { queueId }, select: { userId: true } })).map((m) => m.userId)
    : [];

  const members = memberIds.length
    ? await prisma.user.findMany({
        where: { id: { in: memberIds }, active: true, role: { in: QUEUE_ROLES } },
        select: { id: true }
      })
    : [];

  if (members.length > 0) {
    return members.map((m) => m.id);
  }

  const admins = await prisma.user.findMany({
    where: { active: true, role: { in: ["root", "admin"] } },
    select: { id: true }
  });

  return admins.map((a) => a.id);
}

/**
 * Mensaje nuevo del cliente en un ticket que ya está en una cola
 * (pedido 2026-10-29: "cuando el cliente consulte o solicite hablar
 * con un agente, debe enviar una notificación para que un agente o
 * supervisor ... lo vea y pueda dar seguimiento"). Con agente
 * asignado se avisa solo a él; sin asignar, a quienes ven la cola.
 * Si el destinatario ya tiene un aviso SIN LEER de ese ticket no se
 * le manda otro — una conversación activa no llena la campana.
 */
export async function notifyClientMessage(
  prisma: PrismaClient,
  ticket: ChatTicket,
  text: string
): Promise<number[]> {

  const assignedActive = ticket.assignedToUserId !== null
    ? await prisma.user.findFirst({ where: { id: ticket.assignedToUserId, active: true }, select: { id: true } })
    : null;

  const candidates = assignedActive ? [assignedActive.id] : await queueRecipients(prisma, ticket.queueId);

  if (candidates.length === 0) {
    return [];
  }

  const pending = await prisma.chatNotification.findMany({
    where: { ticketId: ticket.id, userId: { in: candidates }, readAt: null },
    select: { userId: true }
  });

  const alreadyNotified = new Set(pending.map((p) => p.userId));
  const recipients = candidates.filter((id) => !alreadyNotified.has(id));

  if (recipients.length === 0) {
    return [];
  }

  const queue = ticket.queueId !== null
    ? await prisma.chatQueue.findUnique({ where: { id: ticket.queueId }, select: { name: true } })
    : null;

  const who = ticket.createdByUsername || ticket.requesterName || "El cliente";

  await prisma.chatNotification.createMany({
    data: recipients.map((userId) => ({
      userId,
      ticketId: ticket.id,
      type: NOTIFICATION_CLIENT_MESSAGE,
      title: `Nuevo mensaje de ${who} — Ticket #${ticket.id}`,
      body:
        `${ticket.subject}${queue ? ` (cola ${queue.name})` : ""}` +
        `\n"${text.slice(0, 140)}"` +
        (assignedActive ? "" : "\nSin agente asignado — tomalo desde la cola.")
    }))
  });

  return recipients;
}

/**
 * Ticket asignado a un agente por otra persona (bug real 2026-10-29:
 * se asignó el #14 a agente01 y no le llegó ningún aviso — solo
 * existían los de "pidió un agente" y "mensaje nuevo"). No se avisa
 * cuando alguien se lo asigna a sí mismo (reclamar).
 */
export async function notifyTicketAssigned(
  prisma: PrismaClient,
  ticket: ChatTicket,
  assigneeId: number,
  assignedByUsername: string | null
): Promise<boolean> {

  const assignee = await prisma.user.findFirst({ where: { id: assigneeId, active: true }, select: { id: true } });

  if (!assignee) {
    return false;
  }

  const queue = ticket.queueId !== null
    ? await prisma.chatQueue.findUnique({ where: { id: ticket.queueId }, select: { name: true } })
    : null;

  const lastClientMessage = await prisma.chatMessage.findFirst({
    where: { ticketId: ticket.id, senderType: "cliente" },
    orderBy: { id: "desc" },
    select: { body: true }
  });

  await prisma.chatNotification.create({
    data: {
      userId: assignee.id,
      ticketId: ticket.id,
      type: NOTIFICATION_TICKET_ASSIGNED,
      title: `Te asignaron el ticket #${ticket.id}`,
      body:
        `${ticket.subject}${queue ? ` (cola ${queue.name})` : ""}` +
        (assignedByUsername ? ` — asignado por ${assignedByUsername}` : "") +
        (ticket.createdByUsername ? `\nCliente: ${ticket.createdByUsername}` : "") +
        (lastClientMessage ? `\nÚltimo mensaje: "${lastClientMessage.body.slice(0, 140)}"` : "")
    }
  });

  return true;
}

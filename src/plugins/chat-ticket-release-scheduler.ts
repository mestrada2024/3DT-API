import fp from "fastify-plugin";

const DEFAULT_INTERVAL_SECONDS = 900; // 15 min
const MIN_INTERVAL_SECONDS = 300;
const DEFAULT_CLOSE_HOURS = 24;

const OPEN_STATUSES = ["abierto", "en_progreso"];

const AUTO_CLOSE_MESSAGE =
  "Este ticket se cerró automáticamente después de {horas} horas sin actividad. " +
  "Si necesitás algo más, abrí un ticket nuevo desde el chat.";

/**
 * Cierre automático de tickets — pedido del usuario 2026-10-29: "los
 * tickets tienen duración de 24 horas, después de ese tiempo se
 * cierran". Reemplaza la liberación a 24h del 2026-10-26 (que solo
 * desasignaba al agente): cerrar ya saca al ticket de la cola.
 *
 * Las horas se cuentan desde la ÚLTIMA ACTIVIDAD (último mensaje de
 * cualquiera, o el último cambio del ticket — updatedAt), no desde la
 * creación, para no cortar una conversación en curso. Deja un mensaje
 * del bot en el hilo explicando el cierre.
 *
 * Variables de entorno (mismos nombres que la liberación anterior,
 * para no romper configuraciones existentes):
 * - CHAT_TICKET_RELEASE_ENABLED=false   desactiva el cierre automático
 * - CHAT_TICKET_RELEASE_INTERVAL_SECONDS=900   cada cuánto revisar (mínimo 300)
 * - CHAT_TICKET_AUTOCLOSE_HOURS=24   horas sin actividad para cerrar
 */
export default fp(async (app) => {

  const enabled = process.env.CHAT_TICKET_RELEASE_ENABLED !== "false";

  if (!enabled) {

    app.log.info(
      "Chat tickets: cierre automático desactivado (CHAT_TICKET_RELEASE_ENABLED=false)"
    );

    return;
  }

  const intervalSeconds = Math.max(
    parseInt(
      process.env.CHAT_TICKET_RELEASE_INTERVAL_SECONDS || String(DEFAULT_INTERVAL_SECONDS),
      10
    ) || DEFAULT_INTERVAL_SECONDS,
    MIN_INTERVAL_SECONDS
  );

  const closeHours = Math.max(
    parseInt(process.env.CHAT_TICKET_AUTOCLOSE_HOURS || String(DEFAULT_CLOSE_HOURS), 10) || DEFAULT_CLOSE_HOURS,
    1
  );

  let running = false;

  const runAutoClose = async () => {

    if (running) {
      return;
    }

    running = true;

    try {

      const cutoff = new Date(Date.now() - closeHours * 60 * 60 * 1000);

      /** Candidatos: abiertos y sin cambios del ticket desde el corte. */
      const candidates = await app.prisma.chatTicket.findMany({
        where: { status: { in: OPEN_STATUSES }, updatedAt: { lt: cutoff } },
        select: { id: true }
      });

      if (candidates.length === 0) {
        return;
      }

      /** Descarta los que tuvieron mensajes después del corte (los del
       * cliente no tocan updatedAt — ver POST /tickets/:id/messages). */
      const recent = await app.prisma.chatMessage.groupBy({
        by: ["ticketId"],
        where: { ticketId: { in: candidates.map((t) => t.id) }, createdAt: { gte: cutoff } }
      });

      const activeIds = new Set(recent.map((r) => r.ticketId));
      const toClose = candidates.map((t) => t.id).filter((id) => !activeIds.has(id));

      for (const id of toClose) {

        const result = await app.prisma.chatTicket.updateMany({
          where: { id, status: { in: OPEN_STATUSES } },
          data: { status: "cerrado" }
        });

        if (result.count === 0) {
          continue;
        }

        await app.prisma.chatMessage.create({
          data: {
            ticketId: id,
            senderType: "bot",
            body: AUTO_CLOSE_MESSAGE.split("{horas}").join(String(closeHours))
          }
        });
      }

      if (toClose.length > 0) {
        app.log.info(
          { cerrados: toClose, horas: closeHours },
          "Chat tickets: cerrados por inactividad"
        );
      }

    } catch (error) {

      app.log.error(error, "Chat tickets: falló el cierre automático");

    } finally {

      running = false;
    }
  };

  const timer = setInterval(runAutoClose, intervalSeconds * 1000);

  app.addHook("onClose", async () => {
    clearInterval(timer);
  });

  app.log.info(
    `Chat tickets: cierre automático a ${closeHours}h sin actividad, revisa cada ${intervalSeconds}s`
  );

  runAutoClose();
});

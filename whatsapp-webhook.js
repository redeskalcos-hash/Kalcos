// Filtro del webhook de WhatsApp para Kalcos.
//
// Meta manda aquí todo lo que pasa en el número de WhatsApp: mensajes de
// clientes y avisos de estado ("enviado", "entregado", "leído"). Los avisos
// no le sirven al agente, pero en n8n cada uno gasta una ejecución.
// Esta función descarta los avisos y solo reenvía a n8n los mensajes reales.
//
// Variables de entorno (Vercel → Settings → Environment Variables):
//   N8N_WEBHOOK_URL   URL del webhook de WhatsApp en n8n
//                     (https://kalcos7.app.n8n.cloud/webhook/kalcos-whatsapp)
//   WA_VERIFY_TOKEN   El mismo token de verificación que se pone en Meta
//   META_APP_SECRET   (opcional) Clave secreta de la app de Meta. Si está,
//                     se rechaza cualquier petición que no venga firmada por Meta.

import crypto from "node:crypto";

// Verificación de Meta al guardar la URL del webhook.
export function GET(request) {
  const params = new URL(request.url).searchParams;
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");

  if (mode === "subscribe" && token && token === process.env.WA_VERIFY_TOKEN) {
    return new Response(challenge ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

// Avisos y mensajes que manda Meta.
export async function POST(request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256") || "";

  // Firma de Meta (solo si se configuró META_APP_SECRET).
  const secret = process.env.META_APP_SECRET;
  if (secret && !firmaValida(rawBody, signature, secret)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response("OK", { status: 200 });
  }

  // ¿Trae al menos un mensaje real de un cliente?
  const traeMensajes =
    body?.object === "whatsapp_business_account" &&
    (body.entry || []).some((entry) =>
      (entry.changes || []).some(
        (change) =>
          change.field === "messages" &&
          Array.isArray(change.value?.messages) &&
          change.value.messages.length > 0
      )
    );

  // Solo avisos de estado u otros eventos: se contesta a Meta y no se gasta n8n.
  if (!traeMensajes) {
    return new Response("OK", { status: 200 });
  }

  // Mensaje real: se reenvía a n8n tal cual llegó.
  try {
    const respuesta = await fetch(process.env.N8N_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(8000),
    });

    if (!respuesta.ok) {
      console.error("n8n respondió", respuesta.status);
      // Meta reintenta si no recibe 200, así el mensaje no se pierde.
      return new Response("Upstream error", { status: 502 });
    }
    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("No se pudo reenviar a n8n:", error);
    return new Response("Upstream error", { status: 502 });
  }
}

function firmaValida(rawBody, signature, secret) {
  const esperada =
    "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

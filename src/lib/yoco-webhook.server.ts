// Server-only handler for Yoco webhooks.
// Yoco calls this when a payment succeeds, even if the customer closed their browser,
// so the shop is alerted without relying on the customer's return page.
//
// Nothing in the webhook body is trusted: we only use it to find the order, then
// confirmYocoPayment() asks Yoco directly whether the checkout was really paid.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { confirmYocoPayment } from "./yoco.server";

const reply = (status: number, message: string) =>
  new Response(JSON.stringify({ ok: status < 400, message }), {
    status,
    headers: { "content-type": "application/json" },
  });

export async function handleYocoWebhook(request: Request): Promise<Response> {
  let event: { type?: unknown; payload?: { metadata?: Record<string, unknown> } };
  try {
    event = JSON.parse(await request.text());
  } catch {
    return reply(400, "Invalid JSON");
  }

  if (typeof event.type === "string" && event.type !== "payment.succeeded") {
    return reply(200, "Ignored event type");
  }

  const meta = event.payload?.metadata ?? {};
  let orderNumber = typeof meta["orderNumber"] === "string" ? (meta["orderNumber"] as string) : null;

  // Fall back to the checkout id, which is stored on the order as payment_reference.
  if (!orderNumber && typeof meta["checkoutId"] === "string") {
    const { data } = await supabaseAdmin
      .from("orders")
      .select("order_number")
      .eq("payment_reference", meta["checkoutId"] as string)
      .maybeSingle();
    orderNumber = data?.order_number ?? null;
  }

  if (!orderNumber) {
    console.warn("[yoco-webhook] no matching order for event");
    return reply(200, "No matching order");
  }

  const { data: exists } = await supabaseAdmin
    .from("orders")
    .select("id")
    .ilike("order_number", orderNumber.trim())
    .maybeSingle();
  if (!exists) return reply(200, "Order not found");

  try {
    await confirmYocoPayment(orderNumber);
    return reply(200, "Processed");
  } catch (err) {
    console.error("[yoco-webhook] confirm failed", err);
    // Non-2xx makes Yoco retry later.
    return reply(500, "Could not confirm payment");
  }
}

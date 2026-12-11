import { createFileRoute } from "@tanstack/react-router";

// POST /api/yoco-webhook — called by Yoco when a payment succeeds.
export const Route = createFileRoute("/api/yoco-webhook")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { handleYocoWebhook } = await import("@/lib/yoco-webhook.server");
        return handleYocoWebhook(request);
      },
    },
  },
});

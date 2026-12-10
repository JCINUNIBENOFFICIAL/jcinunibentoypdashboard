import { corsHeaders, json, requireAdmin, sendGmailMessage } from "../_shared/gmail.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const auth = await requireAdmin(req);
    if ("error" in auth) return auth.error;

    const body = await req.json().catch(() => ({}));
    const recipient = String(body.recipient ?? "").trim().toLowerCase();
    const allowed = (Deno.env.get("GMAIL_TEST_RECIPIENTS") ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) return json({ error: "Enter a valid test recipient email address." }, 400);
    if (allowed.length && !allowed.includes(recipient)) return json({ error: "This recipient is not on the approved test-recipient list." }, 403);

    const result = await sendGmailMessage({
      to: recipient,
      subject: "JCIN UNIBEN TOYP — Email connection test",
      text: "This is a test message from the JCIN UNIBEN TOYP platform. Gmail API delivery is connected successfully.",
      html: "<div style=\"font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px\"><h2>JCIN UNIBEN TOYP</h2><p>This is a test message from the platform.</p><p>Gmail API delivery is connected successfully.</p></div>",
    });
    return json({ success: true, message: "Test email sent.", recipient, messageId: result.id });
  } catch (error) {
    console.error("test-email failed:", error);
    return json({ error: error instanceof Error ? error.message : "Unable to send test email." }, 500);
  }
});

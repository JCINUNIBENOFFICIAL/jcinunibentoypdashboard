import { corsHeaders, json, requireAdmin, sendGmailEmail } from "../_shared/smtp.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const auth = await requireAdmin(req);
    if ("error" in auth) return auth.error;

    // Test messages always go to the configured organizational Gmail inbox.
    // The request body cannot redirect this test to a nominee or another recipient.
    const recipient = Deno.env.get("SMTP_USER")?.trim();
    if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      return json({ error: "SMTP_USER must contain the organization's valid Gmail address." }, 503);
    }

    const result = await sendGmailEmail({
      to: recipient,
      subject: "JCIN UNIBEN TOYP — Email connection test",
      text: "This is a test message from the JCIN UNIBEN TOYP platform. Gmail SMTP delivery is connected successfully.",
      html: '<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px"><h2>JCIN UNIBEN TOYP</h2><p>This is a test message from the platform.</p><p>Gmail SMTP delivery is connected successfully.</p></div>',
    });

    return json({
      success: true,
      message: "Test email accepted by Gmail SMTP.",
      recipient,
      messageId: result.id,
    });
  } catch (error) {
    console.error("test-email failed:", error);
    return json({
      error: error instanceof Error ? error.message : "Unable to send test email.",
    }, 500);
  }
});

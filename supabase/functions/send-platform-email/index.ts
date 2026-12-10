import { corsHeaders, json, requireAdmin, sendGmailEmail } from "../_shared/smtp.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const auth = await requireAdmin(req);
    if ("error" in auth) return auth.error;

    const body = await req.json();
    const to = String(body.to ?? "").trim();
    const subject = String(body.subject ?? "").trim();
    const textBody = String(body.text ?? "");
    const htmlBody = typeof body.html === "string" ? body.html : undefined;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !subject || !textBody) {
      return json({ error: "A valid recipient, subject, and text body are required." }, 400);
    }
    if (subject.length > 200 || textBody.length > 50000 || (htmlBody?.length ?? 0) > 100000) {
      return json({ error: "Email content exceeds the allowed size." }, 400);
    }

    const result = await sendGmailEmail({ to, subject, text: textBody, html: htmlBody });
    return json({ success: true, messageId: result.id, to: result.to });
  } catch (error) {
    console.error("send-platform-email failed:", error);
    return json({
      error: error instanceof Error ? error.message : "Unable to send email.",
    }, 500);
  }
});

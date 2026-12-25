import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { corsHeaders, json, sendGmailEmail, requireAdmin } from "./_shared/smtp.ts";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[char] ?? char));
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  const auth = await requireAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const finalistId = Number(body.finalistId);
    if (!Number.isSafeInteger(finalistId) || finalistId <= 0) {
      return json({ success: false, error: "A valid finalistId is required." }, 400);
    }

    const { data: cycle, error: cycleError } = await auth.admin
      .from("award_cycles").select("id,name,year").eq("status", "active").maybeSingle();
    if (cycleError) throw cycleError;
    if (!cycle) return json({ success: false, error: "There is no active award cycle." }, 409);

    const { data: nominee, error: nomineeError } = await auth.admin
      .from("nominations")
      .select("id,cycle_id,stage,nominee_name,nominee_email,category,user_id")
      .eq("id", finalistId).eq("cycle_id", cycle.id).eq("stage", "finalist").maybeSingle();
    if (nomineeError) throw nomineeError;
    if (!nominee) return json({ success: false, error: "This nominee is not a finalist in the active award cycle." }, 404);

    const email = String(nominee.nominee_email || "").trim();
    const name = String(nominee.nominee_name || "Nominee");
    const category = String(nominee.category || "TOYP Awards");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ success: false, error: "The finalist record does not contain a valid email address." }, 400);
    }

    const siteUrl = Deno.env.get("SITE_URL")?.trim() || "https://toyp.jcinuniben.com";
    const redirectTo = `${siteUrl}/nominee-profile.html`;
    let action: "invitation" | "password_reset" = nominee.user_id ? "password_reset" : "invitation";
    let generated = await auth.admin.auth.admin.generateLink({
      type: action === "invitation" ? "invite" : "recovery",
      email,
      options: { redirectTo, ...(action === "invitation" ? { data: { nominee_name: name, category, award_year: cycle.year, password_setup_required: true } } : {}) },
    });

    if (generated.error && action === "invitation") {
      const message = generated.error.message.toLowerCase();
      const alreadyRegistered = message.includes("already") &&
        (message.includes("registered") || message.includes("exists") || message.includes("user"));
      if (alreadyRegistered) {
        action = "password_reset";
        generated = await auth.admin.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
      }
    }
    if (generated.error) {
      console.error("Invitation link generation failed:", generated.error);
      const rateLimited = generated.error.status === 429 || generated.error.message.toLowerCase().includes("rate limit");
      return json({ success: false, error: rateLimited ? "Email rate limit exceeded. Please wait and try again later." : generated.error.message }, rateLimited ? 429 : 500);
    }

    const actionLink = generated.data?.properties?.action_link;
    if (!actionLink) return json({ success: false, error: "Supabase did not return an email action link." }, 500);

    const safeName = escapeHtml(name);
    const safeCategory = escapeHtml(category);
    const subject = action === "invitation" ? "Your TOYP Awards nominee invitation" : "Complete your TOYP Awards nominee account setup";
    const intro = action === "invitation"
      ? `You have been invited to access the JCIN UNIBEN TOYP ${cycle.year} nominee platform.`
      : `An account already exists for this email address. Use the secure link below to access your nominee account for TOYP ${cycle.year}.`;
    const textBody = `Dear ${name},\n\n${intro}\n\nCategory: ${category}\nAward year: ${cycle.year}\n\nContinue securely using this link:\n${actionLink}\n\nIf you were not expecting this email, you can ignore it.\n\nJCIN UNIBEN TOYP Awards Team`;
    const htmlBody = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:600px;margin:auto"><h2>JCIN UNIBEN TOYP Awards ${cycle.year}</h2><p>Dear ${safeName},</p><p>${escapeHtml(intro)}</p><p><strong>Category:</strong> ${safeCategory}</p><p><a href="${escapeHtml(actionLink)}" style="display:inline-block;padding:12px 20px;background:#123b63;color:#fff;text-decoration:none;border-radius:5px">${action === "invitation" ? "Accept invitation" : "Access nominee account"}</a></p><p>If the button does not work, copy this link into your browser:<br><a href="${escapeHtml(actionLink)}">${escapeHtml(actionLink)}</a></p><p>If you were not expecting this email, you can ignore it.</p><p>JCIN UNIBEN TOYP Awards Team</p></div>`;

    await sendGmailEmail({ to: email, subject, text: textBody, html: htmlBody });

    const { error: updateError } = await auth.admin.from("nominations").update({
      invitation_status: action === "invitation" ? "sent" : "password_reset_sent",
      invitation_sent_at: new Date().toISOString(),
    }).eq("id", finalistId).eq("cycle_id", cycle.id);
    if (updateError) throw updateError;

    return json({ success: true, action, email, award_year: cycle.year });
  } catch (error) {
    console.error("send-finalist-invitation failed:", error);
    return json({ success: false, error: error instanceof Error ? error.message : "Unable to send invitation." }, 500);
  }
});

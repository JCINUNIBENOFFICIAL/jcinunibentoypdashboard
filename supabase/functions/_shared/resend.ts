import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export async function requireAdmin(req: Request) {
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\\s+/i, "");
  if (!token || token === authorization) return { error: json({ error: "Authentication required." }, 401) };

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return { error: json({ error: "Server configuration is incomplete." }, 500) };

  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) return { error: json({ error: "Session is invalid or expired." }, 401) };

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin.from("profiles").select("id, role").eq("id", user.id).maybeSingle();
  if (profileError) return { error: json({ error: "Unable to verify administrator permissions." }, 500) };
  if (!profile || !["admin", "super-admin"].includes(profile.role)) return { error: json({ error: "Administrator access is required." }, 403) };

  return { admin, user };
}

export async function sendResendEmail(input: { to: string; subject: string; text: string; html?: string }) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) throw new Error("Resend is not configured. Add RESEND_API_KEY to Supabase Edge Function secrets.");

  const from = Deno.env.get("RESEND_FROM_EMAIL") || "JCIN UNIBEN TOYP <onboarding@resend.dev>";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
    }),
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof result?.message === "string" ? result.message : "Resend rejected the email.";
    throw new Error(message);
  }
  if (typeof result?.id !== "string") throw new Error("Resend did not return an email ID.");
  return { id: result.id, from, to: input.to };
}

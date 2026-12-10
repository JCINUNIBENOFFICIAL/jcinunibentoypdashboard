import nodemailer from "npm:nodemailer@9.0.6";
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
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token || token === authorization) {
    return { error: json({ error: "Authentication required." }, 401) };
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) {
    return { error: json({ error: "Server configuration is incomplete." }, 500) };
  }

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: \`Bearer \${token}\` } },
    auth: { persistSession: false },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return { error: json({ error: "Session is invalid or expired." }, 401) };
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return { error: json({ error: "Unable to verify administrator permissions." }, 500) };
  }
  if (!profile || !["admin", "super-admin"].includes(profile.role)) {
    return { error: json({ error: "Administrator access is required." }, 403) };
  }

  return { admin, user };
}

export async function sendGmailEmail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}) {
  const host = Deno.env.get("SMTP_HOST");
  const port = Number(Deno.env.get("SMTP_PORT") || "465");
  const user = Deno.env.get("SMTP_USER");
  const password = Deno.env.get("SMTP_PASSWORD");
  const fromEmail = Deno.env.get("SMTP_FROM_EMAIL");

  if (!host || !user || !password || !fromEmail) {
    throw new Error(
      "Gmail SMTP is not configured. Check SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM_EMAIL in Supabase secrets.",
    );
  }
  if (host !== "smtp.gmail.com" || port !== 465) {
    throw new Error("Gmail SMTP must use smtp.gmail.com on port 465 with SSL/TLS.");
  }
  if (fromEmail.trim().toLowerCase() !== user.trim().toLowerCase()) {
    throw new Error("SMTP_FROM_EMAIL must match SMTP_USER for this Gmail account.");
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: true,
    auth: { user, pass: password },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  try {
    const result = await transporter.sendMail({
      from: { name: "JCIN UNIBEN TOYP", address: fromEmail },
      to: input.to,
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
    });
    return { id: result.messageId, from: fromEmail, to: input.to };
  } finally {
    transporter.close();
  }
}

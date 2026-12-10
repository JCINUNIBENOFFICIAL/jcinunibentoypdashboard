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

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function gmailAccessToken() {
  const clientId = Deno.env.get("GMAIL_CLIENT_ID");
  const clientSecret = Deno.env.get("GMAIL_CLIENT_SECRET");
  const refreshToken = Deno.env.get("GMAIL_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) throw new Error("Gmail OAuth is not configured. Complete the Gmail connection first.");

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.access_token) throw new Error("Unable to refresh Gmail authorization.");
  return payload.access_token as string;
}

export async function sendGmailMessage(input: { to: string; subject: string; text: string; html?: string }) {
  const sender = Deno.env.get("GMAIL_SENDER_EMAIL") || "jcinuniben@gmail.com";
  const accessToken = await gmailAccessToken();
  const boundary = "jcinuniben_" + crypto.randomUUID().replace(/-/g, "");
  const safe = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
  const encodedSubject = `=?UTF-8?B?${btoa(unescape(encodeURIComponent(input.subject)))}?=`;
  const body = input.html
    ? `MIME-Version: 1.0\r\nTo: ${safe(input.to)}\r\nFrom: JCIN UNIBEN TOYP <${safe(sender)}>\r\nSubject: ${encodedSubject}\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${input.text}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${input.html}\r\n--${boundary}--`
    : `To: ${safe(input.to)}\r\nFrom: JCIN UNIBEN TOYP <${safe(sender)}>\r\nSubject: ${encodedSubject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${input.text}`;
  const raw = base64Url(new TextEncoder().encode(body));
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || "Gmail rejected the message.");
  return { id: result.id as string, threadId: result.threadId as string, from: sender, to: input.to };
}

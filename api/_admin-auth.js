import supabase from './_supabase.js';

export async function requireAdmin(req) {
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return { ok: false, status: 401, error: 'Authentication required.' };

  const { data: { user }, error: userError } = await supabase.auth.getUser(match[1]);
  if (userError || !user) return { ok: false, status: 401, error: 'Session is invalid or expired.' };

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, role, full_name')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError) return { ok: false, status: 500, error: 'Unable to verify administrator permissions.' };
  if (!profile || !['admin', 'super-admin'].includes(profile.role)) {
    return { ok: false, status: 403, error: 'Administrator access is required.' };
  }

  return { ok: true, user, profile, accessToken: match[1] };
}

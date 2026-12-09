import { requireAdmin } from '../_admin-auth.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed.' });
  }
  const result = await requireAdmin(req);
  if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
  return res.status(200).json({
    success: true,
    user: { id: result.user.id, email: result.user.email || null },
    profile: { role: result.profile.role, full_name: result.profile.full_name || null }
  });
}

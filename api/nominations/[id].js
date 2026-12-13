import supabase from '../_supabase.js';
import { requireAdmin } from '../_admin-auth.js';

const ALLOWED_UPDATES = new Set([
  'status', 'stage', 'flagged', 'finalized_at', 'ready_for_voting',
  'invitation_status', 'invitation_sent_at', 'invitation_accepted_at',
  'invitation_opened_at', 'invitation_expires_at', 'profile_completed',
  'profile_verified', 'nominee_bio', 'profile_image'
]);

export default async function handler(req, res) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });

  const { id } = req.query || {};
  if (!id || !/^\d+$/.test(String(id))) return res.status(400).json({ success: false, error: 'A valid nomination ID is required.' });

  if (req.method === 'PATCH') {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const updates = {};
    for (const [key, value] of Object.entries(body)) {
      if (ALLOWED_UPDATES.has(key)) updates[key] = value;
    }
    if (!Object.keys(updates).length) return res.status(400).json({ success: false, error: 'No permitted nomination updates were supplied.' });
    const { data, error } = await supabase.from('nominations').update(updates).eq('id', Number(id)).select();
    if (error) return res.status(400).json({ success: false, error: 'Unable to update nomination.' });
    return res.status(200).json({ success: true, data });
  }

  res.setHeader('Allow', 'PATCH');
  return res.status(405).end();
}

import supabase from '../_supabase.js';
import { requireAdmin } from '../_admin-auth.js';

const PUBLIC_FIELDS = [
  'nominee_name', 'nominee_email', 'nominator_email', 'gender',
  'whatsapp_contact', 'other_contact', 'faculty', 'department', 'level',
  'category', 'social_media_handle', 'reason', 'nominee_phone',
  'nominee_bio', 'profile_image', 'user_id'
];

export default async function handler(req, res) {
  if (req.method === 'POST') {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!body) return res.status(400).json({ success: false, error: 'A valid nomination object is required.' });

    const payload = {};
    for (const key of PUBLIC_FIELDS) {
      if (body[key] !== undefined) payload[key] = body[key];
    }
    for (const key of ['nominee_name', 'nominee_email', 'nominator_email', 'category']) {
      if (typeof payload[key] !== 'string' || !payload[key].trim()) {
        return res.status(400).json({ success: false, error: key + ' is required.' });
      }
    }
    if (payload.nominee_name.length > 180 || payload.nominee_email.length > 254 ||
        payload.nominator_email.length > 254 || payload.category.length > 180) {
      return res.status(400).json({ success: false, error: 'One or more nomination fields exceed the allowed length.' });
    }
    if (payload.level !== undefined && (!Number.isInteger(Number(payload.level)) || Number(payload.level) < 1 || Number(payload.level) > 10)) {
      return res.status(400).json({ success: false, error: 'Level must be a valid integer.' });
    }
    const { data, error } = await supabase.from('nominations').insert([payload]).select('id');
    if (error) return res.status(400).json({ success: false, error: 'Unable to submit nomination.' });
    return res.status(201).json({ success: true, data });
  }

  if (req.method === 'GET') {
    const auth = await requireAdmin(req);
    if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });
    const { data, error } = await supabase.from('nominations')
      .select('*').order('created_at', { ascending: false }).limit(100);
    if (error) return res.status(500).json({ success: false, error: 'Unable to load nominations.' });
    return res.status(200).json({ success: true, data });
  }

  res.setHeader('Allow', 'GET,POST');
  return res.status(405).end();
}

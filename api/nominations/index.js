import supabase from '../_supabase.js';
import { requireAdmin } from '../_admin-auth.js';

const PUBLIC_FIELDS = [
  'nominee_name', 'nominee_email', 'nominator_email', 'gender',
  'whatsapp_contact', 'other_contact', 'faculty', 'department', 'level',
  'category', 'social_media_handle', 'reason', 'nominee_phone',
  'nominee_bio', 'profile_image'
];

function nominationsAreOpen(cycle, now = new Date()) {
  if (!cycle.nominations_open) return false;
  if (cycle.nominations_start_at && now < new Date(cycle.nominations_start_at)) return false;
  if (cycle.nominations_end_at && now >= new Date(cycle.nominations_end_at)) return false;
  return true;
}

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
      payload[key] = payload[key].trim();
    }

    if (payload.nominee_name.length > 180 || payload.nominee_email.length > 254 ||
        payload.nominator_email.length > 254 || payload.category.length > 180) {
      return res.status(400).json({ success: false, error: 'One or more nomination fields exceed the allowed length.' });
    }
    if (payload.level !== undefined && (!Number.isInteger(Number(payload.level)) || Number(payload.level) < 1 || Number(payload.level) > 10)) {
      return res.status(400).json({ success: false, error: 'Level must be a valid integer.' });
    }

    const { data: cycle, error: cycleError } = await supabase
      .from('award_cycles')
      .select('id, year, nominations_open, nominations_start_at, nominations_end_at')
      .eq('status', 'active')
      .maybeSingle();

    if (cycleError) return res.status(500).json({ success: false, error: 'Unable to verify the active award year.' });
    if (!cycle) return res.status(409).json({ success: false, error: 'There is no active award year.' });
    if (!nominationsAreOpen(cycle)) {
      return res.status(403).json({ success: false, error: 'Nominations are currently closed for TOYP ' + cycle.year + '.' });
    }

    const { data: category, error: categoryError } = await supabase
      .from('award_cycle_categories')
      .select('id')
      .eq('cycle_id', cycle.id)
      .eq('name', payload.category)
      .eq('visible', true)
      .maybeSingle();

    if (categoryError) return res.status(500).json({ success: false, error: 'Unable to verify the nomination category.' });
    if (!category) return res.status(400).json({ success: false, error: 'This category is not available for the active award year.' });

    payload.cycle_id = cycle.id;
    const { data, error } = await supabase.from('nominations').insert([payload]).select('id, cycle_id');
    if (error) {
      console.error('Nomination submission failed:', error);
      return res.status(400).json({ success: false, error: 'Unable to submit nomination.' });
    }
    return res.status(201).json({ success: true, award_year: cycle.year, data });
  }

  if (req.method === 'GET') {
    const auth = await requireAdmin(req);
    if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });

    let query = supabase.from('nominations').select('*').order('created_at', { ascending: false }).limit(500);
    if (typeof req.query?.cycle_id === 'string' && req.query.cycle_id) {
      query = query.eq('cycle_id', req.query.cycle_id);
    }
    const { data, error } = await query;
    if (error) return res.status(500).json({ success: false, error: 'Unable to load nominations.' });
    return res.status(200).json({ success: true, data });
  }

  res.setHeader('Allow', 'GET,POST');
  return res.status(405).end();
}

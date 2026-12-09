import supabase from '../_supabase.js';
import { requireAdmin } from '../_admin-auth.js';

export default async function handler(req, res) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('nomination_merge_audit')
      .select('id, primary_nomination_id, duplicate_nomination_ids, performed_by, performed_at, undone_at, undone_by, undo_reason')
      .order('performed_at', { ascending: false })
      .limit(100);
    if (error) return res.status(500).json({ success: false, error: 'Unable to load merge history.' });
    return res.status(200).json({ success: true, data });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const auditId = Number(body.audit_id);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!Number.isSafeInteger(auditId) || auditId < 1 || reason.length < 10 || reason.length > 1000) {
      return res.status(400).json({ success: false, error: 'A valid audit ID and reversal reason (10–1000 characters) are required.' });
    }
    const { data, error } = await supabase.rpc('undo_nomination_merge', {
      p_audit_id: auditId,
      p_reason: reason
    });
    if (error) return res.status(400).json({ success: false, error: error.message || 'Unable to reverse this merge.' });
    return res.status(200).json({ success: true, reversed: Number(data) });
  }

  res.setHeader('Allow', 'GET,POST');
  return res.status(405).json({ success: false, error: 'Method not allowed.' });
}

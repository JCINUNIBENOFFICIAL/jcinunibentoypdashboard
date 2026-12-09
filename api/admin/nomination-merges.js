import { createClient } from '@supabase/supabase-js';
import supabase from '../_supabase.js';
import { requireAdmin } from '../_admin-auth.js';

const PUBLIC_ANON_KEY = process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  'sb_publishable_0kunmksX8TRkAMaVZeEcRg_BVe2B9Yv';

function getCallerClient(accessToken) {
  return createClient(process.env.SUPABASE_URL, PUBLIC_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: 'Bearer ' + accessToken } }
  });
}

export default async function handler(req, res) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });

  if (req.method === 'GET') {
    // Treat the feature as ready only when both the audit table and the
    // nomination relationship column are present. This avoids enabling the
    // confirmation UI after a partial/manual schema setup.
    const [auditResult, nominationSchemaResult] = await Promise.all([
      supabase
        .from('nomination_merge_audit')
        .select('id, primary_nomination_id, duplicate_nomination_ids, performed_by, performed_at, merge_reason, undone_at, undone_by, undo_reason')
        .order('performed_at', { ascending: false })
        .limit(100),
      supabase.from('nominations').select('id, merged_into_id').limit(1)
    ]);

    if (auditResult.error || nominationSchemaResult.error) {
      return res.status(200).json({
        success: true, ready: false, data: [],
        message: 'The complete nomination merge migration is not available. Merge and reversal remain disabled.'
      });
    }

    return res.status(200).json({ success: true, ready: true, data: auditResult.data || [] });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 1000) {
      return res.status(400).json({ success: false, error: 'Enter a reason between 10 and 1000 characters.' });
    }

    try {
      const caller = getCallerClient(auth.accessToken);
      if (body.action === 'merge') {
        const primaryId = Number(body.primary_id);
        const duplicateIds = Array.isArray(body.duplicate_ids) ? body.duplicate_ids.map(Number) : [];
        if (!Number.isSafeInteger(primaryId) || primaryId < 1 || !duplicateIds.length ||
            duplicateIds.length > 50 || duplicateIds.some(id => !Number.isSafeInteger(id) || id < 1) ||
            new Set(duplicateIds).size !== duplicateIds.length || duplicateIds.includes(primaryId)) {
          return res.status(400).json({ success: false, error: 'Choose one primary record and 1–50 distinct duplicate records.' });
        }
        const { data, error } = await caller.rpc('merge_nomination_records', {
          p_primary_id: primaryId,
          p_duplicate_ids: duplicateIds,
          p_reason: reason
        });
        if (error) return res.status(400).json({ success: false, error: error.message || 'Unable to merge selected nominations.' });
        if (Number(data) !== duplicateIds.length) {
          return res.status(409).json({ success: false, error: 'The database did not confirm every selected record.' });
        }
        return res.status(200).json({ success: true, merged: Number(data) });
      }

      if (body.action === 'undo') {
        const auditId = Number(body.audit_id);
        if (!Number.isSafeInteger(auditId) || auditId < 1) {
          return res.status(400).json({ success: false, error: 'A valid merge audit ID is required.' });
        }
        const { data, error } = await caller.rpc('undo_nomination_merge', {
          p_audit_id: auditId,
          p_reason: reason
        });
        if (error) return res.status(400).json({ success: false, error: error.message || 'Unable to reverse this merge.' });
        return res.status(200).json({ success: true, reversed: Number(data) });
      }

      return res.status(400).json({ success: false, error: 'Unknown merge action.' });
    } catch (error) {
      return res.status(500).json({ success: false, error: error.message || 'Unable to process merge action.' });
    }
  }

  res.setHeader('Allow', 'GET,POST');
  return res.status(405).json({ success: false, error: 'Method not allowed.' });
}

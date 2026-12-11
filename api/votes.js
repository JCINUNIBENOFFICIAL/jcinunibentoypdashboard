export default async function handler(req, res) {
  res.setHeader('Allow', 'POST');
  if (req.method !== 'POST') return res.status(405).end();

  // Legacy email-based voting is retired. Public voting must use the
  // cycle-aware public-browser-voting Edge Function, which validates
  // the active award cycle and prevents duplicate votes per category.
  return res.status(410).json({
    success: false,
    error: 'This voting endpoint has been retired. Please use the official TOYP voting page.'
  });
}

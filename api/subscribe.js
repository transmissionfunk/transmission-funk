const allowedOrigins = new Set([
  'https://www.transmissionfunk.co.uk',
  'https://transmissionfunk.co.uk',
]);

module.exports = async function subscribe(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ message: 'Use POST to sign up.' });
  }
  if (!allowedOrigins.has(req.headers.origin)) {
    return res.status(403).json({ message: 'Please sign up from the Transmission Funk homepage.' });
  }

  const { email, name, phone, website } = req.body ?? {};
  const address = typeof email === 'string' ? email.trim() : '';
  if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (website) return res.status(200).json({ ok: true });

  const fullName = typeof name === 'string' ? name.trim() : '';
  const phoneNumber = typeof phone === 'string' ? phone.trim() : '';
  if (fullName.length > 100 || (phoneNumber && !/^\+?[\d ().-]{5,31}$/.test(phoneNumber))) {
    return res.status(400).json({ message: 'Check the name and phone number and try again.' });
  }
  const mergeFields = {};
  if (fullName) mergeFields.FNAME = fullName;
  if (phoneNumber) mergeFields.PHONE = phoneNumber;

  const key = process.env.MAILCHIMP_API_KEY;
  const region = key?.match(/-(us\d+)$/)?.[1];
  if (!region) {
    return res.status(503).json({ message: 'Signups are temporarily unavailable. Please try again later.' });
  }

  try {
    const result = await fetch(`https://${region}.api.mailchimp.com/3.0/lists/757ea37a97/members`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from('transmissionfunk:' + key).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email_address: address, status: 'pending', merge_fields: mergeFields }),
      signal: AbortSignal.timeout(8000),
    });
    const detail = result.ok ? null : await result.json().catch(() => null);
    if (result.ok || (result.status === 400 && detail?.title === 'Member Exists')) {
      return res.status(200).json({ ok: true });
    }
  } catch {
    // Return a retryable error without including subscriber data or credentials.
  }
  return res.status(502).json({ message: 'Couldn’t submit your signup. Please try again later.' });
};

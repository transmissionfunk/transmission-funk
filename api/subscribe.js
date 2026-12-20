const allowedOrigins = new Set([
  'https://www.transmissionfunk.co.uk',
  'https://transmissionfunk.co.uk',
]);

// Only log fixed categories and HTTP codes. Mailchimp details can contain personal data.
function logSignup(outcome, mailchimpStatus = null) {
  console.info(JSON.stringify({ event: 'signup_result', outcome, mailchimpStatus }));
}

module.exports = async function subscribe(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    logSignup('method');
    return res.status(405).json({ message: 'Use POST to sign up.' });
  }
  if (!allowedOrigins.has(req.headers.origin)) {
    logSignup('origin');
    return res.status(403).json({ message: 'Please sign up from the Transmission Funk homepage.' });
  }

  const { email, name, phone, website } = req.body ?? {};
  const address = typeof email === 'string' ? email.trim() : '';
  if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    logSignup('invalid_email');
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (website) {
    logSignup('spam_trap');
    return res.status(200).json({ ok: true });
  }

  const fullName = typeof name === 'string' ? name.trim() : '';
  const phoneNumber = typeof phone === 'string' ? phone.trim() : '';
  if (fullName.length > 100 || (phoneNumber && !/^\+?[\d ().-]{5,31}$/.test(phoneNumber))) {
    logSignup('invalid_fields');
    return res.status(400).json({ message: 'Check the name and phone number and try again.' });
  }
  const mergeFields = {};
  if (fullName) mergeFields.FNAME = fullName;
  if (phoneNumber) mergeFields.PHONE = phoneNumber;

  const key = process.env.MAILCHIMP_API_KEY;
  const region = key?.match(/-(us\d+)$/)?.[1];
  if (!region) {
    logSignup('configuration');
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
    const detail = await result.json().catch(() => null);
    let outcome = 'rejected';
    if (result.ok) {
      const states = ['pending', 'subscribed', 'unsubscribed', 'cleaned', 'transactional'];
      outcome = states.includes(detail?.status) ? detail.status : 'accepted_unknown';
    } else if (detail?.title === 'Member Exists') {
      outcome = 'member_exists';
    } else if (detail?.title === 'Forgotten Email Not Subscribed' ||
               /permanently deleted/i.test(detail?.detail || '')) {
      outcome = 'previously_deleted';
    } else if (detail?.title === 'Invalid Resource') {
      outcome = 'invalid_resource';
    } else if (detail?.title === 'Member In Compliance State') {
      outcome = 'compliance_restriction';
    } else if ([401, 403].includes(result.status)) {
      outcome = 'access_denied';
    } else if (result.status === 429) {
      outcome = 'rate_limited';
    }
    logSignup(outcome, result.status);
    if (result.ok || (result.status === 400 && detail?.title === 'Member Exists')) {
      return res.status(200).json({ ok: true });
    }
  } catch (error) {
    logSignup(error?.name === 'TimeoutError' ? 'timeout' : 'network_error');
  }
  return res.status(502).json({ message: 'Couldn’t submit your signup. Please try again later.' });
};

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

  const list = `https://${region}.api.mailchimp.com/3.0/lists/757ea37a97`;
  const signal = AbortSignal.timeout(9000);
  const request = (path, method = 'GET', body) => fetch(list + path, {
    method, signal, redirect: 'error',
    headers: {
      Authorization: 'Basic ' + Buffer.from('transmissionfunk:' + key).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  // Only expose the public hosted form. Never return a member record or raw error.
  async function hostedForm() {
    const response = await request('?fields=subscribe_url_long');
    if (!response.ok) throw new Error('Hosted form unavailable');
    const url = new URL((await response.json()).subscribe_url_long);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.list-manage.com')) {
      throw new Error('Unexpected signup URL');
    }
    return url.href;
  }

  try {
    const result = await request('/members', 'POST', {
      email_address: address, status: 'pending', merge_fields: mergeFields,
    });
    const detail = await result.json().catch(() => null);
    if (result.ok && detail?.status === 'pending') {
      logSignup('pending', result.status);
      return res.status(200).json({ ok: true });
    }

    const duplicate = result.status === 400 && detail?.title === 'Member Exists';
    const restricted = ['Forgotten Email Not Subscribed', 'Member In Compliance State'].includes(detail?.title)
      || /permanently deleted/i.test(detail?.detail || '');
    if (duplicate || restricted || result.ok) {
      if (duplicate) {
        // Mailchimp's documented member identifier. Do not log the address or identifier.
        const id = require('node:crypto').createHash('md5').update(address.toLowerCase()).digest('hex');
        const path = '/members/' + id;
        const lookup = await request(path + '?fields=status');
        const state = lookup.ok ? (await lookup.json()).status : null;
        const known = ['subscribed','unsubscribed','pending','cleaned','transactional','archived'];
        logSignup(known.includes(state) ? 'existing_' + state : 'lookup_unavailable', lookup.status);
        // Never overwrite profile fields, opt someone in, or reset an unsubscribe.
        if (state === 'pending') {
          const retry = await request(path, 'PATCH', { status: 'pending' });
          const data = await retry.json().catch(() => null);
          logSignup(retry.ok && data?.status === 'pending' ? 'pending_rerequested' : 'retry_declined', retry.status);
        }
      } else {
        logSignup(restricted ? 'restricted_contact' : 'unexpected_state', result.status);
      }
      return res.status(200).json({ ok: true, formUrl: await hostedForm() });
    }
    logSignup(result.status === 429 ? 'rate_limited' : result.status === 401 || result.status === 403
      ? 'access_denied' : detail?.title === 'Invalid Resource' ? 'invalid_resource' : 'rejected', result.status);
  } catch (error) {
    logSignup(error?.name === 'TimeoutError' ? 'timeout' : 'network_error');
  }
  return res.status(502).json({ message: 'Couldn’t submit your signup. Please try again later.' });
};

/**
 * Guard for every /api/* route against CSRF and DNS rebinding:
 *  - Host must be 127.0.0.1:<port> or localhost:<port> (rebinding pages carry their own hostname)
 *  - an Origin header, when present, must be our own origin
 *  - every non-GET request needs `X-Logo-Vanity: 1`, a custom header that forces a CORS preflight we never answer
 */
export function apiGuard(req, res, next) {
  const port = req.socket.localPort;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const deny = (error) => res.status(403).json({ ok: false, error });
  if (!hosts.includes(req.headers.host)) return deny('forbidden host');
  const origin = req.headers.origin;
  if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) return deny('forbidden origin');
  if (req.method !== 'GET' && req.headers['x-logo-vanity'] !== '1') return deny('missing X-Logo-Vanity header');
  next();
}

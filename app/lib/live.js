// Server-sent events: pushes changes to open tracking pages and admin screens.
import { HttpError, clientIp } from './http.js';

const channels = new Map(); // channel name -> Set of responses
const perIp = new Map();

export function subscribe(req, res, channel) {
  const ip = clientIp(req);
  if ((perIp.get(ip) || 0) >= 12) throw new HttpError(429, 'Too many open live connections.');
  perIp.set(ip, (perIp.get(ip) || 0) + 1);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  if (!channels.has(channel)) channels.set(channel, new Set());
  channels.get(channel).add(res);
  req.on('close', () => {
    channels.get(channel)?.delete(res);
    if (!channels.get(channel)?.size) channels.delete(channel);
    const n = perIp.get(ip) - 1;
    if (n > 0) perIp.set(ip, n); else perIp.delete(ip);
  });
}

export function publish(channel, data) {
  for (const res of channels.get(channel) || []) res.write(`data: ${JSON.stringify(data)}\n\n`);
}

setInterval(() => {
  for (const set of channels.values()) for (const res of set) res.write(': keep-alive\n\n');
}, 25_000).unref();

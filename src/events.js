import { bus } from './bus.js';

export function registerEvents(app) {
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    bus.on('event', send);
    const beat = setInterval(() => res.write(': beat\n\n'), 15000);
    req.on('close', () => { bus.off('event', send); clearInterval(beat); });
  });
}

import http from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.js';

// Long-lived host entry (Render/Railway/local). Socket.IO pushes a lightweight
// "changed" ping; REST polling remains the source of truth, which is also how
// the serverless deployment works.
const port = Number(process.env.PORT) || 4000;
const server = http.createServer(createApp());
const io = new Server(server, { cors: { origin: '*' } });
io.on('connection', (socket) => {
  socket.on('watch', (sessionId) => socket.join(String(sessionId)));
});
setInterval(() => io.emit('tick', { time: Date.now() }), 5000);
server.listen(port, () => console.log(`qubro-webboost backend on :${port} (in-memory store, no database)`));

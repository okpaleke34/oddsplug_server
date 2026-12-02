// src/lib/socket.ts
import { Server as SocketIOServer } from 'socket.io';
import type { Server as HttpServer } from 'http';

let io: SocketIOServer | null = null;

export function initSocket(server: HttpServer, corsOrigin: string | string[]) {
  if (io) {
    console.warn('Socket.IO already initialized');
    return io;
  }

  io = new SocketIOServer(server, {
    cors: {
      origin: corsOrigin,
      methods: ['GET', 'POST'],
    },
    // Optional: add pingTimeout, etc. if needed
  });

  // Optional: global connection logging / auth middleware
  io.on('connection', (socket) => {
    // console.log(`Socket connected: ${socket.id}`);

    // Example: client can join their own user room
    // socket.on('join_user', (userId: string) => {
    //   socket.join(`user:${userId}`);
    // });

    socket.on('disconnect', () => {
      console.log(`Socket disconnected: ${socket.id}`);
    });
  });

  return io;
}

export function getSocketIO(): SocketIOServer {
  if (!io) {
    console.log("socket failed")
    throw new Error('Socket.IO not initialized. Call initSocket first.');
  }
  console.log("socket working")
  return io;
}
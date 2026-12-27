// src/lib/socket.ts
import { Server as SocketIOServer } from 'socket.io';
import type { Server as HttpServer } from 'http';
import { verifyAccessToken } from '../middlewares/auth.middleware';
import AuthService from '../services/authentication.service';

// Messages for admins only (such as email broadcast progress, which holds users' emails and names)
// go to this room. A socket joins it only after showing a valid access token of an admin account.
export const ADMIN_ROOM = 'admins';
const ADMIN_ROLES = ['admin', 'super_admin', 'root'];

const isAdminToken = async (token: unknown) => {
  if (typeof token !== 'string' || !token) return false;
  const decoded: any = await verifyAccessToken(token);
  const id = decoded?.user?.id;
  if (!id) return false;
  // The role in the token can be up to 15 minutes old: check the one in the database
  const auths = await new AuthService().getAuthentication({ _id: id });
  return !!auths?.[0] && ADMIN_ROLES.includes(auths[0].role);
};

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
    socket.on('join_admin', async (token: unknown, reply?: (ok: boolean) => void) => {
      let ok = false;
      try {
        ok = await isAdminToken(token);
      } catch {
        ok = false;
      }
      if (ok) socket.join(ADMIN_ROOM);
      else socket.leave(ADMIN_ROOM);
      if (typeof reply === 'function') reply(ok);
    });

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
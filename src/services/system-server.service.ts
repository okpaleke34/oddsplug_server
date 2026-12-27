import mongoose from 'mongoose';
import { connectToDB } from '../controllers/engine.controller';
import { getCatalog } from './catalog.service';

/**
 * Scanner servers: the engine's own records (oddsplug_system.server). The engine reads them to know what each
 * machine does, so the shape is kept exactly as the engine writes it:
 *   { name, details: { ram, cores, processor, OS, location }, included_bookmakers: [scanner keys],
 *     roles: ["coordinator" | "fetch" | "compare"], machine_id: "<36-char id>", active: true|false }
 * Servers are switched off (active: false), never deleted from here.
 */
export const SERVER_ROLES = ['coordinator', 'fetch', 'compare'];

export class ServerInputError extends Error {}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const positive = (v: unknown, label: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ServerInputError(`${label} must be a number above 0`);
  return n;
};

async function withServers<T>(work: (model: any) => Promise<T>): Promise<T> {
  const { connection, genericModel } = await connectToDB('server', 'system');
  try {
    return await work(genericModel);
  } finally {
    await connection.close();
  }
}

export const listServers = () => withServers((Server) => Server.find().sort({ active: -1, name: 1 }).lean());

/** Roles and bookmaker keys the form offers: the website's bookmakers (by the key the engine uses) plus any key a server already has. */
export async function serverOptions() {
  const { bookmakers } = await getCatalog();
  const used: string[] = await withServers((Server) => Server.distinct('included_bookmakers'));
  const keys = new Set<string>([...bookmakers.map((b) => b.folder || b.key), ...used].filter(Boolean).map((k) => String(k).toLowerCase()));
  return { roles: SERVER_ROLES, bookmakers: Array.from(keys).sort((a, b) => a.replace(/^_/, '').localeCompare(b.replace(/^_/, ''))) };
}

/** Add (no _id) or change (with _id) a server. Returns the saved record and warnings worth showing. */
export async function saveServer(input: any) {
  const name = text(input?.name, 120);
  if (!name) throw new ServerInputError('Give the server a name');
  const machineId = text(input?.machine_id, 64);
  if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(machineId)) {
    throw new ServerInputError('The machine ID is the 36-character ID the scanner reports for that machine (like 1b4e28ba-2fa1-11d2-883f-0016d3cca427)');
  }
  const roles = Array.from(new Set((Array.isArray(input?.roles) ? input.roles : []).filter((r: unknown) => SERVER_ROLES.includes(r as string)))) as string[];
  if (roles.length === 0) throw new ServerInputError('Choose at least one role');
  const included = Array.from(new Set((Array.isArray(input?.included_bookmakers) ? input.included_bookmakers : [])
    .map((b: unknown) => String(b).trim().toLowerCase())
    .filter((b: string) => /^[a-z0-9_.]{2,40}$/.test(b)))) as string[];
  const details = {
    ram: positive(input?.details?.ram, 'RAM (GB)'),
    cores: Math.round(positive(input?.details?.cores, 'Cores')),
    processor: text(input?.details?.processor, 120),
    OS: text(input?.details?.OS, 160),
    location: text(input?.details?.location, 60),
  };
  const record = { name, details, included_bookmakers: included, roles, machine_id: machineId, active: input?.active === true };

  return withServers(async (Server) => {
    const id = input?._id && mongoose.isValidObjectId(input._id) ? new mongoose.Types.ObjectId(String(input._id)) : null;
    const others = { ...(id ? { _id: { $ne: id } } : {}) };
    if (await Server.exists({ ...others, machine_id: machineId })) throw new ServerInputError('Another server already has this machine ID');
    if (await Server.exists({ ...others, name })) throw new ServerInputError('Another server already has this name');

    const warnings: string[] = [];
    if (record.active && roles.includes('coordinator') && (await Server.exists({ ...others, active: true, roles: 'coordinator' }))) {
      warnings.push('Another active server is already the coordinator. Check the engine expects two.');
    }
    if (record.active && roles.includes('fetch') && included.length === 0) warnings.push('This server fetches but has no bookmakers.');

    const saved = id
      ? await Server.findOneAndUpdate({ _id: id }, { $set: record }, { new: true }).lean()
      : await (async () => {
          // inserted as is, so the record has exactly the engine's fields (no mongoose "__v")
          const { insertedId } = await Server.collection.insertOne({ ...record });
          return Server.findById(insertedId).lean();
        })();
    if (!saved) throw new ServerInputError('Server not found');
    return { server: saved, warnings };
  });
}

import AuthService from './authentication.service';
import AdministratorActivity from '../infrastructure/mongodb/models/administrator-activity.model';

/**
 * Administrators: the accounts with a staff role, and making a user an administrator.
 * Only `root` may use this (checked by the controller); the role rules below are checked again here.
 */

// Staff roles shown on the administrators page, most powerful first
const STAFF_ROLES = ['root', 'super_admin', 'admin', 'support', 'bot'];
// Roles that can be handed out or taken away from this page
const ASSIGNABLE_ROLES = ['admin', 'super_admin'];
// Roles an administrator can be removed from (they go back to a normal user)
const REMOVABLE_ROLES = ['admin', 'super_admin'];

export class AdministratorError extends Error {
  constructor(message: string, public statusCode = 400) {
    super(message);
  }
}

// Latest device of an account (`devices` is a list; older accounts may hold a single object)
const LAST_DEVICE = { $cond: [{ $isArray: '$devices' }, { $arrayElemAt: ['$devices', -1] }, '$devices'] };

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export default class AdministratorService {
  private auth = new AuthService();

  /** Can `caller` change the role of this account? (the page only offers what is allowed) */
  private canManage(caller: any, target: { _id: unknown; role: string }) {
    return (
      caller.role === 'root' &&
      String(caller._id) !== String(target._id) &&
      REMOVABLE_ROLES.includes(target.role)
    );
  }

  /** All staff accounts, most powerful first. */
  async list(caller: any) {
    const rows: any[] = await this.auth.getAggregate([
      { $match: { role: { $in: STAFF_ROLES } } },
      { $addFields: { _last: LAST_DEVICE } },
      {
        $project: {
          username: 1,
          email: 1,
          role: 1,
          createdAt: 1,
          lastLogin: '$_last.lastLogin',
          location: '$_last.location',
        },
      },
    ]);
    return rows
      .sort((a, b) => STAFF_ROLES.indexOf(a.role) - STAFF_ROLES.indexOf(b.role) || +new Date(a.createdAt) - +new Date(b.createdAt))
      .map((row) => ({ ...row, manageable: this.canManage(caller, row) }));
  }

  /** Find users (not yet administrators) by username or email, to make one of them an administrator. */
  async searchUsers(query: string) {
    const q = String(query ?? '').trim().slice(0, 60);
    if (q.length < 2) return [];
    const re = new RegExp(escapeRegex(q), 'i');
    const rows: any[] = await this.auth.getAggregate([
      { $match: { role: { $in: ['user', 'affiliate'] }, $or: [{ username: re }, { email: re }] } },
      { $addFields: { _last: LAST_DEVICE } },
      { $project: { username: 1, email: 1, role: 1, createdAt: 1, location: '$_last.location' } },
      { $limit: 10 },
    ]);
    return rows;
  }

  /** One administrator: account, devices and what they did / what was done to their role. */
  async detail(caller: any, username: string) {
    const [account]: any[] = await this.auth.getAggregate([
      { $match: { username: String(username), role: { $in: STAFF_ROLES } } },
      { $lookup: { from: 'user_details', localField: '_id', foreignField: 'authId', as: 'details' } },
      { $lookup: { from: 'administrators', localField: '_id', foreignField: 'authId', as: 'profile' } },
      {
        $project: {
          username: 1,
          email: 1,
          mobile: 1,
          dialingCode: 1,
          role: 1,
          createdAt: 1,
          details: { $arrayElemAt: ['$details', 0] },
          profile: { $arrayElemAt: ['$profile', 0] },
          // devices without the push-notification keys
          devices: {
            $map: {
              input: { $cond: [{ $isArray: '$devices' }, '$devices', []] },
              as: 'd',
              in: {
                model: '$$d.model',
                type: '$$d.type',
                browser: '$$d.browser',
                location: '$$d.location',
                ip: '$$d.ip',
                firstLogin: '$$d.firstLogin',
                lastLogin: '$$d.lastLogin',
                status: '$$d.status',
              },
            },
          },
        },
      },
    ]);
    if (!account) throw new AdministratorError('Administrator not found.', 404);

    // what this administrator did, and the role changes made to this account
    const activity: any[] = await AdministratorActivity.find({
      $or: [{ authId: account._id }, { 'data.targetId': String(account._id) }],
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    return {
      ...account,
      details: account.details ? { firstName: account.details.firstName, lastName: account.details.lastName } : null,
      profile: account.profile
        ? { level: account.profile.level, access: account.profile.access, lastLogin: account.profile.lastLogin, lastSeen: account.profile.lastSeen }
        : null,
      activity: activity.map((a) => ({ type: a.type, createdAt: a.createdAt, data: a.data })),
      manageable: this.canManage(caller, account),
      assignableRoles: ASSIGNABLE_ROLES,
    };
  }

  /**
   * Give an account a new role: make a user an administrator, change an administrator's level,
   * or remove them (back to a normal user). The change is recorded in the activity log.
   */
  async setRole(caller: any, username: string, role: string) {
    if (caller.role !== 'root') throw new AdministratorError('Only the root account can change administrators.', 403);
    if (![...ASSIGNABLE_ROLES, 'user'].includes(role)) throw new AdministratorError('That role cannot be given here.');

    const [target]: any[] = await this.auth.getAggregate([
      { $match: { username: String(username) } },
      { $project: { username: 1, role: 1 } },
    ]);
    if (!target) throw new AdministratorError('User not found.', 404);
    if (String(target._id) === String(caller._id)) throw new AdministratorError('You cannot change your own role.');
    if (target.role === role) throw new AdministratorError(`${target.username} is already ${role}.`);
    if (['root', 'bot', 'support'].includes(target.role)) {
      throw new AdministratorError(`The ${target.role} role cannot be changed here.`, 403);
    }
    if (role === 'user' && !REMOVABLE_ROLES.includes(target.role)) {
      throw new AdministratorError(`${target.username} is not an administrator.`);
    }

    const updated = await this.auth.updateAuthentication({ _id: target._id } as any, { role } as any);
    if (!updated) throw new AdministratorError('The role could not be changed.', 500);

    await AdministratorActivity.create({
      type: 'role_change',
      authId: caller._id,
      data: {
        actor: caller.username ?? caller.email,
        target: target.username,
        targetId: String(target._id),
        from: target.role,
        to: role,
      },
      status: 1,
    } as any);
    return { username: target.username, from: target.role, role };
  }
}

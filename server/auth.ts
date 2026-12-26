import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Db } from './db.ts';
import { HttpError, conflict } from './errors.ts';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: User;
  }
}

const KEY_LENGTH = 64;
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, fail) => scrypt(password, salt, KEY_LENGTH, (err, key) => (err ? fail(err) : ok(key))));

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string) {
  const [salt, key] = stored.split(':') as [string, string];
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'hex')), Buffer.from(key, 'hex'));
}

export class Auth {
  /** Compared against when the email is unknown, so both failures take equally long. */
  private decoy = hashPassword(randomUUID());

  constructor(
    private db: Db,
    private secret: string,
  ) {}

  private session(row: User) {
    const user: User = { id: row.id, email: row.email, name: row.name, role: row.role };
    return { token: jwt.sign({}, this.secret, { subject: user.id, expiresIn: '7d', algorithm: 'HS256' }), user };
  }

  /** New accounts are always fans. Nothing in the request can change that. */
  async signup(email: string, password: string, name: string) {
    const [row] = await this.db.query<User>(
      `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
      [randomUUID(), email, name, await hashPassword(password)],
    );
    if (!row) throw conflict('email_taken', 'An account with this email already exists. Log in instead.');
    return this.session(row);
  }

  async login(email: string, password: string) {
    const [row] = await this.db.query<User & { password_hash: string }>('SELECT * FROM users WHERE email = $1', [email]);
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.decoy));
    if (!row || !ok) throw new HttpError(401, 'bad_credentials', 'Email or password is wrong.');
    return this.session(row);
  }

  /** Creates the admin from environment variables; there is no API that grants the role. */
  async ensureAdmin(email: string, password: string) {
    await this.db.query(
      `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, 'Admin', $3, 'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = excluded.password_hash`,
      [randomUUID(), email.toLowerCase(), await hashPassword(password)],
    );
  }

  /** The role is read from the database on every request, never trusted from the token. */
  requireUser = async (req: Request, _res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new HttpError(401, 'unauthorized', 'Log in to do this.');
    let id: string | undefined;
    try {
      id = jwt.verify(token, this.secret, { algorithms: ['HS256'] }).sub as string;
    } catch {
      throw new HttpError(401, 'unauthorized', 'Your session has expired. Log in again.');
    }
    const [user] = await this.db.query<User>('SELECT id, email, name, role FROM users WHERE id = $1', [id]);
    if (!user) throw new HttpError(401, 'unauthorized', 'This account no longer exists.');
    req.user = user;
    next();
  };

  requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only admins can do this.');
    next();
  };
}

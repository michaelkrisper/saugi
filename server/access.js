// Access by code word, and where the server keeps the vacuums' sign-in.
//
// With SITE_CODE set, /api answers only to a browser that has sent the code word
// once (POST /api/unlock); it then holds a cookie with a random session of its own,
// good for a year. The sessions lie in DATA_DIR/sessions.json and survive a restart;
// they are stored keyed with the code word, so changing the word locks everyone out.
// The sign-in (server/vacuums.js) lies in DATA_DIR/config.json and never leaves the
// server. Without SITE_CODE there is no /api (the app says so).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COOKIE = 'roscoe_access';
const YEAR = 365 * 24 * 3600;
// The household's browsers; beyond that the oldest sessions go.
const MAX_SESSIONS = 50;
export const json = (body, status = 200, headers = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** A JSON file in `dir`; without a directory (local development) it lasts as long as the process. */
function jsonFile(dir, name) {
  const file = dir ? join(dir, name) : null;
  let memory = null;

  const read = () => {
    if (!file) return memory;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const write = (value) => {
    if (!file) {
      memory = value;
      return;
    }
    if (value === null) return rmSync(file, { force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  return { read, write };
}

export function createAccess({
  code = process.env.SITE_CODE,
  dir = process.env.DATA_DIR,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  const store = jsonFile(dir, 'config.json');
  const kept = jsonFile(dir, 'sessions.json');
  // What is stored of a session (not the cookie's value) -> the second it ends.
  const sessions = new Map(Object.entries(kept.read() ?? {}));
  const stored = (session) => createHmac('sha256', code).update(`roscoe session v1 ${session}`).digest('hex');
  const cookie = (value, age) =>
    `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

  /** Whether the request carries the cookie of a session. */
  const allowed = (headers) => {
    if (!code) return true;
    const sent = `; ${headers.cookie ?? ''}`.split(`; ${COOKIE}=`)[1]?.split(';')[0] ?? '';
    return !!sent && sessions.get(stored(sent)) > now();
  };

  /** POST /api/unlock. `mayTry` says whether this client may guess the code word again. */
  async function unlock(request, mayTry) {
    if (!mayTry()) return json({ error: 'Too many attempts. Please try again later.' }, 429);
    const given = (await request.json().catch(() => null))?.code;
    if (typeof given !== 'string' || !same(given.trim(), code))
      return json({ error: 'Wrong code word.' }, 403);
    const session = randomBytes(32).toString('hex');
    for (const [key, ends] of sessions) if (ends <= now()) sessions.delete(key);
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    sessions.set(stored(session), now() + YEAR);
    kept.write(Object.fromEntries(sessions));
    return json(null, 204, { 'set-cookie': cookie(session, YEAR) });
  }

  return { enabled: !!code, allowed, unlock, store };
}

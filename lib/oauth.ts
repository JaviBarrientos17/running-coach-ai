import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getRedis } from "./redis.js";

export const ISSUER = "https://running-coach-ai-blush.vercel.app";
export const RESOURCE = ISSUER + "/api/mcp";
export const METADATA = ISSUER + "/.well-known/oauth-protected-resource/api/mcp";
// Exact HTTPS callbacks only. Existing ChatGPT client records remain valid.
const CLIENT_REDIRECTS: ReadonlySet<string> = new Set([
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://claude.ai/api/mcp/auth_callback",
]);
export function allowedClientRedirect(value: unknown): value is string {
  return typeof value === "string" && CLIENT_REDIRECTS.has(value);
}
export const CALLBACK = ISSUER + "/api/auth/callback";
export const SCOPE = "garmin:read";
export const OFFLINE_SCOPE = "offline_access";
const SCOPES = [SCOPE, OFFLINE_SCOPE].join(" ");
export function requestedScope(value: unknown): string | null {
  if (value === undefined) return SCOPE;
  if (typeof value !== "string") return null;
  const scopes = new Set(value.split(" "));
  if (!scopes.has(SCOPE) || [...scopes].some(s => s !== SCOPE && s !== OFFLINE_SCOPE)) return null;
  return scopes.has(OFFLINE_SCOPE) ? SCOPES : SCOPE;
}
export const OWNER = "44582104";
export const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 86400;
const prefix = "running-coach:oauth:v1:";
export const random = () => randomBytes(32).toString("base64url");
export const hash = (v: string) => createHash("sha256").update(v).digest("base64url");
export const validOpaque = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
export function equal(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function pkce(verifier: unknown, challenge: string) {
  return typeof verifier === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && equal(hash(verifier), challenge);
}
export type Client = { redirect: string; method: "none"|"client_secret_basic"|"client_secret_post"; secretHash?: string };
export type Grant = { clientId: string; redirect: string; challenge: string; resource: string; scope: string; state?: string };
export type Pending = Grant & { cookieHash: string };
export type Session = { clientId: string; resource: string; scope: string; subject: string; family: string; exp: number };
const key = (kind: string, id: string) => prefix + kind + ":" + hash(id);
export async function put<T>(kind: string, id: string, value: T, ttl?: number) {
  if (ttl) await getRedis().set(key(kind,id), value, { ex: ttl });
  else await getRedis().set(key(kind,id), value);
}
export async function get<T>(kind: string, id: string): Promise<T|null> {
  return getRedis().get<T>(key(kind,id));
}
export async function take<T>(kind: string, id: string): Promise<T|null> {
  return getRedis().getdel<T>(key(kind,id));
}
export async function remove(kind: string, id: string) {
  await getRedis().del(key(kind,id));
}
export function resourceValid(resource: unknown) {
  return resource === undefined || resource === RESOURCE;
}
export async function issueTokens(grant: Pick<Grant,"clientId"|"resource"|"scope">, existingFamily?: string) {
  const family = existingFamily ?? random();
  const access = random(), refresh = random();
  const base = {clientId: grant.clientId, resource: grant.resource, scope: grant.scope, subject: OWNER, family};
  const now = Math.floor(Date.now()/1000);
  if (!existingFamily) await put("family", family, {subject: OWNER}, REFRESH_TTL);
  await put("access", access, {...base, exp: now + ACCESS_TTL}, ACCESS_TTL);
  await put("refresh", refresh, {...base, exp: now + REFRESH_TTL}, REFRESH_TTL);
  return {access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: grant.scope};
}
export function validSession(s: Session|null): s is Session {
  return !!s && s.subject === OWNER && s.resource === RESOURCE && (s.scope === SCOPE || s.scope === SCOPES) && s.exp > Math.floor(Date.now()/1000);
}
export async function activeSession(kind: "access"|"refresh", token: unknown) {
  if (!validOpaque(token)) return null;
  const s = await get<Session>(kind, token);
  if (!validSession(s) || (await get<{subject:string}>("family",s.family))?.subject !== OWNER) return null;
  return s;
}
export function unauthorized(res: any) {
  res.setHeader("WWW-Authenticate", 'Bearer resource_metadata="' + METADATA + '", scope="' + SCOPE + '"');
  res.status(401).json({error:"unauthorized"});
}

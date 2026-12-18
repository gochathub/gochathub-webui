// Admin user management (ADR-030). Plain calls, no cache: the admin views
// reload after every action so they always show the server's state.
// Destructive calls carry the admin's password (and TOTP code) in the body.
import client, { ApiError, unwrap } from "@src/api/client";
import type { components } from "@src/api/schema";

export type AdminUser = components["schemas"]["AdminUser"];
export type AdminUserDetail = components["schemas"]["AdminUserDetail"];
export type AuditEntry = components["schemas"]["AuditEntry"];
// bot accounts never reach the admin UI (the server hides them)
export type Role = Exclude<AdminUser["role"], "bot">;
export type NotifMode = "all" | "mentions" | "directs" | "never";
export type Reauth = { password: string; code?: string };

export const PAGE_SIZE = 25;

const path = (userId: string) => ({ params: { path: { userId } } });

// empty code means "none": the server only wants it when 2FA is on
const reauthBody = (r: Reauth) => ({
  password: r.password,
  ...(r.code ? { code: r.code } : {}),
});

export const listUsers = async (q: string, offset: number) =>
  unwrap(
    await client.GET("/admin/users", {
      params: { query: { q: q || undefined, limit: PAGE_SIZE, offset } },
    }),
  );

export const getUser = async (userId: string) =>
  unwrap(await client.GET("/admin/users/{userId}", path(userId)));

export const setEnabled = async (userId: string, enabled: boolean) =>
  unwrap(
    await client.PATCH("/admin/users/{userId}", {
      ...path(userId),
      body: { enabled },
    }),
  );

export const setRole = async (userId: string, role: Role, r: Reauth) =>
  unwrap(
    await client.PUT("/admin/users/{userId}/role", {
      ...path(userId),
      body: { ...reauthBody(r), role },
    }),
  );

export const setPassword = async (
  userId: string,
  newPassword: string,
  r: Reauth,
) =>
  unwrap(
    await client.PUT("/admin/users/{userId}/password", {
      ...path(userId),
      body: { ...reauthBody(r), new_password: newPassword },
    }),
  );

export const resetTotp = async (userId: string, r: Reauth) =>
  unwrap(
    await client.DELETE("/admin/users/{userId}/2fa", {
      ...path(userId),
      body: reauthBody(r),
    }),
  );

export const resetPasskeys = async (userId: string, r: Reauth) =>
  unwrap(
    await client.DELETE("/admin/users/{userId}/passkeys", {
      ...path(userId),
      body: reauthBody(r),
    }),
  );

export const deleteUser = async (userId: string, r: Reauth) =>
  unwrap(
    await client.DELETE("/admin/users/{userId}", {
      ...path(userId),
      body: reauthBody(r),
    }),
  );

// roomId null = the user's default mode
export const setNotifMode = async (
  userId: string,
  roomId: string | null,
  mode: NotifMode,
) =>
  unwrap(
    await client.POST("/admin/users/{userId}/notifications", {
      ...path(userId),
      body: { room_id: roomId, mode },
    }),
  );

export const disableDigest = async (userId: string) =>
  unwrap(
    await client.DELETE("/admin/users/{userId}/email-digest", path(userId)),
  );

export const listAudit = async (
  action: string,
  cursor: { before: string; id: string } | null,
  target?: string,
) =>
  unwrap(
    await client.GET("/admin/audit", {
      params: {
        query: {
          action: action || undefined,
          target,
          before: cursor?.before,
          before_id: cursor?.id,
          limit: 50,
        },
      },
    }),
  );

// Text for a failed admin call; `conflict` is action-specific.
export function adminErrorText(e: unknown, conflict: string): string {
  if (!(e instanceof ApiError))
    return "Something went wrong. Please try again.";
  switch (e.code) {
    case "unauthorized":
      return "Wrong password or code.";
    case "rate_limited":
      return "Too many failed attempts. Try again in 10 minutes.";
    case "conflict":
      return conflict;
    case "not_found":
      return "That user no longer exists.";
    case "validation":
      return e.message;
    default:
      return "Something went wrong. Please try again.";
  }
}

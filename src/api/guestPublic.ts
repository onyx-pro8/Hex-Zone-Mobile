/**
 * Anonymous guest-facing API calls. Unlike `@/api/client` these endpoints
 * must NOT carry a member Bearer token (the guest is not signed in yet).
 * Mirrors the web client's `services/api/accessPermissions.ts` +
 * `services/api/guestSession.ts` flow.
 */
import axios, { AxiosError, type AxiosInstance } from "axios";
import { API_BASE_URL } from "./client";

const guestAxios: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  headers: { "Content-Type": "application/json" },
  timeout: 20000,
});

function unwrapEnvelope(raw: unknown): unknown {
  if (
    raw &&
    typeof raw === "object" &&
    "status" in raw &&
    (raw as { status?: string }).status === "success" &&
    "data" in raw
  ) {
    return (raw as { data: unknown }).data;
  }
  return raw;
}

function readString(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function readZoneId(row: Record<string, unknown>): string | undefined {
  const direct = readString(row, ["zone_id", "zoneId"]);
  if (direct) return direct;
  const zones = row.zone_ids ?? row.zoneIds;
  if (Array.isArray(zones)) {
    const first = zones.find(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    );
    if (first) return first.trim();
  }
  return undefined;
}

function readErrorBody(body: unknown): {
  code?: string;
  message: string;
} {
  if (body && typeof body === "object") {
    const row = body as Record<string, unknown>;
    const detail = row.detail;
    if (detail && typeof detail === "object") {
      const detailRow = detail as Record<string, unknown>;
      const code = readString(detailRow, ["error_code", "errorCode"]);
      const message =
        readString(detailRow, ["message", "detail"]) ??
        readString(row, ["message", "detail"]) ??
        "Request failed";
      return { ...(code ? { code } : {}), message };
    }
    const message =
      readString(row, ["detail", "message"]) ?? "Request failed";
    const code = readString(row, ["error_code", "errorCode"]);
    return { ...(code ? { code } : {}), message };
  }
  return { message: "Request failed" };
}

function mapGuestAccessErrorCode(code?: string, fallback?: string): string {
  const c = String(code ?? "").trim().toUpperCase();
  if (c === "INVALID_GUEST_TOKEN" || c === "TOKEN_ZONE_MISMATCH") {
    return "This invite link is invalid. Ask your host for a new guest invite.";
  }
  if (c === "TOKEN_DEPLETED") {
    return "This guest QR code has already been used. Ask your host for a new one.";
  }
  if (c === "TOKEN_EXPIRED") {
    return "This guest QR code has expired. Ask your host for a new one.";
  }
  if (c === "TOKEN_REVOKED") {
    return "This guest QR code is no longer valid. Ask your host for a new one.";
  }
  if (c === "GUEST_NOT_AUTHORIZED_FOR_ZONE") {
    return "Access denied for this zone. Please choose an authorized zone.";
  }
  if (c === "GUEST_CHAT_QUEUE_WAITING") {
    return "Wait for the administrator to message you first, or for earlier guests to be approved or rejected.";
  }
  if (c === "PERMISSION_MANUAL_DISABLED") {
    return "Permission events are automatic from the guest access workflow.";
  }
  return fallback ?? "Request failed";
}

/* --------------------------------------------------------------------- */
/*                          1. Member invite join                        */
/* --------------------------------------------------------------------- */

export type QrJoinPayload = {
  token: string;
  email: string;
  password: string;
  first_name: string;
  last_name: string;
  /** Omitted for Family member invites; server copies the admin address. */
  address?: string;
  phone?: string;
  /** Required for system-admin invites (new Individual user account). */
  zone_id?: string;
  /** Required for system-admin Individual invites — public Communal ID. */
  communal_id?: string;
};

export type QrInvitePreview = {
  invite_kind: "member" | "new_network_admin";
  account_type: string;
  zone_id?: string | null;
  /** True when the inviter account has no remaining member seats. */
  members_at_capacity?: boolean;
};

export type QrJoinResult = {
  data: {
    id: number | string;
    email: string;
    zone_id: string;
    first_name: string;
    last_name: string;
    account_type?: string;
    account_owner_id?: number | null;
    role?: string;
    /** Rendered welcome toast text after a network-admin member invite. */
    joinWelcomeMessage?: string | null;
    join_welcome_message?: string | null;
  } | null;
  error: string | null;
  status?: number;
};

export async function previewQrInviteToken(
  token: string,
): Promise<{ data: QrInvitePreview | null; error: string | null; status?: number }> {
  try {
    const res = await guestAxios.get<unknown>("/utils/qr/preview", {
      params: { token },
      validateStatus: () => true,
    });
    if (res.status >= 400) {
      const { message } = readErrorBody(res.data);
      return { data: null, error: message, status: res.status };
    }
    const data = unwrapEnvelope(res.data) as QrInvitePreview;
    return { data, error: null, status: res.status };
  } catch (e) {
    const status = e instanceof AxiosError ? e.response?.status : undefined;
    const msg =
      e instanceof Error ? e.message : "Could not load invite details.";
    return { data: null, error: msg, ...(status ? { status } : {}) };
  }
}

export async function joinWithQrToken(
  payload: QrJoinPayload,
): Promise<QrJoinResult> {
  try {
    const res = await guestAxios.post<unknown>("/utils/qr/join", payload, {
      validateStatus: () => true,
    });
    if (res.status >= 400) {
      const { message } = readErrorBody(res.data);
      return { data: null, error: message, status: res.status };
    }
    const data = unwrapEnvelope(res.data);
    return {
      data: (data as QrJoinResult["data"]) ?? null,
      error: null,
      status: res.status,
    };
  } catch (e) {
    const status = e instanceof AxiosError ? e.response?.status : undefined;
    const msg =
      e instanceof Error ? e.message : "Could not complete invite join.";
    return { data: null, error: msg, ...(status ? { status } : {}) };
  }
}

/* --------------------------------------------------------------------- */
/*                       2. Anonymous guest permission                   */
/* --------------------------------------------------------------------- */

export type AnonymousGuestPermissionBody = {
  guest_qr_token?: string;
  zone_id?: string;
  network_id?: string;
  guest_name: string;
  event_id?: string;
  device_id?: string;
  location?: { lat: number; lng: number };
  sig?: string;
};

export type AnonymousGuestPermissionResult =
  | {
      ok: true;
      status: "EXPECTED" | "UNEXPECTED";
      message: string;
      guestId?: string;
      zoneId?: string;
      exchange_code?: string;
      exchange_expires_at?: string;
      chat_access_token?: string;
      chat_queue_waiting?: boolean;
      call_fullscreen?: boolean;
      admin_avatar_url?: string;
    }
  | { ok: false; errorCode?: string; message: string };

export type GuestQrTokenPreview = {
  zone_id: string;
  event_id: string | null;
  is_network_access: boolean;
  has_event_id: boolean;
};

/**
 * Public: resolve Event ID / zone from opaque gt for the check-in form.
 *
 * `retryable` is true when the server could not be reached or answered with a
 * server error (for example while it is waking up); false when the QR itself
 * cannot be used (unknown, revoked, expired or already used).
 */
export async function previewGuestQrToken(
  guestQrToken: string,
): Promise<
  | { ok: true; data: GuestQrTokenPreview }
  | { ok: false; message: string; retryable: boolean }
> {
  const gt = guestQrToken.trim();
  if (!gt) return { ok: false, message: "Missing guest QR token.", retryable: false };
  try {
    const res = await guestAxios.get<unknown>("/api/access/qr-tokens/preview", {
      params: { guest_qr_token: gt },
      validateStatus: () => true,
    });
    if (res.status >= 400) {
      const { code, message } = readErrorBody(res.data);
      return {
        ok: false,
        message: mapGuestAccessErrorCode(code, message),
        retryable: res.status >= 500,
      };
    }
    const data = unwrapEnvelope(res.data);
    const row =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const zone_id = readString(row, ["zone_id", "zoneId"]) ?? "";
    const event_id = readString(row, ["event_id", "eventId"]) ?? null;
    const is_network_access = Boolean(row.is_network_access ?? row.isNetworkAccess);
    // An answer without a zone is not the preview (e.g. a page shown while the
    // server starts), so it is worth asking again.
    if (!zone_id) return { ok: false, message: "Invalid guest QR preview.", retryable: true };
    return {
      ok: true,
      data: {
        zone_id,
        event_id,
        is_network_access,
        has_event_id: Boolean(event_id) || Boolean(row.has_event_id),
      },
    };
  } catch (err) {
    // No answer at all: timeout or no connection.
    const ax = err as AxiosError;
    const { message } = readErrorBody(ax.response?.data);
    return { ok: false, message: message || "Could not preview guest QR.", retryable: true };
  }
}

export async function submitAnonymousGuestPermission(
  body: AnonymousGuestPermissionBody,
): Promise<AnonymousGuestPermissionResult> {
  const hasToken = Boolean(body.guest_qr_token?.trim());
  const hasZone = Boolean(body.zone_id?.trim());
  const hasNetwork = Boolean(body.network_id?.trim());
  if (!hasToken && !hasZone && !hasNetwork) {
    return { ok: false, message: "Missing zone, network id, or guest access token." };
  }
  try {
    const res = await guestAxios.post<unknown>(
      "/api/access/permission",
      body,
      { validateStatus: () => true },
    );
    if (res.status >= 400) {
      const { code, message } = readErrorBody(res.data);
      return {
        ok: false,
        ...(code ? { errorCode: code } : {}),
        message: mapGuestAccessErrorCode(code, message),
      };
    }
    const data = unwrapEnvelope(res.data);
    const row =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const st = readString(row, ["status", "access_status"])?.toUpperCase();
    const message = readString(row, ["message", "detail", "msg"]) ?? "";
    const guestId = readString(row, ["guest_id", "guestId"]);
    const zoneId = readZoneId(row);
    const exchange_code = readString(row, ["exchange_code", "exchangeCode"]);
    const exchange_expires_at = readString(row, [
      "exchange_expires_at",
      "exchangeExpiresAt",
    ]);
    const chat_access_token = readString(row, ["chat_access_token", "chatAccessToken"]);
    const chat_queue_waiting =
      row.chat_queue_waiting === true || row.chatQueueWaiting === true;
    const call_fullscreen =
      row.call_fullscreen === true || row.callFullscreen === true;
    const admin_avatar_url = readString(row, ["admin_avatar_url", "adminAvatarUrl"]);
    const exchangeFields =
      exchange_code && exchange_code.trim()
        ? {
            exchange_code: exchange_code.trim(),
            ...(exchange_expires_at?.trim()
              ? { exchange_expires_at: exchange_expires_at.trim() }
              : {}),
          }
        : {};
    const chatFields = {
      ...(chat_access_token ? { chat_access_token } : {}),
      ...(chat_queue_waiting ? { chat_queue_waiting: true } : {}),
      ...(call_fullscreen ? { call_fullscreen: true } : {}),
      ...(admin_avatar_url ? { admin_avatar_url } : {}),
    };

    if (st === "EXPECTED") {
      return {
        ok: true,
        status: "EXPECTED",
        message: message || "You are expected.",
        ...(guestId ? { guestId } : {}),
        ...(zoneId ? { zoneId } : {}),
        ...exchangeFields,
        ...chatFields,
      };
    }
    return {
      ok: true,
      status: "UNEXPECTED",
      message: message || "Waiting for approval.",
      ...(guestId ? { guestId } : {}),
      ...(zoneId ? { zoneId } : {}),
      ...exchangeFields,
      ...chatFields,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Request failed";
    return { ok: false, message: msg };
  }
}

/* --------------------------------------------------------------------- */
/*                       3. Guest access session poll                    */
/* --------------------------------------------------------------------- */

export type GuestAccessSessionStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "UNKNOWN";

export type GuestAccessSessionPollResult = {
  status: GuestAccessSessionStatus;
  message?: string;
  exchange_code?: string;
  exchange_expires_at?: string;
  /** Guest JWT for the existing chat screen while a network request is still pending. */
  chat_access_token?: string;
  /** True when another earlier pending guest currently holds the chat slot. */
  chat_queue_waiting?: boolean;
  /** Escalated access-reject call: guest should show fullscreen outgoing card. */
  call_fullscreen?: boolean;
  error: string | null;
};

export async function pollGuestAccessSession(
  guestId: string,
  zoneId?: string,
): Promise<GuestAccessSessionPollResult> {
  const id = guestId.trim();
  const z = String(zoneId ?? "").trim();
  if (!id) return { status: "UNKNOWN", error: "Missing guest id." };
  const path = `/api/access/session/${encodeURIComponent(id)}`;
  try {
    const res = await guestAxios.get<unknown>(path, {
      ...(z ? { params: { zone_id: z } } : {}),
      validateStatus: () => true,
    });
    if (res.status >= 400) {
      const { code, message } = readErrorBody(res.data);
      return {
        status: "UNKNOWN",
        error: mapGuestAccessErrorCode(
          code,
          message || `Request failed (${res.status})`,
        ),
      };
    }
    const data = unwrapEnvelope(res.data);
    const row =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const st = readString(row, [
      "status",
      "approval_status",
      "session_status",
    ])?.toUpperCase();
    const message = readString(row, ["message", "detail", "msg"]);
    if (st === "APPROVED" || st === "GRANTED") {
      const exchange_code = readString(row, ["exchange_code", "exchangeCode"]);
      const exchange_expires_at = readString(row, [
        "exchange_expires_at",
        "exchangeExpiresAt",
      ]);
      return {
        status: "APPROVED",
        ...(message ? { message } : {}),
        ...(exchange_code ? { exchange_code } : {}),
        ...(exchange_expires_at ? { exchange_expires_at } : {}),
        error: null,
      };
    }
    if (st === "REJECTED" || st === "DENIED") {
      return {
        status: "REJECTED",
        ...(message ? { message } : {}),
        error: null,
      };
    }
    if (st === "PENDING" || st === "REVIEW" || st === "WAITING") {
      const chat_access_token = readString(row, ["chat_access_token", "chatAccessToken"]);
      const chat_queue_waiting =
        row.chat_queue_waiting === true || row.chatQueueWaiting === true;
      const call_fullscreen =
        row.call_fullscreen === true || row.callFullscreen === true;
      return {
        status: "PENDING",
        ...(message ? { message } : {}),
        ...(chat_access_token ? { chat_access_token } : {}),
        ...(chat_queue_waiting ? { chat_queue_waiting: true } : {}),
        ...(call_fullscreen ? { call_fullscreen: true } : {}),
        error: null,
      };
    }
    return {
      status: "UNKNOWN",
      ...(message ? { message } : {}),
      error: null,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Request failed";
    return { status: "UNKNOWN", error: msg };
  }
}

/* --------------------------------------------------------------------- */
/*                4. Guest session exchange (anonymous bearer)           */
/* --------------------------------------------------------------------- */

export type GuestSessionExchangeRequest = {
  guest_id: string;
  zone_id: string;
  exchange_code: string;
  device_id?: string;
};

export type GuestSessionExchangeData = {
  access_token: string;
  token_type: string;
  expires_in: number;
  guest: {
    guest_id: string;
    display_name: string;
    zone_ids: string[];
    allowed_message_types: string[];
  };
};

export type GuestSessionExchangeResult = {
  data: GuestSessionExchangeData | null;
  error: string | null;
  status?: number;
};

export async function exchangeGuestSession(
  body: GuestSessionExchangeRequest,
): Promise<GuestSessionExchangeResult> {
  try {
    const res = await guestAxios.post<unknown>(
      "/api/access/guest-session",
      body,
      { validateStatus: () => true },
    );
    if (res.status === 404) {
      return {
        data: null,
        error:
          "Guest session API is not available yet (404). Ask your host to update the server.",
        status: 404,
      };
    }
    if (res.status >= 400) {
      const { message } = readErrorBody(res.data);
      return { data: null, error: message, status: res.status };
    }
    const data = unwrapEnvelope(res.data);
    const row =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const access_token = readString(row, ["access_token", "accessToken"]);
    if (!access_token) {
      return {
        data: null,
        error: "Unexpected response from guest session exchange.",
        status: res.status,
      };
    }
    const token_type =
      readString(row, ["token_type", "tokenType"]) ?? "Bearer";
    const expires_in =
      typeof row.expires_in === "number" && Number.isFinite(row.expires_in)
        ? row.expires_in
        : typeof row.expiresIn === "number" && Number.isFinite(row.expiresIn)
          ? row.expiresIn
          : 3600;
    const g =
      row.guest && typeof row.guest === "object" && !Array.isArray(row.guest)
        ? (row.guest as Record<string, unknown>)
        : {};
    const guest_id = readString(g, ["guest_id", "guestId"]) ?? "";
    const display_name = readString(g, ["display_name", "displayName"]) ?? "";
    const zone_ids = Array.isArray(g.zone_ids)
      ? (g.zone_ids as unknown[]).filter(
          (x): x is string => typeof x === "string" && x.trim().length > 0,
        )
      : [];
    const allowedRaw = g.allowed_message_types ?? g.allowedMessageTypes;
    const allowed_message_types: string[] = Array.isArray(allowedRaw)
      ? (allowedRaw as unknown[])
          .filter(
            (x): x is string => typeof x === "string" && x.trim().length > 0,
          )
          .map((s) => s.trim().toUpperCase())
      : ["PERMISSION", "CHAT"];

    return {
      data: {
        access_token,
        token_type,
        expires_in,
        guest: { guest_id, display_name, zone_ids, allowed_message_types },
      },
      error: null,
      status: res.status,
    };
  } catch (e) {
    const status = e instanceof AxiosError ? e.response?.status : undefined;
    const msg = e instanceof Error ? e.message : "Request failed";
    return { data: null, error: msg, ...(status ? { status } : {}) };
  }
}

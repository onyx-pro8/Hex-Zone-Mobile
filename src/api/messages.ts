import { API_BASE_URL, request } from "./client";
import {
  getMessageTypeCategory,
  getMessageScopeForType,
  toMessageType,
  type MessageCategory,
  type MessageScope,
  type MessageType,
} from "@/lib/messageTypes";
import { normalizePermissionVisibilityToken } from "@/lib/permissionVisibility";
import {
  extractServicePaFields,
  formatTopicPath,
} from "@/lib/servicePaTopics";
import { extractMessageImages } from "@/lib/messageImages";

export type MessageVisibility = MessageScope;

/** Placeholder `sender_id` when the logical sender is a guest without a numeric owner id. */
export const GUEST_LOGICAL_SENDER_ID = 0;

export type Message = {
  id: string;
  zone_id: string;
  sender_id: number;
  receiver_id: number | null;
  type: MessageType;
  category: MessageCategory;
  scope: MessageScope;
  visibility: MessageVisibility;
  message: string;
  created_at: string;
  /** Sender coordinates when provided by the server or geo-propagation metadata. */
  latitude?: number | null;
  longitude?: number | null;
  raw_payload: Record<string, unknown> | null;
  guest_sender_id?: string;
  guest_id?: string | null;
  /** True when the guest sender was recently active on a guest API. */
  guest_online?: boolean;
  /** True when the member sender is online. Absent when the server withheld it. */
  sender_online?: boolean;
  permission_visibility?: string | null;
  read_by_owner_ids?: number[] | null;
  is_read_by_viewer?: boolean | null;
  subject?: string | null;
  topic?: string | null;
  subtopic?: string | null;
  topic_label?: string | null;
  /** Sender home/account network id for the inbox zone heading. */
  relevant_zone_network_id?: string | null;
  relevant_zone_name?: string | null;
  /** `{delivery zone} ({sender network id})` or `My zone and N more zones`. */
  relevant_zone_label?: string | null;
  /** Up to 5 image URLs (https or data:) attached to the message. */
  images?: string[];
  /** Button under the message, e.g. "View product" on an MDTMS listing. */
  link?: { url: string; label: string };
};

export type ListMessagesParams = {
  owner_id: number;
  other_owner_id?: number;
  skip?: number;
  limit?: number;
};

export type SendMessagePayload = {
  message: string;
  type: MessageType;
  zone_id?: string;
  receiver_id?: number;
  guest_id?: string;
  /** Sender's broadcast name, embedded so receivers can show a friendly identity. */
  broadcast_name?: string;
  images?: string[];
};

function toLegacyTypeFromVisibility(visibility: unknown): MessageType | null {
  if (visibility === "private") return "PRIVATE";
  if (visibility === "public") return "SERVICE";
  return null;
}

function normalizeReceiverId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeOwnerNumericId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }
  return null;
}

function coerceMessageCategory(value: unknown): MessageCategory | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (key === "alarm") return "Alarm";
  if (key === "alert") return "Alert";
  if (key === "access") return "Access";
  return null;
}

function coerceMessageScope(value: unknown): MessageScope | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (key === "public" || key === "private") return key;
  return null;
}

function readCoordinate(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractMessagePosition(
  ...sources: Array<Record<string, unknown> | null | undefined>
): { latitude: number; longitude: number } | null {
  for (const source of sources) {
    if (!source) continue;
    const lat = readCoordinate(source.latitude ?? source.lat);
    const lng = readCoordinate(source.longitude ?? source.lng ?? source.lon);
    if (lat != null && lng != null) {
      return { latitude: lat, longitude: lng };
    }
    const position = source.position;
    if (position && typeof position === "object" && !Array.isArray(position)) {
      const nested = position as Record<string, unknown>;
      const nestedLat = readCoordinate(nested.latitude ?? nested.lat);
      const nestedLng = readCoordinate(nested.longitude ?? nested.lng ?? nested.lon);
      if (nestedLat != null && nestedLng != null) {
        return { latitude: nestedLat, longitude: nestedLng };
      }
    }
    const origin = source.origin;
    if (origin && typeof origin === "object" && !Array.isArray(origin)) {
      const nested = origin as Record<string, unknown>;
      const nestedLat = readCoordinate(nested.latitude ?? nested.lat);
      const nestedLng = readCoordinate(nested.longitude ?? nested.lng ?? nested.lon);
      if (nestedLat != null && nestedLng != null) {
        return { latitude: nestedLat, longitude: nestedLng };
      }
    }
  }
  return null;
}

function normalizeGuestSenderIdString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

export function extractGuestSenderId(
  row: Record<string, unknown>,
  msgRecord: Record<string, unknown> | null,
  structuredPayload: Record<string, unknown> | null,
): string | null {
  const tryObj = (o: Record<string, unknown> | null) => {
    if (!o) return null;
    return (
      normalizeGuestSenderIdString(o.guest_id) ??
      normalizeGuestSenderIdString(o.guestId) ??
      null
    );
  };
  return tryObj(row) ?? tryObj(msgRecord) ?? tryObj(structuredPayload) ?? null;
}

function readAccessGuestIdContract(
  row: Record<string, unknown>,
  msgRecord: Record<string, unknown> | null,
  rowStructuredPayload: Record<string, unknown> | null,
  type: MessageType,
): string | null | undefined {
  if (type !== "PERMISSION" && type !== "CHAT") return undefined;
  const read = (o: Record<string, unknown> | null): string | null | undefined => {
    if (!o) return undefined;
    if (Object.prototype.hasOwnProperty.call(o, "guest_id")) {
      const v = o.guest_id;
      if (v === null) return null;
      if (typeof v === "string") {
        const t = v.trim();
        return t.length > 0 ? t : null;
      }
      return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(o, "guestId")) {
      const v = o.guestId;
      if (v === null) return null;
      if (typeof v === "string") {
        const t = v.trim();
        return t.length > 0 ? t : null;
      }
      return undefined;
    }
    return undefined;
  };
  const top = read(row);
  if (top !== undefined) return top;
  const mid = read(msgRecord);
  if (mid !== undefined) return mid;
  return read(rowStructuredPayload);
}

function extractPermissionVisibility(
  row: Record<string, unknown>,
  msgRecord: Record<string, unknown> | null,
  rowStructuredPayload: Record<string, unknown> | null,
  type: MessageType,
): string | null | undefined {
  if (type !== "PERMISSION") return undefined;
  const pick = (o: Record<string, unknown> | null): string | null | undefined => {
    if (!o) return undefined;
    if (Object.prototype.hasOwnProperty.call(o, "permission_visibility")) {
      return normalizePermissionVisibilityToken(o.permission_visibility);
    }
    if (Object.prototype.hasOwnProperty.call(o, "permissionVisibility")) {
      return normalizePermissionVisibilityToken(o.permissionVisibility);
    }
    return undefined;
  };
  return pick(row) ?? pick(msgRecord) ?? pick(rowStructuredPayload);
}

/** Newest first so day headers stay in order (Today, then older dates). */
export function sortInboxAccessMessages(list: Message[]): Message[] {
  return [...list].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

function coerceMessageBodyText(
  row: Record<string, unknown>,
  msgRecord: Record<string, unknown> | null,
): string {
  const servicePa = extractServicePaFields(msgRecord ?? row);
  if (servicePa.description) return servicePa.description;

  const text = row.message;
  if (typeof text === "string") {
    if (servicePa.subject && text.trim() === servicePa.subject) {
      return "";
    }
    return text;
  }
  const msg = row.msg;
  if (msg && typeof msg === "object" && !Array.isArray(msg)) {
    const nested = msg as Record<string, unknown>;
    const t = nested.description ?? nested.text ?? nested.body ?? nested.message;
    if (typeof t === "string") return t;
  }
  return "";
}

function permissionBodyFallback(meta: Record<string, unknown> | null): string {
  if (!meta || Object.keys(meta).length === 0) return "(Permission traffic)";
  const status =
    typeof meta.status === "string"
      ? meta.status
      : typeof meta.state === "string"
        ? meta.state
        : "";
  const action =
    typeof meta.action === "string"
      ? meta.action
      : typeof meta.event === "string"
        ? meta.event
        : "";
  const code =
    typeof meta.code === "string"
      ? meta.code
      : typeof meta.reason === "string"
        ? meta.reason
        : "";
  const parts = [
    status && `status: ${status}`,
    action && `event: ${action}`,
    code && `detail: ${code}`,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  try {
    return JSON.stringify(meta);
  } catch {
    return "(Permission traffic)";
  }
}

export function normalizeMessage(raw: unknown): Message | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = row.id;
  const zoneIdRaw = row.zone_id ?? row.zoneId;
  const senderId = row.sender_id;
  const createdAt = row.created_at;
  const visibility = row.visibility;
  const directType = toMessageType(row.type ?? row.message_type);
  const fallbackType = toLegacyTypeFromVisibility(visibility);
  const type = directType ?? fallbackType ?? "UNKNOWN";
  const meta = {
    category: getMessageTypeCategory(type),
    scope: getMessageScopeForType(type),
  };

  const zoneId = typeof zoneIdRaw === "string" ? zoneIdRaw : String(zoneIdRaw ?? "");
  const senderIdValue =
    normalizeOwnerNumericId(senderId) ??
    normalizeOwnerNumericId(row.owner_id) ??
    normalizeOwnerNumericId(row.user_id);

  const msgRecord =
    row.msg != null && typeof row.msg === "object" && !Array.isArray(row.msg)
      ? (row.msg as Record<string, unknown>)
      : null;
  const rowStructuredPayload =
    row.raw_payload != null &&
    typeof row.raw_payload === "object" &&
    !Array.isArray(row.raw_payload)
      ? (row.raw_payload as Record<string, unknown>)
      : null;

  const guestSenderIdRaw = extractGuestSenderId(row, msgRecord, rowStructuredPayload);

  let textValue = coerceMessageBodyText(row, msgRecord).trim();
  const metadataMsg =
    rowStructuredPayload &&
    rowStructuredPayload.msg != null &&
    typeof rowStructuredPayload.msg === "object" &&
    !Array.isArray(rowStructuredPayload.msg)
      ? (rowStructuredPayload.msg as Record<string, unknown>)
      : null;
  const servicePaFields = extractServicePaFields(
    msgRecord ?? metadataMsg ?? rowStructuredPayload ?? row,
  );
  const topLevelSubject =
    typeof row.subject === "string" && row.subject.trim() ? row.subject.trim() : null;
  const topLevelTopic =
    typeof row.topic === "string" && row.topic.trim() ? row.topic.trim() : null;
  const topLevelSubtopic =
    typeof row.subtopic === "string" && row.subtopic.trim() ? row.subtopic.trim() : null;
  const resolvedSubject = topLevelSubject ?? servicePaFields.subject;
  const resolvedTopic = topLevelTopic ?? servicePaFields.topic;
  const resolvedSubtopic = topLevelSubtopic ?? servicePaFields.subtopic;
  if (
    textValue.length === 0 &&
    resolvedSubject &&
    typeof row.message === "string" &&
    row.message.trim() === resolvedSubject
  ) {
    textValue = servicePaFields.description?.trim() ?? "";
  }

  const images = extractMessageImages(row, msgRecord, rowStructuredPayload);
  const link = extractMessageLink([msgRecord, metadataMsg, rowStructuredPayload, row]);

  const allowSyntheticBody = type === "PERMISSION" || type === "CHAT";
  if (textValue.length === 0 && allowSyntheticBody && msgRecord && images.length === 0) {
    textValue = permissionBodyFallback(msgRecord).trim();
  }
  if (textValue.length === 0 && type === "PERMISSION") {
    textValue = permissionBodyFallback(rowStructuredPayload).trim();
  }
  if (textValue.length === 0 && type === "PERMISSION") {
    textValue = "(Permission traffic)";
  }
  if (textValue.length === 0 && type === "CHAT" && images.length === 0) {
    textValue = "(Chat)";
  }
  if (
    textValue.length === 0 &&
    (type === "PA" || type === "SERVICE") &&
    servicePaFields.description
  ) {
    textValue = servicePaFields.description.trim();
  }

  // The server now sends the sender's display name (owners.broadcast_name, else
  // first + last) at the top level. Fold it into raw_payload so the existing
  // broadcast-name resolver surfaces it without further plumbing.
  const topBroadcastName =
    typeof row.broadcast_name === "string" && row.broadcast_name.trim()
      ? row.broadcast_name.trim()
      : null;
  const baseRawPayload = msgRecord ?? rowStructuredPayload;
  const raw_payload: Record<string, unknown> | null = topBroadcastName
    ? { ...(baseRawPayload ?? {}), broadcast_name: topBroadcastName }
    : baseRawPayload;

  const accessGuestChannel = type === "CHAT" || type === "PERMISSION";
  const useGuestLogicalSender =
    senderIdValue == null && accessGuestChannel && guestSenderIdRaw != null;

  let resolvedSenderId = useGuestLogicalSender
    ? GUEST_LOGICAL_SENDER_ID
    : senderIdValue;
  // Server redacts NS_PANIC sender identity (anti-retaliation); accept null sender.
  if (resolvedSenderId == null && type === "NS_PANIC") {
    resolvedSenderId = GUEST_LOGICAL_SENDER_ID;
  }

  if (
    id == null ||
    zoneId.trim().length === 0 ||
    resolvedSenderId == null ||
    typeof createdAt !== "string" ||
    (textValue.trim().length === 0 && images.length === 0)
  ) {
    return null;
  }

  const receiver = normalizeReceiverId(row.receiver_id ?? row.receiver_owner_id);
  let category = meta.category;
  let scope = meta.scope;
  if (type === "CHAT" || type === "PERMISSION") {
    const categoryHint =
      coerceMessageCategory(row.category) ??
      (msgRecord ? coerceMessageCategory(msgRecord.category) : null) ??
      (rowStructuredPayload ? coerceMessageCategory(rowStructuredPayload.category) : null);
    if (categoryHint) category = categoryHint;
    const scopeHint =
      coerceMessageScope(row.scope) ??
      (msgRecord ? coerceMessageScope(msgRecord.scope) : null) ??
      (rowStructuredPayload ? coerceMessageScope(rowStructuredPayload.scope) : null);
    if (scopeHint) scope = scopeHint;
  }

  const contractGuestId = readAccessGuestIdContract(
    row,
    msgRecord,
    rowStructuredPayload,
    type,
  );
  const permissionVisibility = extractPermissionVisibility(
    row,
    msgRecord,
    rowStructuredPayload,
    type,
  );
  const rawReadBy = row.read_by_owner_ids;
  const read_by_owner_ids = Array.isArray(rawReadBy)
    ? rawReadBy
        .map((v) => Number(v))
        .filter((id) => Number.isFinite(id) && id > 0)
    : null;
  const is_read_by_viewer =
    typeof row.is_read_by_viewer === "boolean" ? row.is_read_by_viewer : undefined;
  const relevantZoneNetworkId =
    typeof row.relevant_zone_network_id === "string"
      ? row.relevant_zone_network_id
      : null;
  const relevantZoneName =
    typeof row.relevant_zone_name === "string" ? row.relevant_zone_name : null;
  const relevantZoneLabel =
    typeof row.relevant_zone_label === "string" ? row.relevant_zone_label : null;
  const coordinates = extractMessagePosition(row, msgRecord, rowStructuredPayload, raw_payload);

  return {
    id: String(id),
    zone_id: zoneId,
    sender_id: resolvedSenderId,
    receiver_id: receiver,
    type,
    category,
    scope,
    visibility: scope,
    message: textValue,
    created_at: createdAt,
    ...(coordinates
      ? { latitude: coordinates.latitude, longitude: coordinates.longitude }
      : {}),
    raw_payload,
    ...(useGuestLogicalSender && guestSenderIdRaw
      ? { guest_sender_id: guestSenderIdRaw }
      : {}),
    ...(contractGuestId !== undefined ? { guest_id: contractGuestId } : {}),
    ...(typeof row.guest_online === "boolean" ? { guest_online: row.guest_online } : {}),
    ...(typeof row.sender_online === "boolean" ? { sender_online: row.sender_online } : {}),
    ...(permissionVisibility !== undefined
      ? { permission_visibility: permissionVisibility }
      : {}),
    ...(Array.isArray(rawReadBy) ? { read_by_owner_ids: read_by_owner_ids ?? [] } : {}),
    ...(is_read_by_viewer !== undefined ? { is_read_by_viewer } : {}),
    ...(resolvedSubject ? { subject: resolvedSubject } : {}),
    ...(resolvedTopic ? { topic: resolvedTopic } : {}),
    ...(resolvedSubtopic ? { subtopic: resolvedSubtopic } : {}),
    ...(type === "SERVICE" && resolvedTopic
      ? {
          topic_label: formatTopicPath(resolvedTopic, resolvedSubtopic),
        }
      : {}),
    ...(relevantZoneNetworkId ? { relevant_zone_network_id: relevantZoneNetworkId } : {}),
    ...(relevantZoneName ? { relevant_zone_name: relevantZoneName } : {}),
    ...(relevantZoneLabel ? { relevant_zone_label: relevantZoneLabel } : {}),
    ...(images.length ? { images } : {}),
    ...(link ? { link } : {}),
  };
}

/** Only plain web links become buttons: never javascript: or app schemes. */
function extractMessageLink(
  sources: (Record<string, unknown> | null)[],
): { url: string; label: string } | null {
  for (const source of sources) {
    const url = typeof source?.link_url === "string" ? source.link_url.trim() : "";
    if (!/^https?:\/\/[^\s]+$/i.test(url)) continue;
    const label =
      typeof source?.link_label === "string" && source.link_label.trim()
        ? source.link_label.trim().slice(0, 40)
        : "Open link";
    return { url, label };
  }
  return null;
}

function messagesListPath(): string {
  return "/messages/";
}

export type MessageFeaturePropagationResponse = {
  id: string | null;
  type: string;
  zone_ids: string[];
  zone_id?: string | null;
  sender_id?: number | null;
  category?: string | null;
  scope?: string | null;
  text?: string | null;
  receiver_id?: number | null;
  delivered_owner_ids: number[];
  blocked_owner_ids: number[];
  created_at: string;
  skipped?: boolean;
  reason?: string | null;
  metadata?: Record<string, unknown> | null;
  webhook_sent?: number | null;
  webhook_failed?: number | null;
  webhook_targets?: number | null;
  webhook_no_urls?: boolean | null;
  webhook_skipped?: boolean | null;
  webhook_skipped_network?: boolean | null;
};

export function messageFromGeoPropagation(
  propagation: MessageFeaturePropagationResponse,
  options?: { fallbackZoneId?: string | null },
): Message | null {
  const zoneId =
    (typeof propagation.zone_id === "string" && propagation.zone_id.trim()) ||
    (propagation.zone_ids?.[0] ?? "").trim() ||
    (options?.fallbackZoneId?.trim() ?? "");
  const meta =
    propagation.metadata && typeof propagation.metadata === "object"
      ? (propagation.metadata as Record<string, unknown>)
      : null;
  const metadataMsg =
    meta && meta.msg != null && typeof meta.msg === "object" && !Array.isArray(meta.msg)
      ? (meta.msg as Record<string, unknown>)
      : null;
  const senderFromMeta = meta?.sender_id ?? meta?.senderId;
  let senderId =
    typeof propagation.sender_id === "number"
      ? propagation.sender_id
      : typeof senderFromMeta === "number"
        ? senderFromMeta
        : null;
  const scopeRaw = String(propagation.scope ?? "public").toLowerCase();
  const visibility: MessageVisibility =
    scopeRaw === "private" ? "private" : "public";
  const type = toMessageType(propagation.type) ?? "UNKNOWN";
  // Server redacts NS_PANIC sender identity; keep the realtime row.
  if ((senderId == null || !Number.isFinite(senderId)) && type === "NS_PANIC") {
    senderId = GUEST_LOGICAL_SENDER_ID;
  }
  if (senderId == null || !Number.isFinite(senderId)) {
    return null;
  }
  const bodyFromMeta = metadataMsg ?? null;
  const servicePa = extractServicePaFields(bodyFromMeta);
  const images = extractMessageImages(
    propagation as unknown as Record<string, unknown>,
    bodyFromMeta,
    meta,
  );
  const text =
    servicePa.description?.trim() ||
    (typeof propagation.text === "string" && propagation.text.trim()) ||
    (images.length ? "" : String(propagation.type ?? "ALARM"));
  const createdAt = propagation.created_at;
  const id = propagation.id;
  const receiverFromMeta = meta?.receiver_owner_id ?? meta?.receiver_id;
  const receiverId =
    typeof propagation.receiver_id === "number"
      ? propagation.receiver_id
      : typeof receiverFromMeta === "number"
        ? receiverFromMeta
        : null;
  if (id == null || !zoneId || typeof createdAt !== "string") {
    return null;
  }
  const topBroadcast =
    typeof (propagation as { broadcast_name?: unknown }).broadcast_name ===
      "string"
      ? String((propagation as { broadcast_name?: string }).broadcast_name).trim()
      : "";
  const coordinates = extractMessagePosition(
    propagation as unknown as Record<string, unknown>,
    meta,
  );
  return normalizeMessage({
    id,
    zone_id: zoneId,
    sender_id: senderId,
    receiver_id: receiverId,
    type,
    category: propagation.category ?? getMessageTypeCategory(type),
    scope: visibility,
    visibility,
    message: text,
    created_at: createdAt,
    msg: bodyFromMeta,
    ...(topBroadcast ? { broadcast_name: topBroadcast } : {}),
    ...(images.length ? { images } : {}),
    ...(servicePa.subject ? { subject: servicePa.subject } : {}),
    ...(servicePa.topic ? { topic: servicePa.topic } : {}),
    ...(servicePa.subtopic ? { subtopic: servicePa.subtopic } : {}),
    ...(coordinates
      ? { latitude: coordinates.latitude, longitude: coordinates.longitude }
      : {}),
    raw_payload: propagation.metadata ?? null,
  });
}

export function formatMessageSenderLabel(message: Message): string {
  if (message.guest_sender_id != null) {
    const rp = message.raw_payload;
    if (rp && typeof rp === "object") {
      const name =
        (typeof rp.guest_name === "string" && rp.guest_name.trim()) ||
        (typeof rp.broadcast_name === "string" && rp.broadcast_name.trim()) ||
        "";
      if (name) return name;
    }
    return "Guest";
  }
  return String(message.sender_id);
}

export async function listMessages(params: ListMessagesParams) {
  const result = await request<unknown[]>({
    method: "GET",
    url: messagesListPath(),
    params,
  });
  return {
    ...result,
    data: (result.data ?? [])
      .map(normalizeMessage)
      .filter((m): m is Message => Boolean(m)),
  };
}

export async function sendMessage(payload: SendMessagePayload) {
  const gid = payload.guest_id?.trim();
  const broadcastName = payload.broadcast_name?.trim();
  const images = Array.isArray(payload.images)
    ? payload.images.filter((url) => typeof url === "string" && url.trim()).slice(0, 5)
    : [];
  const msg: Record<string, unknown> = {
    ...(broadcastName ? { broadcast_name: broadcastName } : {}),
    ...(images.length ? { images } : {}),
  };
  const data: Record<string, unknown> = {
    message: payload.message || (images.length ? " " : payload.message),
    message_type: payload.type,
    visibility: getMessageScopeForType(payload.type),
    ...(payload.zone_id ? { zone_id: payload.zone_id } : {}),
    ...(broadcastName ? { broadcast_name: broadcastName } : {}),
    ...(Object.keys(msg).length ? { msg } : {}),
  };
  if (gid) {
    data.guest_id = gid;
  } else if (payload.receiver_id != null) {
    data.receiver_id = payload.receiver_id;
  }
  const result = await request<unknown>({
    method: "POST",
    url: "/messages",
    data,
  });
  return {
    ...result,
    data: normalizeMessage(result.data),
  };
}

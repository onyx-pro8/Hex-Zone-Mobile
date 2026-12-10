/**
 * Public guest access landing.
 *
 * Reached via QR scan: `https://<host>/access?gt=<guest-qr-token>&zid=<zone-id>`
 * (App Links / Universal Links). Custom-scheme `safezonepatrol:///access?…` still works.
 * Mirrors the web flow in `Hex-Zone-Client/src/pages/GuestAccess.tsx`:
 *   1. Form → POST /api/access/permission (anonymous)
 *   2. EXPECTED      → immediately approved (valid Event ID guest pass)
 *   3. UNEXPECTED    → poll GET /api/access/session/{guest_id} until APPROVED/REJECTED
 *   4. APPROVED + exchange_code → POST /api/access/guest-session → guest token
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { CheckCircle, Loader2, MapPin, Phone, QrCode, ShieldAlert, X } from "lucide-react-native";
import { useGuestCallOptional } from "@/context/GuestCallContext";
import { onEscalatedAccessClosed } from "@/lib/guestCall";
import { GradientBackground } from "@/components/ui/GradientBackground";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { useAuth } from "@/context/AuthContext";
import {
  exchangeGuestSession,
  pollGuestAccessSession,
  previewGuestQrToken,
  submitAnonymousGuestPermission,
} from "@/api/guestPublic";
import { getOrCreateDeviceHid, setStoredGuestSession } from "@/lib/storage";
import { readDeviceLocation } from "@/lib/expoLocation";
import { colors } from "@/theme/colors";

type Phase =
  | { id: "form" }
  | {
      id: "waiting";
      guestId: string;
      pollZoneId: string;
      serverMessage: string;
      pollMessage?: string;
      chatQueueWaiting?: boolean;
      callFullscreen?: boolean;
    }
  | {
      id: "approved";
      guestId: string;
      pollZoneId: string;
      message?: string;
      exchange_code?: string;
      exchange_expires_at?: string;
      pollMessage?: string;
    }
  | { id: "rejected"; message?: string };

const POLL_MS = 3500;

/** QR check on open: tries while the server wakes up (each try times out after 20 s). */
const PREVIEW_ATTEMPTS = 3;
const PREVIEW_RETRY_MS = 3000;

type PreviewState =
  | { id: "idle" }
  | { id: "loading" }
  /** The QR cannot be used (unknown, revoked, expired or already used). */
  | { id: "invalid"; message: string }
  /** The server could not be reached; the guest can try again or still submit. */
  | { id: "unreachable" };

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const inputStyle = {
  backgroundColor: colors.bgCard,
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: 12,
  paddingHorizontal: 12,
  paddingVertical: 10,
  color: colors.text,
  fontSize: 14,
} as const;

const labelStyle = {
  color: colors.textMuted,
  fontSize: 11,
  letterSpacing: 1.4,
  textTransform: "uppercase" as const,
  fontWeight: "700" as const,
  marginBottom: 6,
};

function accountDisplayName(user: {
  first_name?: string;
  last_name?: string;
  name?: string;
} | null | undefined): string {
  if (!user) return "";
  const fromParts = `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim();
  if (fromParts) return fromParts;
  return (user.name ?? "").trim();
}

export default function GuestAccessScreen() {
  const guestCall = useGuestCallOptional();
  const router = useRouter();
  const { token: memberToken, user } = useAuth();
  const params = useLocalSearchParams<{
    gt?: string;
    zid?: string;
    nid?: string;
    eid?: string;
    sig?: string;
  }>();

  const gt = String(params.gt ?? "").trim();
  const zid = String(params.zid ?? "").trim();
  const nid = String(params.nid ?? "").trim();
  const eidFromQuery = String(params.eid ?? "").trim();
  const sigFromQuery = String(params.sig ?? "").trim();
  const hasInvite = Boolean(gt || zid || nid);

  const [guestName, setGuestName] = useState("");
  const [eventId, setEventId] = useState(eidFromQuery);
  const [eventIdLocked, setEventIdLocked] = useState(Boolean(eidFromQuery));
  const [preview, setPreview] = useState<PreviewState>(
    gt ? { id: "loading" } : { id: "idle" },
  );
  const [previewAttempt, setPreviewAttempt] = useState(0);
  /** Shared network QR: it has no Event ID, so the guest types their own. */
  const [networkQr, setNetworkQr] = useState(Boolean(nid));
  const [position, setPosition] = useState<
    { lat: number; lng: number } | null
  >(null);
  const [locating, setLocating] = useState(false);

  const [phase, setPhase] = useState<Phase>({ id: "form" });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [exchangeBusy, setExchangeBusy] = useState(false);
  const [exchangeError, setExchangeError] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const namePrefillDoneRef = useRef(false);

  useEffect(() => {
    setEventId(eidFromQuery);
    setEventIdLocked(Boolean(eidFromQuery));
  }, [eidFromQuery]);

  /*
   * Check the scanned QR and resolve its Event ID (pass QRs omit eid from the URL).
   * A QR that cannot be used shows why straight away instead of after submit, and
   * the check is retried while the server is waking up.
   */
  useEffect(() => {
    if (!gt) {
      setNetworkQr(Boolean(nid));
      setPreview({ id: "idle" });
      return;
    }
    let cancelled = false;
    setPreview({ id: "loading" });
    void (async () => {
      for (let attempt = 1; attempt <= PREVIEW_ATTEMPTS; attempt += 1) {
        const result = await previewGuestQrToken(gt);
        if (cancelled) return;
        if (result.ok) {
          setNetworkQr(Boolean(nid) || result.data.is_network_access);
          const eid = (result.data.event_id ?? "").trim();
          if (eid && !eidFromQuery) {
            setEventId(eid);
            setEventIdLocked(true);
          }
          setPreview({ id: "idle" });
          return;
        }
        if (!result.retryable) {
          setPreview({ id: "invalid", message: result.message });
          return;
        }
        if (attempt < PREVIEW_ATTEMPTS) {
          await wait(PREVIEW_RETRY_MS);
          if (cancelled) return;
        }
      }
      setPreview({ id: "unreachable" });
    })();
    return () => {
      cancelled = true;
    };
  }, [gt, nid, eidFromQuery, previewAttempt]);

  /* Prefill guest name from the signed-in member account when present. */
  useEffect(() => {
    if (namePrefillDoneRef.current) return;
    const fromAccount = accountDisplayName(user);
    if (!fromAccount) return;
    namePrefillDoneRef.current = true;
    setGuestName((current) => (current.trim() ? current : fromAccount));
  }, [user]);

  const captureLocation = useCallback(async () => {
    setLocating(true);
    setFormError(null);
    try {
      const result = await readDeviceLocation({ timeoutMs: 10000 });
      if (!result) {
        setFormError(
          "Could not read your location. You can still continue without it.",
        );
        return;
      }
      setPosition({
        lat: result.coords.latitude,
        lng: result.coords.longitude,
      });
    } catch {
      setFormError("Could not read your location. You can still continue.");
    } finally {
      setLocating(false);
    }
  }, []);

  const runExchange = useCallback(
    async (
      guestId: string,
      pollZoneId: string,
      exchangeCode: string,
    ): Promise<boolean> => {
      const gid = guestId.trim();
      const zone = pollZoneId.trim();
      const code = exchangeCode.trim();
      if (!gid || !zone || !code) return false;
      setExchangeBusy(true);
      setExchangeError(null);
      try {
        const hid = await getOrCreateDeviceHid();
        const ex = await exchangeGuestSession({
          guest_id: gid,
          zone_id: zone,
          exchange_code: code,
          device_id: hid,
        });
        if (ex.error || !ex.data) {
          setExchangeError(ex.error ?? "Could not start guest session.");
          return false;
        }
        // Prefer the zone used at check-in when it appears in the guest's
        // zone list (matches web persistGuestSessionAfterExchange).
        const zoneIds = ex.data.guest.zone_ids?.length
          ? ex.data.guest.zone_ids
          : [];
        const pollZone = zone.trim();
        const primaryZone =
          zoneIds.find((z) => z === pollZone) ?? (pollZone || zoneIds[0] || "");
        const resolvedZoneIds = zoneIds.length
          ? zoneIds
          : primaryZone
            ? [primaryZone]
            : [];
        const allowed = ex.data.guest.allowed_message_types?.length
          ? ex.data.guest.allowed_message_types
          : ["CHAT"];
        const network_geo_messaging = allowed.some((t) =>
          ["PANIC", "NS_PANIC", "NS-PANIC", "PA", "SERVICE", "UNKNOWN", "PRIVATE"].includes(
            String(t).trim().toUpperCase(),
          ),
        );
        await setStoredGuestSession({
          access_token: ex.data.access_token,
          guest_id: ex.data.guest.guest_id,
          display_name: ex.data.guest.display_name,
          zone_id: primaryZone,
          zone_ids: resolvedZoneIds,
          allowed_message_types: allowed,
          ...(network_geo_messaging ? { network_geo_messaging: true } : {}),
          saved_at: Date.now(),
        });
        return true;
      } finally {
        setExchangeBusy(false);
      }
    },
    [],
  );

  const openedPendingChat = useRef(false);
  const escalationCallStarted = useRef(false);

  useEffect(() => {
    return onEscalatedAccessClosed(() => {
      setPhase({
        id: "rejected",
        message: "The call was cancelled and this request was closed.",
      });
    });
  }, []);
  const guestNameRef = useRef(guestName);
  guestNameRef.current = guestName;

  /** Persist guest JWT for call/chat sockets. Chat board only opens when not queue-blocked. */
  const attachPendingGuestSession = useCallback(
    async (
      token: string,
      guestId: string,
      zoneId: string,
      opts?: { openChat?: boolean; callFullscreen?: boolean; adminAvatarUrl?: string | null },
    ) => {
      const accessToken = token.trim();
      const gid = guestId.trim();
      const zone = zoneId.trim();
      if (!gid || !zone) return;
      // The card opens from the server invite, which carries the avatars.
      // A local pending card had no photo and could not be cancelled.
      if (accessToken) {
        await setStoredGuestSession({
          access_token: accessToken,
          guest_id: gid,
          display_name: guestNameRef.current.trim() || "Guest",
          zone_id: zone,
          zone_ids: [zone],
          allowed_message_types: ["CHAT"],
          pending_approval: true,
          saved_at: Date.now(),
        });
      }
      if (opts?.callFullscreen && !escalationCallStarted.current) {
        escalationCallStarted.current = true;
        guestCall?.startGuestCall({
          fullscreen: true,
          guestId: gid,
          zoneId: zone,
          adminAvatarUrl: opts.adminAvatarUrl,
        });
      }
      if (opts?.openChat && accessToken) {
        if (openedPendingChat.current) return;
        openedPendingChat.current = true;
        router.replace(`/guest/messages?zone=${encodeURIComponent(zone)}`);
      }
    },
    [guestCall, router],
  );

  /* Poll session while waiting for approval (and while awaiting exchange_code). */
  useEffect(() => {
    const stopPolling = () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const shouldPoll =
      phase.id === "waiting" ||
      (phase.id === "approved" && !phase.exchange_code?.trim());
    if (!shouldPoll) {
      stopPolling();
      return;
    }

    const guestId =
      phase.id === "waiting" || phase.id === "approved"
        ? phase.guestId.trim()
        : "";
    const pollZoneId =
      phase.id === "waiting" || phase.id === "approved"
        ? phase.pollZoneId.trim()
        : "";
    if (!guestId) return;

    let cancelled = false;
    const tick = async () => {
      const res = await pollGuestAccessSession(guestId, pollZoneId);
      if (cancelled) return;
      if (res.error) {
        setPhase((current) => {
          if (current.id === "waiting") {
            return { ...current, pollMessage: res.error ?? undefined };
          }
          if (current.id === "approved" && !current.exchange_code) {
            return { ...current, pollMessage: res.error ?? undefined };
          }
          return current;
        });
        return;
      }
      if (res.status === "APPROVED") {
        setPhase((current) => {
          if (current.id === "waiting") {
            return {
              id: "approved",
              guestId: current.guestId,
              pollZoneId: current.pollZoneId,
              ...(res.message ? { message: res.message } : {}),
              ...(res.exchange_code
                ? { exchange_code: res.exchange_code }
                : {}),
              ...(res.exchange_expires_at
                ? { exchange_expires_at: res.exchange_expires_at }
                : {}),
            };
          }
          if (
            current.id === "approved" &&
            !current.exchange_code &&
            res.exchange_code
          ) {
            return {
              ...current,
              exchange_code: res.exchange_code,
              ...(res.exchange_expires_at
                ? { exchange_expires_at: res.exchange_expires_at }
                : {}),
            };
          }
          return current;
        });
        return;
      }
      if (res.status === "REJECTED") {
        setPhase({
          id: "rejected",
          ...(res.message ? { message: res.message } : {}),
        });
        return;
      }
      if (res.status === "PENDING") {
        const chatReady = Boolean(res.chat_access_token) && !res.chat_queue_waiting;
        if (res.chat_access_token || res.call_fullscreen) {
          void attachPendingGuestSession(res.chat_access_token || "", guestId, pollZoneId, {
            openChat: chatReady,
            callFullscreen: Boolean(res.call_fullscreen),
          });
        }
        setPhase((current) => {
          if (current.id !== "waiting") return current;
          return {
            ...current,
            chatQueueWaiting: Boolean(res.chat_queue_waiting),
            callFullscreen: Boolean(res.call_fullscreen) || current.callFullscreen,
            ...(res.message ? { pollMessage: res.message } : {}),
          };
        });
        return;
      }
      if (res.message) {
        setPhase((current) => {
          if (current.id === "approved" && !current.exchange_code) {
            return { ...current, pollMessage: res.message };
          }
          return current;
        });
      }
    };

    void tick();
    pollTimerRef.current = setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [phase, attachPendingGuestSession]);

  /* Once we have an exchange_code, auto-run the exchange and route to home. */
  useEffect(() => {
    if (phase.id !== "approved") return;
    const code = phase.exchange_code?.trim();
    if (!code) return;
    const gid = phase.guestId.trim();
    const zone = phase.pollZoneId.trim();
    if (!gid || !zone) return;
    let cancelled = false;
    void (async () => {
      const ok = await runExchange(gid, zone, code);
      if (cancelled) return;
      if (ok) {
        // Approved guests land on the guest dashboard (map + chat).
        router.replace("/guest/dashboard");
      } else {
        // Exchange failed — fall back to welcome / tabs.
        router.replace(memberToken ? "/(tabs)" : "/(auth)/welcome");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, runExchange, router, memberToken]);

  const reset = () => {
    setPhase({ id: "form" });
    setFormError(null);
    setExchangeError(null);
  };

  const submit = async () => {
    if (!gt && !zid && !nid) {
      setFormError("This link is missing a guest token or network id.");
      return;
    }
    const name = guestName.trim();
    if (!name) {
      setFormError("Please enter your name.");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const hid = await getOrCreateDeviceHid();
      // Pass-bound QRs omit eid in the URL; Event ID may be shown locked from preview.
      // Server still trusts the opaque gt when both are present.
      const body: Parameters<typeof submitAnonymousGuestPermission>[0] = {
        guest_name: name,
        device_id: hid,
        ...(gt ? { guest_qr_token: gt } : {}),
        ...(zid ? { zone_id: zid } : {}),
        ...(nid ? { network_id: nid } : {}),
        ...(eventId.trim() ? { event_id: eventId.trim() } : {}),
        ...(position
          ? { location: { lat: position.lat, lng: position.lng } }
          : {}),
        ...(sigFromQuery ? { sig: sigFromQuery } : {}),
      };
      const result = await submitAnonymousGuestPermission(body);
      if (!result.ok) {
        setFormError(result.message);
        return;
      }
      const pollZoneId = (result.zoneId ?? zid ?? nid).trim();
      const guestId = (result.guestId ?? "").trim();

      if (result.status === "EXPECTED") {
        if (guestId && pollZoneId) {
          setPhase({
            id: "approved",
            guestId,
            pollZoneId,
            message: result.message || "You are expected — access granted.",
            ...(result.exchange_code?.trim()
              ? { exchange_code: result.exchange_code.trim() }
              : {}),
            ...(result.exchange_expires_at?.trim()
              ? { exchange_expires_at: result.exchange_expires_at.trim() }
              : {}),
          });
        } else {
          // Server confirms expected but didn't return a guest session id.
          setPhase({
            id: "approved",
            guestId: "",
            pollZoneId: pollZoneId || zid,
            message:
              result.message ||
              "You are expected. Please wait for the host to greet you.",
          });
        }
        return;
      }

      if (!guestId) {
        setFormError(
          "Your request was received but the server did not return a session id. Please contact your host.",
        );
        return;
      }
      setPhase({
        id: "waiting",
        guestId,
        pollZoneId,
        serverMessage: result.message || "Waiting for approval…",
        chatQueueWaiting: Boolean(result.chat_queue_waiting),
        callFullscreen: Boolean(result.call_fullscreen),
      });
      if (result.chat_access_token || result.call_fullscreen) {
        void attachPendingGuestSession(result.chat_access_token || "", guestId, pollZoneId, {
          openChat: Boolean(result.chat_access_token) && !result.chat_queue_waiting,
          callFullscreen: Boolean(result.call_fullscreen),
          adminAvatarUrl: result.admin_avatar_url,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!hasInvite) {
    return (
      <GradientBackground>
        <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
          <ScreenHeader title="Guest access" subtitle="Scanned from QR" />
          <View style={{ paddingHorizontal: 20 }}>
            <Card glow style={{ gap: 10 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <QrCode size={20} color={colors.accent} />
                <Text
                  style={{
                    color: colors.text,
                    fontWeight: "700",
                    fontSize: 16,
                  }}
                >
                  Invalid link
                </Text>
              </View>
              <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                Ask your host for a guest link that includes an invitation
                token or a network id.
              </Text>
              <Button
                label={memberToken ? "Back to dashboard" : "Back to welcome"}
                variant="outline"
                onPress={() =>
                  router.replace(memberToken ? "/(tabs)" : "/(auth)/welcome")
                }
                fullWidth
              />
            </Card>
          </View>
        </SafeAreaView>
      </GradientBackground>
    );
  }

  return (
    <GradientBackground>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            keyboardShouldPersistTaps="handled"
          >
            <ScreenHeader
              title="Guest access"
              subtitle={
                gt && zid
                  ? "Invitation link"
                  : gt
                    ? "Invitation link"
                    : "Zone check-in"
              }
            />

            <View style={{ paddingHorizontal: 20, gap: 14 }}>
              {zid ? (
                <Card style={{ flexDirection: "row", gap: 10 }}>
                  <QrCode size={16} color={colors.accent} />
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 12,
                      flex: 1,
                    }}
                    numberOfLines={2}
                  >
                    Zone{"  "}
                    <Text
                      style={{
                        color: colors.accent,
                        fontFamily:
                          Platform.OS === "ios" ? "Menlo" : "monospace",
                      }}
                    >
                      {zid}
                    </Text>
                  </Text>
                </Card>
              ) : null}

              {phase.id === "form" && preview.id === "invalid" ? (
                <Card glow style={{ gap: 10 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <ShieldAlert size={20} color={colors.warning} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "700",
                        fontSize: 16,
                      }}
                    >
                      This QR code can't be used
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 13,
                      lineHeight: 19,
                    }}
                  >
                    {preview.message}
                  </Text>
                  <Button
                    label={memberToken ? "Back to dashboard" : "Back to welcome"}
                    variant="outline"
                    onPress={() =>
                      router.replace(memberToken ? "/(tabs)" : "/(auth)/welcome")
                    }
                    fullWidth
                  />
                </Card>
              ) : null}

              {phase.id === "form" && preview.id !== "invalid" ? (
                <Card style={{ gap: 12 }}>
                  <View>
                    <Text style={labelStyle}>Your name (required)</Text>
                    <TextInput
                      value={guestName}
                      onChangeText={setGuestName}
                      placeholder="Your full name"
                      placeholderTextColor={colors.textDim}
                      autoComplete="name"
                      style={inputStyle}
                    />
                  </View>

                  <View>
                    <Text style={labelStyle}>
                      {eventIdLocked || preview.id === "loading"
                        ? "Event id"
                        : "Event id (optional)"}
                    </Text>
                    <TextInput
                      value={eventId}
                      onChangeText={setEventId}
                      editable={!eventIdLocked && preview.id !== "loading"}
                      placeholder={
                        preview.id === "loading"
                          ? "Loading from invitation…"
                          : eventIdLocked
                            ? "From invitation"
                            : "e.g. EVT-2026-GALA"
                      }
                      placeholderTextColor={colors.textDim}
                      style={{
                        ...inputStyle,
                        opacity: eventIdLocked || preview.id === "loading" ? 0.7 : 1,
                      }}
                    />
                    {networkQr && !eventIdLocked && preview.id === "idle" ? (
                      <Text
                        style={{ color: colors.textDim, fontSize: 12, marginTop: 6 }}
                      >
                        Type the Event ID from your invitation, if you have one.
                      </Text>
                    ) : null}
                    {preview.id === "unreachable" ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 10,
                          marginTop: 8,
                        }}
                      >
                        <Text
                          style={{ color: colors.warning, fontSize: 12, flex: 1 }}
                        >
                          Couldn't load the Event ID from this invitation. Check
                          your connection and try again.
                        </Text>
                        <Button
                          label="Try again"
                          size="sm"
                          variant="outline"
                          onPress={() => setPreviewAttempt((n) => n + 1)}
                        />
                      </View>
                    ) : null}
                  </View>

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={labelStyle}>Location (optional)</Text>
                      <Text
                        style={{
                          color: colors.textDim,
                          fontFamily:
                            Platform.OS === "ios" ? "Menlo" : "monospace",
                          fontSize: 12,
                        }}
                      >
                        {position
                          ? `${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}`
                          : "No location sent"}
                      </Text>
                    </View>
                    <Button
                      label={locating ? "Reading…" : "Use location"}
                      size="sm"
                      variant="outline"
                      onPress={() => void captureLocation()}
                      disabled={locating}
                      leftIcon={
                        locating ? (
                          <Loader2 size={14} color={colors.accent} />
                        ) : (
                          <MapPin size={14} color={colors.accent} />
                        )
                      }
                    />
                  </View>

                  {formError ? (
                    <Text style={{ color: colors.danger, fontSize: 12 }}>
                      {formError}
                    </Text>
                  ) : null}

                  <Button
                    label={submitting ? "Submitting…" : "Request access"}
                    onPress={() => void submit()}
                    loading={submitting}
                    fullWidth
                  />
                </Card>
              ) : null}

              {phase.id === "waiting" ? (
                <Card glow style={{ gap: 10 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <ShieldAlert size={20} color={colors.warning} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "700",
                        fontSize: 16,
                      }}
                    >
                      Waiting for approval
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 13,
                      lineHeight: 19,
                    }}
                  >
                    {phase.chatQueueWaiting
                      ? "Please wait — you can chat after the administrator messages you, or after earlier guests are approved or rejected."
                      : phase.serverMessage}
                  </Text>
                  {phase.pollMessage &&
                  phase.pollMessage !== phase.serverMessage &&
                  !phase.chatQueueWaiting ? (
                    <Text style={{ color: colors.textDim, fontSize: 12 }}>
                      {phase.pollMessage}
                    </Text>
                  ) : null}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <ActivityIndicator color={colors.accent} size="small" />
                    <Text
                      style={{ color: colors.textDim, fontSize: 12 }}
                    >
                      {phase.chatQueueWaiting
                        ? "Waiting for chat…"
                        : "Checking status…"}
                    </Text>
                  </View>
                  <Text
                    selectable
                    style={{
                      color: colors.textDim,
                      fontSize: 10,
                      fontFamily:
                        Platform.OS === "ios" ? "Menlo" : "monospace",
                    }}
                  >
                    Ref: {phase.guestId}
                  </Text>
                  <Button
                    label={guestCall?.callRequesting ? "Calling…" : "Call"}
                    size="sm"
                    variant="outline"
                    loading={Boolean(guestCall?.callRequesting)}
                    disabled={Boolean(guestCall?.session) || Boolean(guestCall?.callRequesting)}
                    onPress={() => {
                      guestCall?.startGuestCall({
                        fullscreen: Boolean(phase.callFullscreen),
                        guestId: phase.guestId,
                        zoneId: phase.pollZoneId,
                      });
                    }}
                    leftIcon={<Phone size={14} color={colors.accent} />}
                  />
                  <Pressable onPress={reset}>
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontSize: 12,
                        textDecorationLine: "underline",
                      }}
                    >
                      Cancel and start over
                    </Text>
                  </Pressable>
                </Card>
              ) : null}

              {phase.id === "approved" ? (
                <Card glow style={{ gap: 10 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <CheckCircle size={20} color={colors.success} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "700",
                        fontSize: 16,
                      }}
                    >
                      Approved
                    </Text>
                  </View>
                  {phase.message ? (
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontSize: 13,
                        lineHeight: 19,
                      }}
                    >
                      {phase.message}
                    </Text>
                  ) : null}
                  {!phase.exchange_code ? (
                    <Text style={{ color: colors.textDim, fontSize: 12 }}>
                      Finishing sign-in…
                    </Text>
                  ) : exchangeBusy ? (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <ActivityIndicator color={colors.accent} size="small" />
                      <Text
                        style={{ color: colors.textDim, fontSize: 12 }}
                      >
                        Opening guest session…
                      </Text>
                    </View>
                  ) : null}
                  {exchangeError ? (
                    <Text style={{ color: colors.danger, fontSize: 12 }}>
                      {exchangeError}
                    </Text>
                  ) : null}
                </Card>
              ) : null}

              {phase.id === "rejected" ? (
                <Card glow style={{ gap: 10 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <X size={20} color={colors.danger} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "700",
                        fontSize: 16,
                      }}
                    >
                      Not approved
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 13,
                      lineHeight: 19,
                    }}
                  >
                    {phase.message ?? "Your request was declined."}
                  </Text>
                  <Button
                    label="Try again"
                    variant="outline"
                    onPress={reset}
                    fullWidth
                  />
                </Card>
              ) : null}
            </View>
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </GradientBackground>
  );
}

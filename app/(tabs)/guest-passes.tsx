import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import QRCode from "react-native-qrcode-svg";
import { QrCode, RefreshCw, Ticket, X } from "lucide-react-native";
import { GradientBackground } from "@/components/ui/GradientBackground";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { Button } from "@/components/ui/Button";
import { useEffectiveZoneId } from "@/hooks/useEffectiveZoneId";
import { useGuestManagementBack } from "@/hooks/useGuestManagementBack";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import {
  clearExpiredGuestPasses,
  createGuestPass,
  deleteGuestPass,
  getGuestPassQrLink,
  listGuestPasses,
  revokeGuestPass,
  toAccessDeepLink,
  type GuestPass,
} from "@/api/guest";
import { alertCopyResult, copyToClipboard } from "@/lib/copyToClipboard";
import { formatServerDateTime, parseServerDate } from "@/lib/serverDate";
import { toast } from "@/lib/toast";
import { colors } from "@/theme/colors";

const QUICK_EXPIRY: { label: string; hours: number }[] = [
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 24 * 7 },
  { label: "30 days", hours: 24 * 30 },
];

function isoFromNow(offsetHours: number): string {
  const d = new Date();
  d.setHours(d.getHours() + offsetHours);
  return d.toISOString();
}

function inputStyle() {
  return {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
  } as const;
}

function isPassExpired(pass: GuestPass): boolean {
  if (pass.is_expired) return true;
  const t = parseServerDate(pass.expires_at)?.getTime();
  return t != null && Number.isFinite(t) && t < Date.now();
}

function SheetPill({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        backgroundColor: active ? colors.accent : "transparent",
        paddingHorizontal: 12,
        paddingVertical: 6,
      }}
    >
      <Text
        style={{
          color: active ? "#fff" : colors.textMuted,
          fontSize: 12,
          fontWeight: "700",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function FieldLabel({ children }: { children: string }) {
  return (
    <Text
      style={{
        color: colors.textMuted,
        fontSize: 11,
        fontWeight: "700",
        letterSpacing: 0.6,
        textTransform: "uppercase",
        marginBottom: 6,
      }}
    >
      {children}
    </Text>
  );
}

const sheetInput = {
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: 12,
  backgroundColor: "#fff",
  paddingHorizontal: 12,
  minHeight: 44,
  color: colors.text,
  fontSize: 14,
} as const;

function PassRow({
  pass,
  zoneId,
  isAdmin,
  onChanged,
  onShowQr,
  plain = false,
}: {
  pass: GuestPass;
  zoneId: string;
  isAdmin: boolean;
  onChanged: () => void;
  onShowQr?: (pass: GuestPass) => void;
  plain?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const expired = isPassExpired(pass);
  const used = Boolean(pass.used_by_guest_id);
  // A pass admits one guest, so a used, revoked or rejected pass has no QR to share.
  const canShowQr =
    isAdmin &&
    !expired &&
    !used &&
    pass.status !== "REVOKED" &&
    pass.status !== "REJECTED";
  const canRevoke = isAdmin && pass.status === "ACCEPTED" && !expired;
  const canDelete = expired;
  const tone = expired
    ? "danger"
    : pass.status === "ACCEPTED"
      ? "success"
      : pass.status === "PENDING"
        ? "warning"
        : "danger";

  const onRevoke = async () => {
    setBusy(true);
    try {
      const result = await revokeGuestPass(pass.id, zoneId);
      if (result.error) {
        toast.error(result.error, { title: "Action failed" });
        return;
      }
      toast.success("Guest pass revoked.");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const onDelete = () => {
    const label = pass.guest_name?.trim() || pass.event_id;
    Alert.alert(
      "Delete expired pass",
      `Remove “${label}” from issued passes? This frees the Event ID for reuse.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                const result = await deleteGuestPass(pass.id);
                if (result.error) {
                  toast.error(result.error, { title: "Could not delete pass" });
                  return;
                }
                toast.success("Expired guest pass deleted.");
                onChanged();
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ],
    );
  };

  const actions =
    canShowQr || canRevoke || canDelete ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: plain ? 4 : 12 }}>
        {canShowQr ? (
          <Button
            label="Show QR"
            size="sm"
            variant={plain ? "primary" : "outline"}
            disabled={busy}
            onPress={() => onShowQr?.(pass)}
          />
        ) : null}
        {canRevoke ? (
          <Button
            label="Revoke"
            size="sm"
            tone="red"
            variant={plain ? "primary" : "outline"}
            disabled={busy}
            loading={busy}
            onPress={() => void onRevoke()}
          />
        ) : null}
        {canDelete ? (
          <Button
            label="Delete"
            size="sm"
            tone="red"
            disabled={busy}
            loading={busy}
            onPress={onDelete}
          />
        ) : null}
      </View>
    ) : null;

  const details = (
    <>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
        <Ticket size={22} color={colors.accent} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15 }}>
            {pass.guest_name ?? pass.event_id}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>
            Event {pass.event_id}
          </Text>
          <Text style={{ color: colors.textDim, fontSize: 11, marginTop: 4 }}>
            Expires {formatServerDateTime(pass.expires_at)}
          </Text>
          {used ? (
            <Text style={{ color: colors.warning, fontSize: 11, marginTop: 4 }}>
              Already used
            </Text>
          ) : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <Chip label={expired ? "EXPIRED" : pass.status} tone={tone} />
        </View>
      </View>
      {actions}
    </>
  );

  if (plain) {
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ color: colors.text, fontWeight: "800" }}>
          {pass.guest_name?.trim() || pass.event_id}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12 }}>
          Event {pass.event_id}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12 }}>
          Expires {formatServerDateTime(pass.expires_at)}
          {used ? " · Already used" : ""}
        </Text>
        <Text
          style={{
            color: colors.text,
            fontSize: 12,
            fontWeight: "700",
            textTransform: "capitalize",
          }}
        >
          {expired ? "expired" : pass.status.toLowerCase()}
        </Text>
        {actions}
      </View>
    );
  }

  return <Card style={{ marginBottom: 10 }}>{details}</Card>;
}

export default function GuestPassesScreen({
  embedded = false,
}: {
  embedded?: boolean;
} = {}) {
  const isAdmin = useIsAdmin();
  const onBack = useGuestManagementBack("passes");
  const {
    effectiveZoneId,
    candidateZoneIds,
    zonesLoading,
    setPickedZoneId,
    refresh: refreshZones,
  } = useEffectiveZoneId();
  const [passes, setPasses] = useState<GuestPass[]>([]);
  const [loading, setLoading] = useState(false);
  const [clearingExpired, setClearingExpired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [eventId, setEventId] = useState("");
  const [guestName, setGuestName] = useState("");
  const [notes, setNotes] = useState("");
  const [expiresAt, setExpiresAt] = useState(() => isoFromNow(24));
  const [expiryHours, setExpiryHours] = useState(24);

  const expiredCount = useMemo(
    () => passes.filter((pass) => isPassExpired(pass)).length,
    [passes],
  );

  const load = useCallback(async () => {
    if (!effectiveZoneId) return;
    setLoading(true);
    try {
      const result = await listGuestPasses(effectiveZoneId);
      if (result.error) {
        toast.error(result.error, { title: "Could not load guest passes" });
        setPasses([]);
        return;
      }
      setPasses(result.data ?? []);
    } finally {
      setLoading(false);
    }
  }, [effectiveZoneId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onClearExpired = useCallback(() => {
    if (!effectiveZoneId || expiredCount === 0) return;
    Alert.alert(
      "Clear expired passes",
      `Delete ${expiredCount} expired guest pass${expiredCount === 1 ? "" : "es"}? Event IDs will be freed for reuse.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear expired",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setClearingExpired(true);
              try {
                const result = await clearExpiredGuestPasses(effectiveZoneId);
                if (result.error) {
                  toast.error(result.error, { title: "Could not clear expired" });
                  return;
                }
                const count = result.data?.deleted_count ?? 0;
                toast.success(
                  count === 0
                    ? "No expired passes to clear."
                    : `Deleted ${count} expired guest pass${count === 1 ? "" : "es"}.`,
                );
                void load();
              } finally {
                setClearingExpired(false);
              }
            })();
          },
        },
      ],
    );
  }, [effectiveZoneId, expiredCount, load]);

  const onCreate = useCallback(async () => {
    if (!effectiveZoneId) {
      toast.error("Set up a primary zone before creating a guest pass.");
      return;
    }
    const eid = eventId.trim();
    if (!eid) {
      toast.error("Event ID is required.");
      return;
    }
    const exp = new Date(expiresAt);
    if (Number.isNaN(exp.getTime()) || exp <= new Date()) {
      toast.error("Expiry must be a future date (ISO).");
      return;
    }
    setSubmitting(true);
    try {
      const result = await createGuestPass({
        zone_id: effectiveZoneId,
        event_id: eid,
        expires_at: exp.toISOString(),
        ...(guestName.trim() ? { guest_name: guestName.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      if (result.error || !result.data) {
        throw new Error(result.error ?? "Could not create guest pass.");
      }
      toast.success(
        isAdmin
          ? `Guest pass ${result.data.event_id} is active. Open Show QR to share the unique check-in link.`
          : `Guest pass ${result.data.event_id} is active. Your network admin can share the QR code.`,
      );
      setEventId("");
      setGuestName("");
      setNotes("");
      setExpiresAt(isoFromNow(24));
      void load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not create guest pass.",
      );
    } finally {
      setSubmitting(false);
    }
  }, [effectiveZoneId, eventId, expiresAt, guestName, notes, load, isAdmin]);

  const [qrPass, setQrPass] = useState<GuestPass | null>(null);
  const [qrUrl, setQrUrl] = useState("");
  const [qrLoading, setQrLoading] = useState(false);

  const onShowQr = useCallback(async (pass: GuestPass) => {
    if (!isAdmin) return;
    setQrPass(pass);
    setQrUrl("");
    setQrLoading(true);
    try {
      const res = await getGuestPassQrLink(pass.id);
      if (res.error || !res.data) {
        throw new Error(res.error ?? "Could not load pass QR.");
      }
      const next =
        toAccessDeepLink(res.data.path_with_query) ||
        String(res.data.url ?? "").trim();
      if (!next) {
        throw new Error("Could not build the guest pass QR link.");
      }
      setQrUrl(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load pass QR.");
      setQrPass(null);
    } finally {
      setQrLoading(false);
    }
  }, [isAdmin]);

  const qrModal = (
    <Modal
      visible={Boolean(qrPass)}
      transparent
      animationType="fade"
      onRequestClose={() => setQrPass(null)}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.55)",
          justifyContent: "center",
          padding: 24,
        }}
      >
        <View
          style={{
            backgroundColor: colors.bgCard,
            borderRadius: 16,
            padding: 16,
            gap: 12,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <QrCode size={18} color={colors.accent} />
              <Text style={{ color: colors.text, fontWeight: "700", flex: 1 }}>
                {qrPass?.event_id ?? "Guest pass QR"}
              </Text>
            </View>
            <Pressable onPress={() => setQrPass(null)} hitSlop={8}>
              <X size={18} color={colors.textMuted} />
            </Pressable>
          </View>
          <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
            Unique check-in QR for this Event ID. The Event ID is not printed in the
            link — the server resolves it from the opaque token.
          </Text>
          {qrLoading ? (
            <ActivityIndicator color={colors.accent} />
          ) : qrUrl ? (
            <View style={{ alignItems: "center", gap: 10 }}>
              <View style={{ padding: 12, borderRadius: 16, backgroundColor: "#fff" }}>
                <QRCode value={qrUrl} size={180} />
              </View>
              <Text
                style={{ color: colors.textDim, fontSize: 11 }}
                numberOfLines={3}
                selectable
              >
                {qrUrl}
              </Text>
              <Button
                label="Copy link"
                size="sm"
                fullWidth
                onPress={() => {
                  void copyToClipboard(qrUrl).then((result) =>
                    alertCopyResult(result, qrUrl),
                  );
                }}
              />
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );

  const showZonePicker = isAdmin && candidateZoneIds.length > 1;
  const headerSubtitle = effectiveZoneId
    ? isAdmin
      ? `All network Event IDs · Show QR to share · ${effectiveZoneId}`
      : `Your Event IDs · Admin shares the QR · ${effectiveZoneId}`
    : isAdmin
      ? "All network Event IDs · Show QR to share"
      : "Your Event IDs · Admin shares the QR";

  if (embedded) {
    return (
      <View style={{ gap: 12 }}>
        {qrModal}
        <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 18 }}>
          {isAdmin
            ? "Each new Event ID mints a unique guest QR (no Event ID in the link). Only you can open Show QR."
            : "Create Event IDs you need. You can see your list here; only the network admin can view QR codes."}
        </Text>
        {showZonePicker ? (
          <View style={{ gap: 6 }}>
            <FieldLabel>Network</FieldLabel>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {candidateZoneIds.map((zid) => (
                <SheetPill
                  key={zid}
                  label={zid}
                  active={zid === effectiveZoneId}
                  onPress={() => setPickedZoneId(zid)}
                />
              ))}
            </View>
          </View>
        ) : null}
        {!effectiveZoneId ? (
          zonesLoading ? (
            <ActivityIndicator color={colors.accent} />
          ) : (
            <Text style={{ color: colors.textMuted }}>
              No zones are linked to this account yet.
            </Text>
          )
        ) : (
          <>
            <View>
              <FieldLabel>Event ID</FieldLabel>
              <TextInput
                placeholder="EVT-2026-GALA"
                placeholderTextColor={colors.textMuted}
                value={eventId}
                onChangeText={setEventId}
                autoCapitalize="none"
                style={sheetInput}
              />
            </View>
            <View>
              <FieldLabel>Guest name</FieldLabel>
              <TextInput
                placeholder="Optional"
                placeholderTextColor={colors.textMuted}
                value={guestName}
                onChangeText={setGuestName}
                style={sheetInput}
              />
            </View>
            <View>
              <FieldLabel>Notes</FieldLabel>
              <TextInput
                placeholder="Optional"
                placeholderTextColor={colors.textMuted}
                value={notes}
                onChangeText={setNotes}
                style={sheetInput}
              />
            </View>
            <View style={{ gap: 6 }}>
              <FieldLabel>Expires</FieldLabel>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {QUICK_EXPIRY.map((option) => (
                  <SheetPill
                    key={option.hours}
                    label={option.label}
                    active={expiryHours === option.hours}
                    onPress={() => {
                      setExpiryHours(option.hours);
                      setExpiresAt(isoFromNow(option.hours));
                    }}
                  />
                ))}
              </View>
              <TextInput
                placeholder="Expires at (ISO)"
                placeholderTextColor={colors.textMuted}
                value={expiresAt}
                onChangeText={(value) => {
                  setExpiryHours(0);
                  setExpiresAt(value);
                }}
                autoCapitalize="none"
                style={sheetInput}
              />
            </View>
            <Button
              label={submitting ? "Creating…" : "Create guest pass"}
              size="sm"
              fullWidth
              loading={submitting}
              disabled={submitting}
              onPress={() => void onCreate()}
            />
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                Issued passes
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                {expiredCount > 0 ? (
                  <Pressable
                    onPress={onClearExpired}
                    disabled={clearingExpired || loading}
                    hitSlop={8}
                    style={{ opacity: clearingExpired || loading ? 0.6 : 1 }}
                  >
                    <Text style={{ color: colors.danger, fontSize: 12, fontWeight: "700" }}>
                      {clearingExpired ? "Clearing…" : "Clear expired"}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => void load()}
                  disabled={loading}
                  hitSlop={8}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    opacity: loading ? 0.6 : 1,
                  }}
                >
                  <RefreshCw size={14} color={colors.accent} />
                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "700" }}>
                    {loading ? "Refreshing…" : "Refresh"}
                  </Text>
                </Pressable>
              </View>
            </View>
            {loading && passes.length === 0 ? (
              <ActivityIndicator color={colors.accent} />
            ) : passes.length === 0 ? (
              <Text style={{ color: colors.textMuted }}>Nothing here yet.</Text>
            ) : (
              passes.map((item, index) => {
                const isLast = index === passes.length - 1;
                return (
                  <View
                    key={item.id}
                    style={{
                      paddingBottom: isLast ? 0 : 10,
                      borderBottomWidth: isLast ? 0 : 1,
                      borderBottomColor: colors.border,
                    }}
                  >
                    <PassRow
                      pass={item}
                      zoneId={effectiveZoneId}
                      isAdmin={isAdmin}
                      plain
                      onChanged={() => void load()}
                      onShowQr={(p) => void onShowQr(p)}
                    />
                  </View>
                );
              })
            )}
          </>
        )}
      </View>
    );
  }

  const body = (
    <>
        {!effectiveZoneId ? (
          <View style={{ paddingHorizontal: 20 }}>
            <Card>
              {zonesLoading ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <ActivityIndicator color={colors.accent} />
                  <Text style={{ color: colors.textMuted }}>
                    Looking up your zones…
                  </Text>
                </View>
              ) : (
                <Text style={{ color: colors.textMuted }}>
                  {isAdmin
                    ? "No zones are linked to this account yet. Create a zone from the Dashboard, then come back here."
                    : "Your account is not linked to a zone yet. Ask your administrator to invite you to a zone."}
                </Text>
              )}
            </Card>
          </View>
        ) : (
          <FlatList
            style={{ flex: 1 }}
            data={passes}
            keyExtractor={(item) => item.id}
            ListHeaderComponent={
              <View style={{ gap: 12, marginBottom: 8 }}>
                {showZonePicker ? (
                  <Card style={{ gap: 8 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <Text
                        style={{
                          color: colors.textMuted,
                          fontSize: 11,
                          letterSpacing: 1,
                          textTransform: "uppercase",
                          fontWeight: "700",
                        }}
                      >
                        Network
                      </Text>
                      <Pressable
                        onPress={() => void refreshZones()}
                        hitSlop={8}
                      >
                        <RefreshCw size={14} color={colors.accent} />
                      </Pressable>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      {candidateZoneIds.map((zid) => (
                        <Pressable
                          key={zid}
                          onPress={() => setPickedZoneId(zid)}
                        >
                          <Chip
                            label={zid}
                            active={zid === effectiveZoneId}
                          />
                        </Pressable>
                      ))}
                    </View>
                  </Card>
                ) : null}
                <Card style={{ gap: 12 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <Ticket size={18} color={colors.accent} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "700",
                        fontSize: 15,
                      }}
                    >
                      Create guest pass
                    </Text>
                  </View>
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    {isAdmin
                      ? "A new Event ID is accepted immediately and gets a unique QR (Event ID stays off the link)."
                      : "A new Event ID is accepted immediately. Only the network admin can view and share the QR."}
                  </Text>
                  <TextInput
                    placeholder="Event ID (required, e.g. EVT-2026-GALA)"
                    placeholderTextColor={colors.textDim}
                    value={eventId}
                    onChangeText={setEventId}
                    autoCapitalize="none"
                    style={inputStyle()}
                  />
                  <TextInput
                    placeholder="Guest name (optional)"
                    placeholderTextColor={colors.textDim}
                    value={guestName}
                    onChangeText={setGuestName}
                    style={inputStyle()}
                  />
                  <TextInput
                    placeholder="Notes (optional)"
                    placeholderTextColor={colors.textDim}
                    value={notes}
                    onChangeText={setNotes}
                    style={inputStyle()}
                  />
                  <Text style={{ color: colors.textMuted, fontSize: 11 }}>
                    Expires
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {QUICK_EXPIRY.map((w) => (
                      <Pressable
                        key={w.hours}
                        onPress={() => setExpiresAt(isoFromNow(w.hours))}
                      >
                        <Chip label={w.label} />
                      </Pressable>
                    ))}
                  </View>
                  <TextInput
                    placeholder="Expires at (ISO)"
                    placeholderTextColor={colors.textDim}
                    value={expiresAt}
                    onChangeText={setExpiresAt}
                    autoCapitalize="none"
                    style={inputStyle()}
                  />
                  <Button
                    label="Create guest pass"
                    onPress={() => void onCreate()}
                    loading={submitting}
                    fullWidth
                  />
                </Card>
                {expiredCount > 0 ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                      {expiredCount} expired
                    </Text>
                    <Pressable
                      onPress={onClearExpired}
                      disabled={clearingExpired || loading}
                      hitSlop={8}
                      style={{ opacity: clearingExpired || loading ? 0.6 : 1 }}
                    >
                      <Text
                        style={{
                          color: colors.danger,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        {clearingExpired ? "Clearing…" : "Clear expired"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            }
            renderItem={({ item }) => (
              <PassRow
                pass={item}
                zoneId={effectiveZoneId}
                isAdmin={isAdmin}
                onChanged={() => void load()}
                onShowQr={(p) => void onShowQr(p)}
              />
            )}
            contentContainerStyle={{
              paddingHorizontal: 20,
              paddingBottom: 120,
            }}
            refreshControl={
              <RefreshControl
                refreshing={loading}
                onRefresh={() => void load()}
                tintColor={colors.accent}
              />
            }
            ListEmptyComponent={
              <Card>
                <Text
                  style={{ color: colors.textMuted, textAlign: "center" }}
                >
                  No guest passes yet for this zone.
                </Text>
              </Card>
            }
          />
        )}
    </>
  );

  return (
    <GradientBackground>
      <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
        {qrModal}
        <ScreenHeader
          title="Guest passes"
          subtitle={headerSubtitle}
          showBack
          onBack={onBack}
        />
        {body}
      </SafeAreaView>
    </GradientBackground>
  );
}

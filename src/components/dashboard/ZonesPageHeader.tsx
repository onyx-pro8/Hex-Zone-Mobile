import { useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  KeyRound,
  Layers,
  LogOut,
  Pencil,
  Save,
  Trash2,
} from "lucide-react-native";
import { AppHeader } from "@/components/ui/AppHeader";
import {
  colorForZoneType,
  isAccessedZone,
  isOwnZone,
  listZoneShapes,
  neighbourhoodCount,
  savedZoneRecordId,
  summarizeZone,
  ZONE_TYPE_LABELS,
  zoneOwnerLabel,
  type MapZoneLayer,
  type ZoneShapeItem,
} from "@/lib/zoneGeometry";
import type {
  CommunalIdRow,
  JoinedCommunity,
  ZoneCapabilities,
} from "@/api/zones";
import { colors } from "@/theme/colors";

type Props = {
  subtitle: string;
  layers: MapZoneLayer[];
  networkCommunalIds?: CommunalIdRow[];
  /** Joined communities — each zone they add counts as 1 primary zone toward the limit. */
  communities?: JoinedCommunity[];
  openCommunityId?: string | null;
  onSelectCommunity?: (communalId: string) => void;
  /** Leave a joined community (the caller confirms first). */
  onLeaveCommunity?: (community: JoinedCommunity) => void;
  /** Communal ID being left right now — its Leave button shows a spinner. */
  leavingCommunityId?: string | null;
  /** Used for the "Zone limit: X of Y used" line. */
  zoneLimit?: ZoneCapabilities | null;
  loadingList: boolean;
  listError: string | null;
  currentUserId?: string;
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
  canDeleteLayer: (layer: MapZoneLayer) => boolean;
  canEditLayer: (layer: MapZoneLayer) => boolean;
  editingZoneId?: string | null;
  onSelectLayer: (layer: MapZoneLayer) => void;
  onSelectShape: (layer: MapZoneLayer, shape: ZoneShapeItem) => void;
  onSelectCommunalId?: (row: CommunalIdRow) => void;
  onEditLayer: (layer: MapZoneLayer) => void;
  onDeleteLayer: (layer: MapZoneLayer) => void;
  onSave: () => void;
  saving: boolean;
  canSave: boolean;
  saveLabel?: string;
  /** Hide Save when the active tool does not create a zone (e.g. Communal). */
  showSave?: boolean;
  onUniversalAccessPress?: () => void;
};

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Primary zones a joined community counts as: 1 per zone it adds to the Zones list. */
function communityPrimaryZones(community: JoinedCommunity): number {
  return community.counts_as_zones ?? 1;
}

export function ZonesPageHeader({
  subtitle,
  layers,
  networkCommunalIds = [],
  communities = [],
  openCommunityId = null,
  onSelectCommunity,
  onLeaveCommunity,
  leavingCommunityId = null,
  zoneLimit = null,
  loadingList,
  listError,
  currentUserId,
  listOpen,
  onListOpenChange,
  canDeleteLayer,
  canEditLayer,
  editingZoneId,
  onSelectLayer,
  onSelectShape,
  onSelectCommunalId,
  onEditLayer,
  onDeleteLayer,
  onSave,
  saving,
  canSave,
  saveLabel = "Save",
  showSave = true,
  onUniversalAccessPress,
}: Props) {
  const insets = useSafeAreaInsets();
  const [shapesLayer, setShapesLayer] = useState<MapZoneLayer | null>(null);
  const mineLayers = layers.filter((layer) => !isAccessedZone(layer.raw));
  const visibleLayers = mineLayers;

  const shapes = shapesLayer ? listZoneShapes(shapesLayer) : [];
  // Joined communities count 1 zone of the total for each zone they add.
  const joinedZones = zoneLimit?.joined_zone_count ?? zoneLimit?.joined_community_count ?? 0;
  const joinedCommunities = zoneLimit?.joined_community_count ?? 0;
  const slotsUsed =
    zoneLimit?.own_zone_count != null
      ? zoneLimit.own_zone_count + joinedZones
      : zoneLimit?.max_total != null && zoneLimit.remaining_total != null
        ? Math.max(0, zoneLimit.max_total - zoneLimit.remaining_total)
        : null;
  const limitLine =
    slotsUsed != null && zoneLimit?.max_total != null
      ? `Zone limit: ${slotsUsed} of ${zoneLimit.max_total} used${
          joinedZones > 0
            ? ` · includes ${countLabel(joinedZones, "zone", "zones")} from ${countLabel(joinedCommunities, "joined community", "joined communities")}`
            : ""
        }`
      : null;
  // Only primary zones carry a Communal ID, so each zone a community adds is 1 primary zone.
  const primaryUsed = zoneLimit?.primary_slots_used ?? zoneLimit?.admin_primary_count ?? null;
  const maxPrimary = zoneLimit?.max_primary ?? null;
  const communityPrimary = communities.reduce(
    (sum, row) => sum + communityPrimaryZones(row),
    0,
  );
  const primaryLine =
    primaryUsed != null && maxPrimary != null
      ? `Primary zones: ${primaryUsed} of ${maxPrimary} used${
          communityPrimary > 0
            ? ` · includes ${communityPrimary} from ${countLabel(communities.length, "joined community", "joined communities")}`
            : ""
        }`
      : null;
  const overTotal =
    slotsUsed != null && zoneLimit?.max_total != null && slotsUsed > zoneLimit.max_total;
  const overPrimary = primaryUsed != null && maxPrimary != null && primaryUsed > maxPrimary;
  // Only a network administrator chooses zone tiers (an Individual has 1 primary zone).
  const choosesTier =
    String(zoneLimit?.role ?? "").toLowerCase() === "administrator" && (maxPrimary ?? 0) > 1;
  const overLimitSteps: string[] = [];
  if (overTotal || overPrimary) {
    if (communities.length > 0) overLimitSteps.push("leave a community");
    if (overPrimary && choosesTier) {
      // With the total over too, a secondary zone would still use a slot.
      overLimitSteps.push(overTotal ? "delete a primary zone" : "change a primary zone to secondary");
    } else if (overTotal) {
      overLimitSteps.push("delete a zone");
    }
  }
  const overLimitLine =
    overLimitSteps.length > 0 ? `Over the limit: ${overLimitSteps.join(" or ")}.` : null;

  const handleLayerPress = (layer: MapZoneLayer) => {
    const pieces = listZoneShapes(layer);
    if (pieces.length > 1) {
      onListOpenChange(false);
      setShapesLayer(layer);
      return;
    }
    onListOpenChange(false);
    onSelectLayer(layer);
  };

  const handleShapePress = (shape: ZoneShapeItem) => {
    if (!shapesLayer) return;
    const layer = shapesLayer;
    setShapesLayer(null);
    onSelectShape(layer, shape);
  };

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <View style={styles.row} pointerEvents="box-none">
        <View style={styles.headerCard}>
          <AppHeader
            title="Zones"
            subtitle={subtitle}
            compact
            style={styles.headerInner}
            leadingActions={[
              onUniversalAccessPress ? (
                <Pressable
                  key="universal-access"
                  onPress={onUniversalAccessPress}
                  accessibilityRole="button"
                  accessibilityLabel="Universal access keys"
                  hitSlop={8}
                  style={({ pressed }) => ({
                    opacity: pressed ? 0.75 : 1,
                    alignItems: "center",
                    justifyContent: "center",
                  })}
                >
                  <KeyRound
                    size={18}
                    color={colors.accent}
                    strokeWidth={2.2}
                  />
                </Pressable>
              ) : null,
              <Pressable
                key="zones-list"
                onPress={() => onListOpenChange(!listOpen)}
                accessibilityRole="button"
                accessibilityLabel="Zones list"
                hitSlop={8}
                style={({ pressed }) => ({
                  opacity: pressed ? 0.75 : 1,
                  alignItems: "center",
                  justifyContent: "center",
                })}
              >
                <Layers
                  size={18}
                  color={listOpen ? colors.accentDeep : colors.accent}
                  strokeWidth={2.2}
                />
              </Pressable>,
            ]}
          />
        </View>

        {showSave ? (
          <Pressable
            onPress={onSave}
            disabled={!canSave || saving}
            accessibilityRole="button"
            accessibilityLabel="Save zone"
            style={[
              styles.sideBtn,
              styles.saveBtn,
              {
                backgroundColor: canSave ? colors.accent : colors.textDim,
              },
            ]}
          >
            {saving ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Save size={15} color="#fff" strokeWidth={2.4} />
            )}
            {!saving && <Text style={styles.saveBtnText}>{saveLabel}</Text>}
          </Pressable>
        ) : (
          <View style={styles.sideBtnSpacer} />
        )}
      </View>

      <Modal
        visible={listOpen}
        transparent
        animationType="fade"
        onRequestClose={() => onListOpenChange(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => onListOpenChange(false)}
          />
          <View style={[styles.dropdown, { marginTop: insets.top + 72 }]}>
            <Text style={styles.dropdownTitle}>
              Mine ({mineLayers.length + communities.length})
            </Text>
            {limitLine ? <Text style={styles.limitLine}>{limitLine}</Text> : null}
            {primaryLine ? <Text style={styles.limitLine}>{primaryLine}</Text> : null}
            {overLimitLine ? (
              <Text style={[styles.limitLine, styles.limitLineOver]}>{overLimitLine}</Text>
            ) : null}
            {loadingList && visibleLayers.length === 0 ? (
              <ActivityIndicator
                color={colors.accent}
                style={{ marginVertical: 16 }}
              />
            ) : null}
            {!loadingList &&
            visibleLayers.length === 0 &&
            communities.length === 0 ? (
              <Text style={styles.emptyText}>
                {listError ? "Could not load zones." : "No zones yet."}
              </Text>
            ) : null}
            <ScrollView
              style={{ maxHeight: 280 }}
              keyboardShouldPersistTaps="handled"
            >
              {communities.length > 0 ? (
                <View style={{ marginBottom: 8 }}>
                  <Text style={styles.sectionLabel}>
                    Joined communities ({communities.length})
                  </Text>
                  {communities.map((community) => {
                    // Zones already on the list are not repeated under the community.
                    const canOpen = community.zones.length > 0;
                    const primaryZones = communityPrimaryZones(community);
                    const open = openCommunityId === community.communal_id;
                    const leaving = leavingCommunityId === community.communal_id;
                    return (
                      <View
                        key={community.communal_id}
                        style={[
                          styles.communalRow,
                          open ? styles.communityRowOpen : null,
                        ]}
                      >
                        <Pressable
                          onPress={() => {
                            if (!canOpen || !onSelectCommunity) return;
                            onListOpenChange(false);
                            onSelectCommunity(community.communal_id);
                          }}
                          disabled={!canOpen}
                          accessibilityRole="button"
                          accessibilityLabel={`Show community ${community.communal_id} on the map`}
                          style={[
                            styles.communityOpenArea,
                            !canOpen ? { opacity: 0.7 } : null,
                          ]}
                        >
                          <View
                            style={[
                              styles.swatch,
                              { backgroundColor: colorForZoneType("communal_id") },
                            ]}
                          />
                          <View style={styles.communalIdBlock}>
                            <Text style={styles.rowName} numberOfLines={1}>
                              {community.communal_id}
                            </Text>
                            <Text style={styles.rowMeta} numberOfLines={1}>
                              {neighbourhoodCount(community.zone_count)}
                            </Text>
                          </View>
                          <View style={styles.communalMetaBlock}>
                            <Text
                              style={styles.communalMetaPrimary}
                              numberOfLines={1}
                            >
                              {community.is_primary_slot
                                ? "Your primary"
                                : primaryZones > 0
                                  ? `Counts as ${countLabel(primaryZones, "primary zone", "primary zones")}`
                                  : "Already on your list"}
                            </Text>
                            {community.creator_name ? (
                              <Text
                                style={styles.communalMetaSecondary}
                                numberOfLines={1}
                              >
                                {community.creator_name}
                              </Text>
                            ) : null}
                          </View>
                        </Pressable>
                        {onLeaveCommunity ? (
                          <Pressable
                            onPress={() => onLeaveCommunity(community)}
                            disabled={leavingCommunityId != null}
                            hitSlop={8}
                            accessibilityRole="button"
                            accessibilityLabel={`Leave community ${community.communal_id}`}
                            style={[
                              styles.leaveBtn,
                              leavingCommunityId != null && !leaving
                                ? { opacity: 0.45 }
                                : null,
                            ]}
                          >
                            {leaving ? (
                              <ActivityIndicator size="small" color={colors.danger} />
                            ) : (
                              <LogOut size={14} color={colors.danger} strokeWidth={2.2} />
                            )}
                            <Text style={styles.leaveBtnText}>Leave</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
              {networkCommunalIds.length > 0 ? (
                <View style={{ marginBottom: 8 }}>
                  <Text style={styles.sectionLabel}>
                    Communal IDs ({networkCommunalIds.length})
                  </Text>
                  {networkCommunalIds.map((row) => {
                    const generator =
                      row.creator_name?.trim() ||
                      (row.creator_id != null
                        ? `User #${row.creator_id}`
                        : "Unknown");
                    const network = row.network_id?.trim() || "—";
                    const zonesLabel =
                      row.zone_count === 0
                        ? "0 zones"
                        : `${row.zone_count} zone${row.zone_count === 1 ? "" : "s"}`;
                    const canOpen = Number(row.zone_count ?? 0) > 0;
                    return (
                      <Pressable
                        key={row.reference_id}
                        onPress={() => {
                          if (!canOpen || !onSelectCommunalId) return;
                          onSelectCommunalId(row);
                        }}
                        disabled={!canOpen}
                        style={[
                          styles.communalRow,
                          !canOpen ? { opacity: 0.7 } : null,
                        ]}
                      >
                        <View
                          style={[
                            styles.swatch,
                            { backgroundColor: "#8B5CF6" },
                          ]}
                        />
                        <View style={styles.communalIdBlock}>
                          <Text style={styles.rowName} numberOfLines={1}>
                            {row.reference_id}
                          </Text>
                          <Text style={styles.rowMeta} numberOfLines={1}>
                            {zonesLabel}
                          </Text>
                        </View>
                        <View style={styles.communalMetaBlock}>
                          <Text
                            style={styles.communalMetaPrimary}
                            numberOfLines={1}
                          >
                            {generator}
                          </Text>
                          <Text
                            style={styles.communalMetaSecondary}
                            numberOfLines={1}
                          >
                            {network}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {visibleLayers.length > 0 &&
              (networkCommunalIds.length > 0 || communities.length > 0) ? (
                <Text style={styles.sectionLabel}>Zones</Text>
              ) : null}
              {visibleLayers.map((layer) => {
                const summary = summarizeZone(layer.raw);
                const owner = zoneOwnerLabel(layer.raw);
                const mine = isOwnZone(layer.raw, currentUserId);
                const isEditing =
                  editingZoneId != null &&
                  savedZoneRecordId(layer.raw) === editingZoneId;
                const mayEdit = canEditLayer(layer);
                return (
                  <View
                    key={layer.id}
                    style={[
                      styles.layerRow,
                      mine ? styles.layerRowMine : null,
                      isEditing ? styles.layerRowEditing : null,
                    ]}
                  >
                    <View
                      style={[styles.swatch, { backgroundColor: layer.color }]}
                    />
                    <Pressable
                      style={{ flex: 1, minWidth: 0 }}
                      onPress={() => handleLayerPress(layer)}
                    >
                      <Text style={styles.rowName} numberOfLines={1}>
                        {layer.name}
                        {mine ? (
                          <Text style={styles.mineTag}> · Mine</Text>
                        ) : null}
                        {isEditing ? (
                          <Text style={styles.editingTag}> · Editing</Text>
                        ) : null}
                      </Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {summary || ZONE_TYPE_LABELS[layer.zoneType]}
                      </Text>
                      {owner ? (
                        <Text style={styles.rowOwner} numberOfLines={1}>
                          {owner}
                        </Text>
                      ) : null}
                    </Pressable>
                    <Pressable
                      onPress={() => onEditLayer(layer)}
                      disabled={!mayEdit}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit zone ${layer.name}`}
                      style={{
                        padding: 8,
                        borderRadius: 10,
                        backgroundColor: mayEdit
                          ? isEditing
                            ? "rgba(47,128,237,0.18)"
                            : "rgba(47,128,237,0.1)"
                          : "rgba(148,163,184,0.12)",
                        opacity: mayEdit ? 1 : 0.45,
                      }}
                    >
                      <Pencil
                        size={14}
                        color={mayEdit ? colors.accent : colors.textDim}
                        strokeWidth={2.2}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => onDeleteLayer(layer)}
                      disabled={!canDeleteLayer(layer)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete zone ${layer.name}`}
                      style={{
                        padding: 8,
                        borderRadius: 10,
                        backgroundColor: canDeleteLayer(layer)
                          ? "rgba(255,82,82,0.1)"
                          : "rgba(148,163,184,0.12)",
                        opacity: canDeleteLayer(layer) ? 1 : 0.45,
                      }}
                    >
                      <Trash2
                        size={14}
                        color={
                          canDeleteLayer(layer) ? colors.danger : colors.textDim
                        }
                      />
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal
        visible={shapesLayer != null}
        transparent
        animationType="fade"
        onRequestClose={() => setShapesLayer(null)}
      >
        <View style={styles.shapesRoot}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setShapesLayer(null)}
          />
          <View style={styles.shapesCard}>
            <Text style={styles.dropdownTitle}>Shapes in zone</Text>
            <Text style={styles.shapesZoneName} numberOfLines={1}>
              {shapesLayer?.name ?? "Zone"}
            </Text>
            <Text style={styles.shapesHint}>
              Tap a cell or polygon to zoom the map to it.
            </Text>
            <ScrollView
              style={{ maxHeight: 320 }}
              keyboardShouldPersistTaps="handled"
            >
              {shapes.map((shape) => (
                <Pressable
                  key={shape.id}
                  onPress={() => handleShapePress(shape)}
                  style={styles.shapeRow}
                >
                  <View
                    style={[
                      styles.swatch,
                      {
                        backgroundColor: shapesLayer?.color ?? colors.accent,
                      },
                    ]}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {shape.label}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {shape.kind === "h3"
                        ? "Grid cell"
                        : shape.kind === "ring"
                          ? "Polygon"
                          : shape.kind === "circle"
                            ? "Circle"
                            : "Pin"}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
            <Pressable
              onPress={() => setShapesLayer(null)}
              style={styles.shapesCancel}
            >
              <Text style={styles.shapesCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: "100%",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 12,
  },
  sideBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    alignSelf: "center",
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    gap: 6,
  },
  sideBtnSpacer: {
    width: 72,
    flexShrink: 0,
  },
  headerCard: {
    flex: 1,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.96)",
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    shadowColor: "#0F2C5C",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 6,
  },
  headerInner: {
    backgroundColor: "transparent",
    paddingRight: 12,
    paddingLeft: 14,
    paddingTop: 5,
    paddingBottom: 6,
  },
  saveBtn: {
    borderColor: "transparent",
  },
  saveBtnText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "800",
  },
  modalRoot: {
    flex: 1,
    backgroundColor: "rgba(15, 44, 92, 0.18)",
    paddingHorizontal: 20,
    alignItems: "flex-end",
  },
  dropdown: {
    width: "88%",
    maxWidth: 340,
    marginLeft: 8,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    shadowColor: "#0F2C5C",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 14,
    elevation: 12,
  },
  dropdownTitle: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    marginTop: 4,
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  communalRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  communityRowOpen: {
    backgroundColor: "rgba(139, 92, 246, 0.08)",
    borderRadius: 10,
  },
  communityOpenArea: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  leaveBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: "rgba(255,82,82,0.1)",
  },
  leaveBtnText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: "800",
  },
  limitLine: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 15,
    marginTop: -4,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  limitLineOver: {
    color: colors.danger,
  },
  communalIdBlock: {
    flexShrink: 1,
    maxWidth: "46%",
    gap: 1,
  },
  communalMetaBlock: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-end",
    gap: 1,
  },
  communalMetaPrimary: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  communalMetaSecondary: {
    color: colors.textDim,
    fontSize: 11,
    textAlign: "right",
  },
  emptyText: {
    color: colors.textDim,
    fontSize: 13,
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  layerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
  },
  layerRowMine: {
    backgroundColor: "rgba(47, 128, 237, 0.08)",
    borderColor: colors.accentSoft,
  },
  layerRowEditing: {
    borderColor: colors.accent,
    borderWidth: 1.5,
  },
  mineTag: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  editingTag: {
    color: colors.accentDeep,
    fontSize: 12,
    fontWeight: "800",
  },
  swatch: {
    width: 10,
    height: 10,
    borderRadius: 2,
  },
  rowName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
  },
  rowMeta: {
    color: colors.textDim,
    fontSize: 11,
    marginTop: 2,
  },
  rowOwner: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
    fontWeight: "600",
  },
  shapesRoot: {
    flex: 1,
    backgroundColor: "rgba(15, 44, 92, 0.28)",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  shapesCard: {
    borderRadius: 18,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    maxWidth: 400,
    width: "100%",
    alignSelf: "center",
    shadowColor: "#0F2C5C",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 14,
  },
  shapesZoneName: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  shapesHint: {
    color: colors.textDim,
    fontSize: 12,
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  shapeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
  },
  shapesCancel: {
    marginTop: 4,
    alignItems: "center",
    paddingVertical: 10,
  },
  shapesCancelText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: "700",
  },
});

import { useCallback, useEffect, useMemo, useRef } from "react";
import { View, type ViewStyle } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { LatLng } from "@/lib/h3";
import type { MapZoneLayer, ZoneCircle } from "@/lib/zoneGeometry";
import {
  buildDashboardMapHtml,
  type DashboardMapState,
  type MapFocusShape,
} from "@/components/dashboard/dashboardMapHtml";
import { colors } from "@/theme/colors";

export type { MapFocusShape };

export type DashboardDrawMode =
  | "polygon"
  | "circle"
  | "h3"
  | "marker"
  | "none";

type Message =
  | { type: "ready" }
  | { type: "mapClick"; lat: number; lng: number }
  | { type: "h3Toggle"; cell: string }
  | { type: "h3LoadError" }
  | {
      type: "location";
      lat: number;
      lng: number;
      accuracy?: number;
    }
  | { type: "locationError"; message: string }
  | { type: "userMovedMap" }
  | { type: "layerTap"; id: string }
  | { type: "debug"; label: string; payload: unknown };

type DashboardMapProps = {
  center: LatLng;
  zoom?: number;
  drawMode: DashboardDrawMode;
  draftRing: LatLng[];
  previewRings?: LatLng[][];
  draftCircle: ZoneCircle | null;
  draftMarker: LatLng | null;
  selectedH3Cells: string[];
  h3Resolution: number;
  savedLayers: MapZoneLayer[];
  draftColor: string;
  draftCircleSolid?: boolean;
  fitDraftToken?: number;
  /** Bump with focusLayerId to fly the map to a saved zone (works for H3 grids). */
  focusLayerToken?: number;
  focusLayerId?: string | null;
  /** When set, zoom to one cell/polygon/circle inside the focused layer. */
  focusShape?: MapFocusShape | null;
  /** Increment to request device GPS via the map WebView (no expo-location native module). */
  locationRequestNonce?: number;
  /** When true, stream GPS updates from the map WebView (proximity follow). */
  locationWatchActive?: boolean;
  onMapClick?: (lat: number, lng: number) => void;
  onH3Toggle?: (cell: string) => void;
  onH3LoadError?: () => void;
  onDeviceLocation?: (lat: number, lng: number, accuracy?: number) => void;
  onDeviceLocationError?: (message: string) => void;
  onUserMovedMap?: () => void;
  /** A saved zone was tapped while not drawing (layer id from savedLayers). */
  onLayerTap?: (layerId: string) => void;
  onReady?: () => void;
  style?: ViewStyle;
  /** Distance from top of map WebView to Leaflet +/- control (px). */
  zoomControlTop?: number;
};

export function DashboardMap({
  center,
  zoom,
  drawMode,
  draftRing,
  previewRings = [],
  draftCircle,
  draftMarker,
  selectedH3Cells,
  h3Resolution,
  savedLayers,
  draftColor,
  draftCircleSolid = false,
  fitDraftToken = 0,
  focusLayerToken = 0,
  focusLayerId = null,
  focusShape = null,
  locationRequestNonce = 0,
  locationWatchActive = false,
  onMapClick,
  onH3Toggle,
  onH3LoadError,
  onDeviceLocation,
  onDeviceLocationError,
  onUserMovedMap,
  onLayerTap,
  onReady,
  style,
  zoomControlTop = 96,
}: DashboardMapProps) {
  const webRef = useRef<WebView>(null);
  const readyRef = useRef(false);
  const pendingLocationNonceRef = useRef(0);
  const pendingLocationWatchRef = useRef(false);
  const html = useMemo(
    () => buildDashboardMapHtml(zoomControlTop),
    [zoomControlTop],
  );

  const injectDeviceLocationRequest = useCallback(() => {
    webRef.current?.injectJavaScript(
      "window.__requestDeviceLocation && window.__requestDeviceLocation(); true;",
    );
  }, []);

  const injectDeviceLocationWatchStart = useCallback(() => {
    webRef.current?.injectJavaScript(
      "window.__startDeviceLocationWatch && window.__startDeviceLocationWatch(); true;",
    );
  }, []);

  const injectDeviceLocationWatchStop = useCallback(() => {
    webRef.current?.injectJavaScript(
      "window.__stopDeviceLocationWatch && window.__stopDeviceLocationWatch(); true;",
    );
  }, []);

  const mapState = useMemo<DashboardMapState>(
    () => ({
      center,
      zoom: zoom ?? 14,
      drawMode,
      draftRing,
      previewRings,
      draftCircle,
      draftMarker,
      selectedH3Cells,
      h3Resolution,
      savedLayers,
      draftColor,
      draftCircleSolid,
      fitDraftToken,
      focusLayerToken,
      focusLayerId,
      focusShape,
    }),
    [
      center,
      zoom,
      drawMode,
      draftRing,
      previewRings,
      draftCircle,
      draftMarker,
      selectedH3Cells,
      h3Resolution,
      savedLayers,
      draftColor,
      draftCircleSolid,
      fitDraftToken,
      focusLayerToken,
      focusLayerId,
      focusShape,
    ],
  );

  const pushState = useCallback((state: DashboardMapState) => {
    if (!readyRef.current) return;
    const json = JSON.stringify(state).replace(/<\//g, "<\\/");
    webRef.current?.injectJavaScript(
      `window.__applyMapState(${json}); true;`,
    );
  }, []);

  useEffect(() => {
    pushState(mapState);
  }, [mapState, pushState]);

  useEffect(() => {
    if (!locationRequestNonce) return;
    pendingLocationNonceRef.current = locationRequestNonce;
    if (readyRef.current) injectDeviceLocationRequest();
  }, [injectDeviceLocationRequest, locationRequestNonce]);

  useEffect(() => {
    pendingLocationWatchRef.current = locationWatchActive;
    if (!readyRef.current) return;
    if (locationWatchActive) injectDeviceLocationWatchStart();
    else injectDeviceLocationWatchStop();
    return () => {
      injectDeviceLocationWatchStop();
    };
  }, [
    injectDeviceLocationWatchStart,
    injectDeviceLocationWatchStop,
    locationWatchActive,
  ]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const data = JSON.parse(event.nativeEvent.data) as Message;
        if (data.type === "ready") {
          readyRef.current = true;
          pushState(mapState);
          if (pendingLocationNonceRef.current > 0) {
            injectDeviceLocationRequest();
          }
          if (pendingLocationWatchRef.current) {
            injectDeviceLocationWatchStart();
          }
          onReady?.();
          return;
        }
        if (data.type === "mapClick") {
          onMapClick?.(data.lat, data.lng);
          return;
        }
        if (data.type === "h3Toggle") {
          onH3Toggle?.(data.cell);
          return;
        }
        if (data.type === "h3LoadError") {
          onH3LoadError?.();
          return;
        }
        if (data.type === "location") {
          onDeviceLocation?.(data.lat, data.lng, data.accuracy);
          return;
        }
        if (data.type === "locationError") {
          onDeviceLocationError?.(data.message);
          return;
        }
        if (data.type === "userMovedMap") {
          onUserMovedMap?.();
          return;
        }
        if (data.type === "layerTap") {
          onLayerTap?.(data.id);
          return;
        }
        if (data.type === "debug") {
          if (__DEV__) {
            console.log("[DashboardMap]", data.label, data.payload);
          }
        }
      } catch {
        /* ignore */
      }
    },
    [
      mapState,
      onDeviceLocation,
      onDeviceLocationError,
      onUserMovedMap,
      onH3LoadError,
      onH3Toggle,
      onLayerTap,
      onMapClick,
      injectDeviceLocationRequest,
      injectDeviceLocationWatchStart,
      onReady,
      pushState,
    ],
  );

  return (
    <View style={[{ flex: 1, backgroundColor: colors.bg }, style]}>
      <WebView
        ref={webRef}
        originWhitelist={["*"]}
        source={{ html, baseUrl: "https://hex-zone.local/" }}
        style={{ flex: 1, backgroundColor: colors.bg }}
        onMessage={handleMessage}
        javaScriptEnabled
        domStorageEnabled
        geolocationEnabled
        allowsInlineMediaPlayback
        mixedContentMode="always"
        scrollEnabled={false}
        androidLayerType="hardware"
        startInLoadingState
        renderLoading={() => (
          <View
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: colors.bg,
            }}
          />
        )}
      />
    </View>
  );
}

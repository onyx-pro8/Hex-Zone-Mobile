import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { ExternalLink } from "lucide-react-native";
import { SERVICE_MESSAGE_UI } from "@/lib/messageWorkflow";

type Props = {
  label: string;
  url: string;
  /** A smaller button that fits its text, for tight lists such as Recent services. */
  compact?: boolean;
};

/**
 * The green button under a message that opens a link, such as "View product" on an item shared
 * from MDTMS.
 *
 * Its whole look sits on plain Views with style objects. The earlier button put its look in a
 * Pressable style function, which the device ignored, so only white text showed on the light card.
 */
export function MessageLinkButton({ label, url, compact = false }: Props) {
  const [pressed, setPressed] = useState(false);
  return (
    <View style={{ alignSelf: compact ? "flex-start" : "stretch", marginTop: compact ? 8 : 12 }}>
      <Pressable
        onPress={() => void Linking.openURL(url)}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        accessibilityRole="link"
        accessibilityLabel={label}
        hitSlop={compact ? 8 : 4}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            minHeight: compact ? 38 : 48,
            paddingHorizontal: compact ? 14 : 18,
            paddingVertical: 8,
            borderRadius: 12,
            backgroundColor: pressed ? SERVICE_MESSAGE_UI.title : SERVICE_MESSAGE_UI.badge,
          }}
        >
          <Text
            style={{
              flexShrink: 1,
              textAlign: "center",
              color: "#FFFFFF",
              fontSize: compact ? 14 : 16,
              fontWeight: "800",
            }}
          >
            {label}
          </Text>
          <ExternalLink size={compact ? 15 : 18} color="#FFFFFF" strokeWidth={2.4} />
        </View>
      </Pressable>
    </View>
  );
}

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, CONTENT_MAX_WIDTH, FONTS, RADIUS } from '../theme.js';
import { Icon, type IconName } from './Icon.js';

export type BottomNavTab = 'Stats' | 'Settings';

export interface BottomNavProps {
  activeTab: BottomNavTab;
  onSelectTab: (tab: BottomNavTab) => void;
}

const TABS: readonly { id: BottomNavTab; icon: IconName }[] = [
  { id: 'Stats', icon: 'chart-column' },
  { id: 'Settings', icon: 'settings' },
];

export function BottomNav({ activeTab, onSelectTab }: BottomNavProps) {
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.container, { paddingBottom: Math.max(insets.bottom, 6) }]}>
      <View style={styles.row} accessibilityRole="tablist">
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          const color = active ? COLORS.foreground : COLORS.mutedForeground;

          return (
            <Pressable
              key={tab.id}
              onPress={() => onSelectTab(tab.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={tab.id}
              style={({ pressed }) => [
                styles.tab,
                active && styles.tabActive,
                pressed && !active && styles.tabPressed,
              ]}
            >
              <Icon name={tab.icon} size={20} color={color} />
              <Text style={[styles.label, { color }]} maxFontSizeMultiplier={1.4}>
                {tab.id}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.background,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 6,
    paddingHorizontal: 8,
  },
  row: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  tab: {
    flex: 1,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    borderRadius: RADIUS.lg,
    paddingVertical: 6,
  },
  tabActive: {
    backgroundColor: COLORS.accent,
  },
  tabPressed: {
    backgroundColor: COLORS.muted,
  },
  label: {
    fontFamily: FONTS.medium,
    fontSize: 12,
    lineHeight: 16,
  },
});

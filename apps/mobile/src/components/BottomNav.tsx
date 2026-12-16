import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../theme.js';

export type BottomNavTab = 'Stats' | 'Threads' | 'Settings';

export interface BottomNavProps {
  activeTab: BottomNavTab;
  onSelectTab: (tab: BottomNavTab) => void;
  waitingApprovalCount?: number;
}

function StatsGlyph({ color }: { color: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={styles.statsGlyphRow}>
        <View style={[styles.statsBar, styles.statsBarShort, { backgroundColor: color }]} />
        <View style={[styles.statsBar, styles.statsBarTall, { backgroundColor: color }]} />
        <View style={[styles.statsBar, styles.statsBarMid, { backgroundColor: color }]} />
      </View>
    </View>
  );
}

function ThreadsGlyph({ color }: { color: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={styles.threadsGlyphCol}>
        {[0, 1, 2].map((row) => (
          <View key={row} style={styles.threadsGlyphRow}>
            <View style={[styles.threadsDot, { backgroundColor: color }]} />
            <View style={[styles.threadsLine, { backgroundColor: color }]} />
          </View>
        ))}
      </View>
    </View>
  );
}

function SettingsGlyph({ color }: { color: string }) {
  return (
    <View style={styles.glyphBox}>
      <View style={styles.slidersCol}>
        <View style={styles.sliderTrackWrap}>
          <View style={[styles.sliderTrack, { backgroundColor: color }]} />
          <View style={[styles.sliderThumb, styles.sliderThumbLeft, { backgroundColor: color }]} />
        </View>
        <View style={styles.sliderTrackWrap}>
          <View style={[styles.sliderTrack, { backgroundColor: color }]} />
          <View style={[styles.sliderThumb, styles.sliderThumbRight, { backgroundColor: color }]} />
        </View>
        <View style={styles.sliderTrackWrap}>
          <View style={[styles.sliderTrack, { backgroundColor: color }]} />
          <View style={[styles.sliderThumb, styles.sliderThumbCenter, { backgroundColor: color }]} />
        </View>
      </View>
    </View>
  );
}

const TABS: readonly { id: BottomNavTab; label: string }[] = [
  { id: 'Stats', label: 'Stats' },
  { id: 'Threads', label: 'Threads' },
  { id: 'Settings', label: 'Settings' },
];

export function BottomNav({
  activeTab,
  onSelectTab,
  waitingApprovalCount = 0,
}: BottomNavProps) {
  const insets = useSafeAreaInsets();
  const safeBottom = Math.max(insets.bottom, 8);

  return (
    <View
      style={[styles.container, { paddingBottom: safeBottom }]}
      accessibilityRole="tablist"
    >
      {TABS.map((tab) => {
        const active = activeTab === tab.id;
        const color = active ? COLORS.accentText : COLORS.textMuted;
        const showBadge = tab.id === 'Threads' && waitingApprovalCount > 0;
        const badgeText = waitingApprovalCount > 99 ? '99+' : String(waitingApprovalCount);
        const a11yLabel = showBadge
          ? `${tab.label}, ${waitingApprovalCount} waiting approval`
          : tab.label;

        return (
          <Pressable
            key={tab.id}
            onPress={() => onSelectTab(tab.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={a11yLabel}
            style={({ pressed }) => [
              styles.tabButton,
              pressed && styles.tabPressed,
            ]}
          >
            <View
              style={[
                styles.activeIndicator,
                active && styles.activeIndicatorVisible,
              ]}
            />
            <View style={styles.iconWrapper}>
              {tab.id === 'Stats' ? (
                <StatsGlyph color={active ? COLORS.accent : COLORS.textMuted} />
              ) : tab.id === 'Threads' ? (
                <ThreadsGlyph color={active ? COLORS.accent : COLORS.textMuted} />
              ) : (
                <SettingsGlyph color={active ? COLORS.accent : COLORS.textMuted} />
              )}
              {showBadge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{badgeText}</Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[
                styles.label,
                { color },
                active && styles.labelActive,
              ]}
              numberOfLines={1}
            >
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingHorizontal: 8,
  },
  tabButton: {
    flex: 1,
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 0,
    paddingBottom: 4,
    gap: 4,
    borderRadius: 10,
  },
  tabPressed: {
    backgroundColor: COLORS.surfaceHover,
  },
  activeIndicator: {
    width: 28,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'transparent',
    marginBottom: 4,
  },
  activeIndicatorVisible: {
    backgroundColor: COLORS.accent,
  },
  iconWrapper: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  glyphBox: {
    width: 20,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statsGlyphRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2.5,
    height: 14,
  },
  statsBar: {
    width: 3.5,
    borderRadius: 1.5,
  },
  statsBarShort: {
    height: 7,
  },
  statsBarTall: {
    height: 14,
  },
  statsBarMid: {
    height: 10,
  },
  threadsGlyphCol: {
    width: 17,
    gap: 3,
  },
  threadsGlyphRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
  },
  threadsDot: {
    width: 3,
    height: 2.5,
    borderRadius: 1.25,
  },
  threadsLine: {
    flex: 1,
    height: 2.5,
    borderRadius: 1.25,
  },
  slidersCol: {
    width: 18,
    height: 14,
    justifyContent: 'space-between',
  },
  sliderTrackWrap: {
    height: 4,
    justifyContent: 'center',
    position: 'relative',
  },
  sliderTrack: {
    height: 2,
    borderRadius: 1,
    width: '100%',
  },
  sliderThumb: {
    position: 'absolute',
    width: 4.5,
    height: 4.5,
    borderRadius: 2.25,
    top: -0.25,
  },
  sliderThumbLeft: {
    left: 3,
  },
  sliderThumbRight: {
    right: 3,
  },
  sliderThumbCenter: {
    left: 7,
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -8,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: COLORS.warning,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: COLORS.surface,
  },
  badgeText: {
    color: COLORS.bg,
    fontSize: 11,
    fontWeight: '800',
    lineHeight: 13,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
  },
  labelActive: {
    fontWeight: '700',
  },
});

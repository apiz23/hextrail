/**
 * Shared controls that mirror the web dashboard's card, button, badge and tabs.
 */

import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { COLORS, FONTS, RADIUS, TOUCH_TARGET, TYPE } from '../theme.js';
import { Icon, type IconName } from './Icon.js';

export type Tone = 'neutral' | 'active' | 'success' | 'warning' | 'destructive';

const TONES: Record<Tone, { fg: string; bg: string; border: string }> = {
  neutral: { fg: COLORS.mutedForeground, bg: 'transparent', border: COLORS.accent },
  active: { fg: COLORS.foreground, bg: COLORS.muted, border: COLORS.controlBorder },
  success: { fg: COLORS.success, bg: COLORS.successSoft, border: COLORS.successBorder },
  warning: { fg: COLORS.warning, bg: COLORS.warningSoft, border: COLORS.warningBorder },
  destructive: {
    fg: COLORS.destructive,
    bg: COLORS.destructiveSoft,
    border: COLORS.destructiveBorder,
  },
};

export function toneColor(tone: Tone): string {
  return TONES[tone].fg;
}

export function Card({
  title,
  description,
  children,
  style,
}: {
  title?: string;
  description?: string;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.card, style]}>
      {title ? (
        <View style={styles.cardHeader}>
          <Text style={TYPE.heading} accessibilityRole="header">
            {title}
          </Text>
          {description ? <Text style={TYPE.caption}>{description}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Badge({
  label,
  tone = 'neutral',
  dot = false,
  accessibilityLabel,
}: {
  label: string;
  tone?: Tone;
  dot?: boolean;
  accessibilityLabel?: string;
}) {
  const { fg, bg, border } = TONES[tone];
  return (
    <View
      style={[styles.badge, { backgroundColor: bg, borderColor: border }]}
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
    >
      {dot ? <View style={[styles.badgeDot, { backgroundColor: fg }]} /> : null}
      <Text style={[styles.badgeText, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export type ButtonVariant = 'primary' | 'outline' | 'destructive';

export function Button({
  label,
  onPress,
  icon,
  variant = 'primary',
  disabled = false,
  busy = false,
  accessibilityLabel,
  style,
}: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const inactive = disabled || busy;
  const color = disabled
    ? COLORS.mutedForeground
    : variant === 'primary'
      ? COLORS.primaryForeground
      : variant === 'destructive'
        ? COLORS.destructive
        : COLORS.foreground;
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: inactive, busy }}
      style={({ pressed }) => [
        styles.button,
        BUTTON_VARIANTS[variant].base,
        pressed && BUTTON_VARIANTS[variant].pressed,
        disabled && styles.buttonDisabled,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color} />
      ) : icon ? (
        <Icon name={icon} size={18} color={color} />
      ) : null}
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  busy = false,
  bordered = true,
}: {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  busy?: boolean;
  bordered?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: busy, busy }}
      style={({ pressed }) => [
        styles.iconButton,
        bordered && styles.iconButtonBordered,
        pressed && styles.pressedNeutral,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={COLORS.mutedForeground} />
      ) : (
        <Icon name={icon} size={bordered ? 18 : 24} />
      )}
    </Pressable>
  );
}

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  accessibilityLabel?: string;
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            style={({ pressed }) => [
              styles.segment,
              active && styles.segmentActive,
              pressed && !active && styles.segmentPressed,
            ]}
          >
            <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Inline message. Destructive banners are announced as soon as they appear. */
export function Banner({
  tone,
  title,
  body,
  children,
}: {
  tone: 'neutral' | 'warning' | 'destructive';
  title?: string;
  body: string;
  children?: ReactNode;
}) {
  const { fg, bg, border } = TONES[tone];
  return (
    <View
      style={[styles.banner, { backgroundColor: bg, borderColor: border }]}
      accessibilityRole={tone === 'destructive' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'destructive' ? 'assertive' : 'polite'}
    >
      <View style={styles.bannerIcon}>
        <Icon
          name={tone === 'destructive' ? 'circle-alert' : 'triangle-alert'}
          size={18}
          color={fg}
        />
      </View>
      <View style={styles.bannerBody}>
        {title ? <Text style={[TYPE.label, { color: fg }]}>{title}</Text> : null}
        <Text style={TYPE.body}>{body}</Text>
        {children}
      </View>
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  children,
}: {
  icon?: IconName;
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.empty}>
      {icon ? <Icon name={icon} size={24} color={COLORS.mutedForeground} /> : null}
      <Text style={[TYPE.heading, styles.centered]}>{title}</Text>
      <Text style={[TYPE.body, styles.emptyBody]}>{body}</Text>
      {children}
    </View>
  );
}

export function ScreenFooter({ text }: { text: string }) {
  return <Text style={[TYPE.caption, styles.footer]}>{text}</Text>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.card,
    borderColor: COLORS.cardBorder,
    borderWidth: 1,
    borderRadius: RADIUS.lg,
    padding: 16,
    gap: 16,
  },
  cardHeader: {
    gap: 2,
  },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: RADIUS.lg,
    paddingHorizontal: 9,
    paddingVertical: 2,
  },
  badgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    fontFamily: FONTS.medium,
    fontSize: 12,
    lineHeight: 17,
  },
  button: {
    minHeight: TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: RADIUS.lg,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  buttonDisabled: {
    backgroundColor: COLORS.muted,
    borderColor: COLORS.muted,
  },
  buttonText: {
    flexShrink: 1,
    fontFamily: FONTS.medium,
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'center',
  },
  primary: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  primaryPressed: {
    backgroundColor: COLORS.primaryPressed,
    borderColor: COLORS.primaryPressed,
  },
  outline: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.accent,
  },
  destructive: {
    backgroundColor: COLORS.destructiveSoft,
    borderColor: COLORS.destructiveBorder,
  },
  destructivePressed: {
    backgroundColor: COLORS.destructiveBorder,
  },
  pressedNeutral: {
    backgroundColor: COLORS.muted,
  },
  iconButton: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.lg,
  },
  iconButtonBordered: {
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  segmented: {
    flexDirection: 'row',
    gap: 2,
    padding: 3,
    backgroundColor: COLORS.muted,
    borderRadius: RADIUS.lg,
  },
  segment: {
    flex: 1,
    minHeight: TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.lg - 3,
    paddingHorizontal: 8,
  },
  segmentActive: {
    backgroundColor: COLORS.accent,
  },
  segmentPressed: {
    backgroundColor: 'rgba(250, 250, 250, 0.05)',
  },
  segmentText: {
    color: COLORS.mutedForeground,
    fontFamily: FONTS.medium,
    fontSize: 14,
    lineHeight: 20,
  },
  segmentTextActive: {
    color: COLORS.foreground,
  },
  banner: {
    flexDirection: 'row',
    gap: 10,
    borderWidth: 1,
    borderRadius: RADIUS.lg,
    padding: 14,
  },
  bannerIcon: {
    paddingTop: 1,
  },
  bannerBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  empty: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
    gap: 8,
  },
  emptyBody: {
    color: COLORS.mutedForeground,
    textAlign: 'center',
    maxWidth: 320,
  },
  centered: {
    textAlign: 'center',
  },
  footer: {
    textAlign: 'center',
    paddingVertical: 4,
  },
});

const BUTTON_VARIANTS: Record<ButtonVariant, { base: ViewStyle; pressed: ViewStyle }> = {
  primary: { base: styles.primary, pressed: styles.primaryPressed },
  outline: { base: styles.outline, pressed: styles.pressedNeutral },
  destructive: { base: styles.destructive, pressed: styles.destructivePressed },
};

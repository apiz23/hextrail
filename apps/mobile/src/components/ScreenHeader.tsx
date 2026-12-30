import { StyleSheet, Text, View } from 'react-native';
import type { ConnectionPill } from '../lib/ws-controller.js';
import { CONTENT_MAX_WIDTH, TYPE } from '../theme.js';
import { Badge, IconButton, type Tone } from './ui.js';

const PILL_TONES: Record<ConnectionPill, Tone> = {
  LAN: 'success',
  Tailscale: 'success',
  Reconnecting: 'warning',
  'Host Asleep': 'neutral',
};

export interface ScreenHeaderProps {
  title: string;
  hostName: string;
  pill: ConnectionPill;
  onReconnect?: () => void;
  refresh?: { onPress: () => void; busy: boolean; accessibilityLabel: string };
}

/** Title row shared by the tab screens: where you are, which host, is it live. */
export function ScreenHeader({ title, hostName, pill, onReconnect, refresh }: ScreenHeaderProps) {
  const offline = pill === 'Reconnecting' || pill === 'Host Asleep';
  return (
    <View style={styles.header}>
      <View style={styles.titleBlock}>
        <Text style={TYPE.title} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.hostRow}>
          <Badge label={pill} tone={PILL_TONES[pill]} dot accessibilityLabel={`Connection status: ${pill}`} />
          <Text style={[TYPE.caption, styles.hostName]} numberOfLines={1} ellipsizeMode="middle">
            {hostName}
          </Text>
        </View>
      </View>
      {offline && onReconnect ? (
        <IconButton
          icon="unplug"
          onPress={onReconnect}
          accessibilityLabel="Reconnect to host daemon"
        />
      ) : null}
      {refresh ? (
        <IconButton
          icon="refresh-cw"
          onPress={refresh.onPress}
          busy={refresh.busy}
          accessibilityLabel={refresh.accessibilityLabel}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  hostName: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
  },
});

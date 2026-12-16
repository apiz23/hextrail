import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { PairedCredentials } from '../lib/storage.js';
import type { WsControllerState } from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface SettingsScreenProps {
  credentials: PairedCredentials | null;
  wsState: WsControllerState;
  backLabel?: string;
  onBack?: () => void;
  onOpenStats?: () => void;
  onReconnect: () => void;
  onRepair: () => void;
  onRevokeLocal: () => Promise<void> | void;
}

function DiagRow({
  label,
  value,
  mono = false,
  isLast = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  isLast?: boolean;
}) {
  return (
    <View style={[styles.diagRow, isLast && styles.diagRowLast]}>
      <Text style={styles.diagLabel}>{label}</Text>
      <Text
        style={[styles.diagValue, mono && styles.diagMono]}
        numberOfLines={2}
        ellipsizeMode="middle"
        selectable
      >
        {value}
      </Text>
    </View>
  );
}

export function SettingsScreen({
  credentials,
  wsState,
  backLabel = 'Stats',
  onBack,
  onOpenStats,
  onReconnect,
  onRepair,
  onRevokeLocal,
}: SettingsScreenProps) {
  const confirmRevoke = () => {
    Alert.alert(
      'Revoke Local Device?',
      'This deletes all stored tokens and your P-256 device key from this phone and closes the WebSocket connection.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke & Wipe',
          style: 'destructive',
          onPress: () => {
            void onRevokeLocal();
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.topBar}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Back to ${backLabel}`}
            style={({ pressed }) => [
              styles.backButton,
              pressed && styles.buttonPressedNeutral,
            ]}
          >
            <Text style={styles.backButtonText}>‹ {backLabel}</Text>
          </Pressable>
        ) : null}

        <View style={styles.titleBlock}>
          <Text style={onBack ? styles.titleCompact : styles.title} numberOfLines={1}>
            Host Diagnostics & Settings
          </Text>
          {!onBack ? (
            <Text style={styles.headerSub} numberOfLines={1}>
              Read-only monitor · TLS pinned · DPoP bound
            </Text>
          ) : null}
        </View>

        {onOpenStats && onBack && backLabel !== 'Stats' ? (
          <Pressable
            onPress={onOpenStats}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Open Stats"
            style={({ pressed }) => [
              styles.statsChip,
              pressed && styles.buttonPressedNeutral,
            ]}
          >
            <Text style={styles.statsChipText}>Stats</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.cardLabel}>MONITOR MODE</Text>
          <DiagRow
            label="Access Scope"
            value="Read-only monitor (view-only, no remote control)"
            isLast
          />
          <Text style={styles.footnote}>
            Observes usage stats, live thread events, unified diffs, and pending host approval counts.
            Approvals, prompts, and interrupts remain controlled on the host or in T3 Code.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>CONNECTION DIAGNOSTICS</Text>
          <DiagRow label="Host Name" value={wsState.hostName ?? credentials?.hostName ?? '—'} />
          <DiagRow
            label="Active Endpoint"
            value={wsState.endpointUrl ?? credentials?.tsUrl ?? '—'}
            mono
          />
          <DiagRow
            label="Transport"
            value={
              wsState.transport === 'lan'
                ? 'LAN (RFC1918)'
                : wsState.transport === 'tailscale'
                  ? 'Tailscale WireGuard'
                  : '—'
            }
          />
          <DiagRow
            label="Probe Latency"
            value={wsState.latencyMs !== null ? `${wsState.latencyMs} ms` : '—'}
            mono
          />
          <DiagRow label="WebSocket State" value={wsState.connectionStatus} mono />
          <DiagRow label="Global Cursor" value={String(wsState.globalCursor)} mono />
          <DiagRow
            label="Reconnect Attempts"
            value={String(wsState.reconnectAttempt)}
            mono
            isLast={!wsState.lastError}
          />
          {wsState.lastError ? (
            <DiagRow label="Last Error" value={wsState.lastError} isLast />
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>SECURITY & TLS PINNING</Text>
          <DiagRow
            label="TLS SPKI Pin"
            value={wsState.spkiFp ?? credentials?.spkiFp ?? '—'}
            mono
          />
          <DiagRow label="Device ID" value={credentials?.deviceId ?? '—'} mono />
          <DiagRow label="Device Name" value={credentials?.deviceName ?? '—'} />
          <DiagRow label="Auth Binding" value="Bearer + ECDSA P-256 DPoP" />
          <DiagRow
            label="Paired At"
            value={credentials ? new Date(credentials.pairedAt).toLocaleString() : '—'}
            isLast
          />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>DEVICE ACTIONS</Text>

          <Pressable
            onPress={onReconnect}
            accessibilityRole="button"
            accessibilityLabel="Reconnect WebSocket"
            style={({ pressed }) => [
              styles.reconnectButton,
              pressed && styles.buttonPressedNeutral,
            ]}
          >
            <Text style={styles.reconnectButtonText}>Reconnect WebSocket</Text>
          </Pressable>

          <Pressable
            onPress={onRepair}
            accessibilityRole="button"
            accessibilityLabel="Re-pair with New QR Code"
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && styles.buttonPressedNeutral,
            ]}
          >
            <Text style={styles.secondaryButtonText}>Re-pair with New QR Code</Text>
          </Pressable>

          <Pressable
            onPress={confirmRevoke}
            accessibilityRole="button"
            accessibilityLabel="Revoke Local Device and Clear Keys"
            style={({ pressed }) => [
              styles.dangerButton,
              pressed && styles.dangerButtonPressed,
            ]}
          >
            <Text style={styles.dangerButtonText}>Revoke Local Device & Clear Keys</Text>
          </Pressable>

          <Text style={styles.footnote}>
            To revoke remotely from your host machine, run{' '}
            <Text style={styles.inlineCode}>
              agentd devices revoke {credentials?.deviceId ?? '<id>'}
            </Text>
            . Active sockets close within 1 second (code 1008).
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  backButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  backButtonText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: '700',
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '700',
  },
  titleCompact: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  headerSub: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  statsChip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  statsChipText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  content: {
    padding: 16,
    paddingBottom: 24,
    gap: 14,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  cardLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
    marginBottom: 2,
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  diagRowLast: {
    borderBottomWidth: 0,
    paddingBottom: 2,
  },
  diagLabel: {
    color: COLORS.textSecondary,
    fontSize: 13,
  },
  diagValue: {
    flex: 1,
    minWidth: 0,
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
  },
  diagMono: {
    fontFamily: MONO_FONT,
    fontSize: 12,
  },
  reconnectButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.accentDim,
    borderColor: COLORS.accent,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  reconnectButtonText: {
    color: COLORS.accentText,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.borderStrong,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  buttonPressedNeutral: {
    backgroundColor: COLORS.surfaceHover,
    borderColor: COLORS.borderStrong,
  },
  dangerButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  dangerButtonPressed: {
    opacity: 0.85,
  },
  dangerButtonText: {
    color: COLORS.dangerText,
    fontSize: 14,
    fontWeight: '700',
  },
  footnote: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  inlineCode: {
    fontFamily: MONO_FONT,
    color: COLORS.textPrimary,
  },
});

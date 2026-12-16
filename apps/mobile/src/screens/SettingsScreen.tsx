import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { PairedCredentials } from '../lib/storage.js';
import type { WsControllerState } from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface SettingsScreenProps {
  credentials: PairedCredentials | null;
  wsState: WsControllerState;
  backLabel?: string;
  onBack: () => void;
  onOpenStats?: () => void;
  onReconnect: () => void;
  onRepair: () => void;
  onRevokeLocal: () => Promise<void> | void;
}

function DiagRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={styles.diagRow}>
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
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Pressable onPress={onBack} style={styles.backButton}>
          <Text style={styles.backButtonText}>‹ {backLabel}</Text>
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          Host Diagnostics & Settings
        </Text>
        {onOpenStats && backLabel !== 'Stats' ? (
          <Pressable onPress={onOpenStats} style={styles.statsChip}>
            <Text style={styles.statsChipText}>Stats</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.cardLabel}>MONITOR MODE</Text>
          <DiagRow label="Access Scope" value="Read-only monitor (view-only, no remote control)" />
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
          />
          {wsState.lastError ? <DiagRow label="Last Error" value={wsState.lastError} /> : null}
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
          />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>DEVICE ACTIONS</Text>

          <Pressable onPress={onReconnect} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Reconnect WebSocket</Text>
          </Pressable>

          <Pressable onPress={onRepair} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Re-pair with New QR Code</Text>
          </Pressable>

          <Pressable onPress={confirmRevoke} style={styles.dangerButton}>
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
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  backButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceElevated,
  },
  backButtonText: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  title: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  statsChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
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
    gap: 16,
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
    letterSpacing: 1.2,
    marginBottom: 2,
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  diagLabel: {
    color: COLORS.textSecondary,
    fontSize: 13,
  },
  diagValue: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
  },
  diagMono: {
    fontFamily: MONO_FONT,
    fontSize: 11,
  },
  secondaryButton: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryButtonText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  dangerButton: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  dangerButtonText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: '700',
  },
  footnote: {
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  inlineCode: {
    fontFamily: MONO_FONT,
    color: COLORS.textSecondary,
  },
});

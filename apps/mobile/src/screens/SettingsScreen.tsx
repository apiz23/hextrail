import type { ReactNode } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '../components/ScreenHeader.js';
import { Button, Card } from '../components/ui.js';
import type { PairedCredentials } from '../lib/storage.js';
import { deriveConnectionPill, type WsControllerState } from '../lib/ws-controller.js';
import { COLORS, CONTENT_MAX_WIDTH, FONTS, TYPE } from '../theme.js';

export interface SettingsScreenProps {
  credentials: PairedCredentials | null;
  wsState: WsControllerState;
  onReconnect: () => void;
  onRepair: () => void;
  onRevokeLocal: () => Promise<void> | void;
}

/** Short values sit beside their label; `stacked` gives identifiers a full line. */
function DetailRow({
  label,
  value,
  stacked = false,
}: {
  label: string;
  value: string;
  stacked?: boolean;
}) {
  return (
    <View style={[styles.row, stacked && styles.rowStacked]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={stacked ? styles.rowValueMono : styles.rowValue} selectable>
        {value}
      </Text>
    </View>
  );
}

function DetailList({ children }: { children: ReactNode }) {
  return <View style={styles.list}>{children}</View>;
}

export function SettingsScreen({
  credentials,
  wsState,
  onReconnect,
  onRepair,
  onRevokeLocal,
}: SettingsScreenProps) {
  const confirmRevoke = () => {
    Alert.alert(
      'Revoke Local Device?',
      'This deletes all stored tokens and your Ed25519 device key from this phone and closes the WebSocket connection.',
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

  const hostName = wsState.hostName ?? credentials?.hostName ?? '—';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScreenHeader
        title="Settings"
        hostName={hostName}
        pill={deriveConnectionPill(wsState)}
      />

      <ScrollView contentContainerStyle={styles.content}>
        <Card
          title="Monitor mode"
          description="Read-only monitor (view-only, no remote control)"
        >
          <Text style={[TYPE.body, styles.note]}>
            Shows token usage and estimated cost from your computer.
          </Text>
        </Card>

        <Card title="Connection">
          <DetailList>
            <DetailRow label="Host name" value={hostName} />
            <DetailRow
              label="Transport"
              value={
                wsState.transport === 'lan'
                  ? 'LAN (RFC1918)'
                  : wsState.transport === 'tailscale'
                    ? 'Tailscale WireGuard'
                    : '—'
              }
            />
            <DetailRow label="WebSocket state" value={wsState.connectionStatus} />
            <DetailRow
              label="Probe latency"
              value={wsState.latencyMs !== null ? `${wsState.latencyMs} ms` : '—'}
            />
            <DetailRow label="Reconnect attempts" value={String(wsState.reconnectAttempt)} />
            <DetailRow label="Global cursor" value={String(wsState.globalCursor)} />
            <DetailRow
              label="Active endpoint"
              value={wsState.endpointUrl ?? credentials?.tsUrl ?? '—'}
              stacked
            />
            {wsState.lastError ? (
              <DetailRow label="Last error" value={wsState.lastError} stacked />
            ) : null}
          </DetailList>
          <Button
            label="Reconnect WebSocket"
            icon="refresh-cw"
            variant="outline"
            onPress={onReconnect}
          />
        </Card>

        {Platform.OS === 'android' ? (
          <Card title="Widgets">
            <Text style={[TYPE.body, styles.note]}>
              Widgets update only on the same Wi-Fi as the host. Elsewhere they show the last saved
              numbers. Saved data stays on this phone and is erased when you revoke the device.
            </Text>
          </Card>
        ) : null}

        <Card title="Security and TLS pinning">
          <DetailList>
            <DetailRow label="Device name" value={credentials?.deviceName ?? '—'} />
            <DetailRow
              label="Paired at"
              value={credentials ? new Date(credentials.pairedAt).toLocaleString() : '—'}
            />
            <DetailRow label="Auth binding" value="Bearer + Ed25519 DPoP" />
            <DetailRow
              label="TLS SPKI pin"
              value={wsState.spkiFp ?? credentials?.spkiFp ?? '—'}
              stacked
            />
            <DetailRow label="Device ID" value={credentials?.deviceId ?? '—'} stacked />
          </DetailList>
        </Card>

        <Card title="Device">
          <View style={styles.actions}>
            <Button
              label="Re-pair with New QR Code"
              icon="qr-code"
              variant="outline"
              onPress={onRepair}
            />
            <Button
              label="Revoke Device & Clear Keys"
              icon="trash"
              variant="destructive"
              onPress={confirmRevoke}
              accessibilityLabel="Revoke Local Device and Clear Keys"
            />
          </View>
          <Text style={[TYPE.body, styles.note]}>
            A host accepts one phone. Pairing another phone revokes this one.
          </Text>
          <Text style={[TYPE.body, styles.note]}>
            To revoke remotely from your host machine, run{' '}
            <Text style={styles.code} selectable>
              agentd devices revoke {credentials?.deviceId ?? '<id>'}
            </Text>
            . Active sockets close within 1 second (code 1008).
          </Text>
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 12,
  },
  note: {
    color: COLORS.mutedForeground,
  },
  list: {
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 16,
  },
  rowStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 2,
  },
  rowLabel: {
    color: COLORS.mutedForeground,
    fontFamily: FONTS.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  rowValue: {
    ...StyleSheet.flatten(TYPE.label),
    flexShrink: 1,
    minWidth: 0,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  rowValueMono: {
    ...StyleSheet.flatten(TYPE.mono),
  },
  actions: {
    gap: 8,
  },
  code: {
    color: COLORS.foreground,
    fontFamily: FONTS.mono,
    fontSize: 13,
  },
});

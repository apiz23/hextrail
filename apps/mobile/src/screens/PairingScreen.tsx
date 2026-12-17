import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { SafeAreaView } from 'react-native-safe-area-context';
import { generateDeviceKeyPair } from '../lib/dpop.js';
import {
  exchangePairingToken,
  PairingClientError,
  pollUntilPaired,
} from '../lib/pairing-client.js';
import { parsePairingUri, type PairingPayload } from '../lib/pairing-uri.js';
import { probeDaemonEndpoints, ProbeError, type ProbeResult } from '../lib/probe.js';
import type { PairedCredentials } from '../lib/storage.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface PairingScreenProps {
  onPaired: (credentials: PairedCredentials, probe: ProbeResult) => Promise<void> | void;
  onCancel?: () => void;
  notice?: string | null;
}

type PairingPhase =
  | { stage: 'idle' }
  | { stage: 'probing'; payload: PairingPayload }
  | {
      stage: 'awaiting_sas';
      sasCode: string;
      requestId: string;
      expiresAt: number;
      probe: ProbeResult;
    }
  | { stage: 'error'; message: string };

export function PairingScreen({ onPaired, onCancel, notice }: PairingScreenProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [scannerOpen, setScannerOpen] = useState(false);
  const [manualUri, setManualUri] = useState('');
  const [deviceName, setDeviceName] = useState(
    Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android' : 'Mobile Device',
  );
  const [phase, setPhase] = useState<PairingPhase>({ stage: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const scanLockedRef = useRef(false);

  const cancelInFlight = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    scanLockedRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cancelInFlight();
    };
  }, [cancelInFlight]);

  const startPairing = useCallback(
    async (rawUri: string) => {
      cancelInFlight();
      const trimmed = rawUri.trim();
      let payload: PairingPayload;
      try {
        payload = parsePairingUri(trimmed);
      } catch (err) {
        setPhase({
          stage: 'error',
          message: err instanceof Error ? err.message : 'Invalid pairing URI',
        });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setScannerOpen(false);
      setPhase({ stage: 'probing', payload });

      try {
        const probe = await probeDaemonEndpoints({
          tsUrl: payload.tsUrl,
          lanUrl: payload.lanUrl,
          expectedSpkiFp: payload.spkiFp,
        });
        if (controller.signal.aborted) return;

        const keyPair = generateDeviceKeyPair();
        const safeName = deviceName.trim().slice(0, 64) || 'Mobile Companion';

        const exchange = await exchangePairingToken({
          baseUrl: probe.url,
          pairToken: payload.pairToken,
          deviceName: safeName,
          devicePubKey: keyPair.publicKey,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        setPhase({
          stage: 'awaiting_sas',
          sasCode: exchange.sasCode,
          requestId: exchange.requestId,
          expiresAt: exchange.expiresAt,
          probe,
        });

        const pollResult = await pollUntilPaired({
          baseUrl: probe.url,
          requestId: exchange.requestId,
          pairToken: payload.pairToken,
          expiresAt: exchange.expiresAt,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (pollResult.status === 'approved') {
          const credentials: PairedCredentials = {
            deviceId: pollResult.deviceId,
            deviceName: safeName,
            bearerToken: pollResult.bearerToken,
            widgetToken: pollResult.widgetToken,
            hostName: pollResult.hostName,
            tsUrl: payload.tsUrl,
            ...(payload.lanUrl ? { lanUrl: payload.lanUrl } : {}),
            spkiFp: payload.spkiFp,
            privateKeyJwk: keyPair.privateKeyJwk,
            pairedAt: Date.now(),
          };
          await onPaired(credentials, probe);
          return;
        }

        if (pollResult.status === 'rejected') {
          setPhase({
            stage: 'error',
            message: 'Pairing was rejected on the host machine.',
          });
          return;
        }

        setPhase({
          stage: 'error',
          message: 'Pairing session expired. Run `agentd pair` on your host to try again.',
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof ProbeError || err instanceof PairingClientError) {
          setPhase({ stage: 'error', message: err.message });
        } else {
          setPhase({
            stage: 'error',
            message: err instanceof Error ? err.message : 'Unexpected pairing failure',
          });
        }
      }
    },
    [cancelInFlight, deviceName, onPaired],
  );

  const handleBarcodeScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (scanLockedRef.current) return;
      if (typeof result.data === 'string' && result.data.startsWith('t3pair://')) {
        scanLockedRef.current = true;
        setManualUri(result.data);
        void startPairing(result.data);
      }
    },
    [startPairing],
  );

  const handleOpenScanner = useCallback(async () => {
    if (!permission?.granted) {
      const next = await requestPermission();
      if (!next.granted) {
        setPhase({
          stage: 'error',
          message: 'Camera permission denied. Paste the pairing URI manually below.',
        });
        return;
      }
    }
    scanLockedRef.current = false;
    setScannerOpen(true);
  }, [permission?.granted, requestPermission]);

  const handleReset = useCallback(() => {
    cancelInFlight();
    setPhase({ stage: 'idle' });
  }, [cancelInFlight]);

  const connectDisabled = phase.stage === 'probing' || manualUri.trim().length === 0;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={styles.headerBlock}>
            <View style={styles.headerRow}>
              <View style={styles.headerTitleCol}>
                <Text style={styles.eyebrow}>HEXTRAIL READ-ONLY MONITOR</Text>
                <Text style={styles.title}>Pair Host Daemon</Text>
              </View>
              {onCancel ? (
                <Pressable
                  onPress={onCancel}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel pairing"
                  style={({ pressed }) => [
                    styles.ghostButton,
                    pressed && styles.secondaryButtonPressed,
                  ]}
                >
                  <Text style={styles.ghostButtonText}>Cancel</Text>
                </Pressable>
              ) : null}
            </View>

            <Text style={styles.subtitle}>
              Run <Text style={styles.inlineCode}>agentd pair</Text> on your host machine, then scan
              the QR code or paste the <Text style={styles.inlineCode}>t3pair://v1</Text> URI to pair
              this view-only monitor (no remote control).
            </Text>
          </View>

          {notice ? (
            <View style={styles.noticeBanner}>
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          {phase.stage === 'awaiting_sas' ? (
            <View style={styles.card}>
              <Text style={styles.cardLabel}>CONFIRM CODE ON HOST</Text>
              <Text style={styles.sasCode}>{phase.sasCode.split('').join(' ')}</Text>
              <Text style={styles.sasHint}>
                Verify this 4-digit code matches the host terminal, then run{' '}
                <Text style={styles.inlineCode}>agentd pair approve {phase.requestId}</Text>.
              </Text>

              <View style={styles.metaRow}>
                <Text style={styles.metaKey}>Transport</Text>
                <Text style={styles.metaVal}>
                  {phase.probe.kind === 'lan' ? 'LAN' : 'Tailscale'} ({phase.probe.latencyMs} ms)
                </Text>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaKey}>TLS Pin</Text>
                <Text style={styles.metaMono} numberOfLines={1} ellipsizeMode="middle">
                  {phase.probe.expectedSpkiFp}
                </Text>
              </View>

              <View style={styles.pollingRow}>
                <ActivityIndicator size="small" color={COLORS.accent} />
                <Text style={styles.pollingText}>Waiting for host confirmation…</Text>
              </View>

              <Pressable
                onPress={handleReset}
                accessibilityRole="button"
                accessibilityLabel="Cancel Pairing"
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && styles.secondaryButtonPressed,
                ]}
              >
                <Text style={styles.secondaryButtonText}>Cancel Pairing</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <View style={styles.card}>
                <Text style={styles.cardLabel}>QR SCANNER</Text>
                {scannerOpen ? (
                  <View style={styles.scannerBox}>
                    <CameraView
                      style={styles.camera}
                      facing="back"
                      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                      onBarcodeScanned={handleBarcodeScanned}
                    />
                    <Pressable
                      onPress={() => setScannerOpen(false)}
                      accessibilityRole="button"
                      accessibilityLabel="Close Camera"
                      style={({ pressed }) => [
                        styles.closeScannerButton,
                        pressed && styles.secondaryButtonPressed,
                      ]}
                    >
                      <Text style={styles.closeScannerText}>Close Camera</Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => void handleOpenScanner()}
                    accessibilityRole="button"
                    accessibilityLabel="Scan Pairing QR Code"
                    style={({ pressed }) => [
                      styles.primaryButton,
                      pressed && styles.primaryButtonPressed,
                    ]}
                  >
                    <Text style={styles.primaryButtonText}>Scan Pairing QR Code</Text>
                  </Pressable>
                )}
              </View>

              <View style={styles.card}>
                <Text style={styles.cardLabel}>MANUAL URI FALLBACK</Text>

                <Text style={styles.inputLabel}>Device Name</Text>
                <TextInput
                  style={styles.input}
                  value={deviceName}
                  onChangeText={setDeviceName}
                  placeholder="My Phone"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={64}
                  autoCapitalize="words"
                />

                <Text style={styles.inputLabel}>Pairing URI</Text>
                <TextInput
                  style={[styles.input, styles.uriInput]}
                  value={manualUri}
                  onChangeText={setManualUri}
                  placeholder="t3pair://v1?ts=https://...&fp=sha256:...&tok=..."
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline
                />

                <Pressable
                  onPress={() => void startPairing(manualUri)}
                  disabled={connectDisabled}
                  accessibilityRole="button"
                  accessibilityLabel={
                    phase.stage === 'probing' ? 'Probing Tailscale and LAN' : 'Connect and Pair'
                  }
                  accessibilityState={{ disabled: connectDisabled, busy: phase.stage === 'probing' }}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    connectDisabled && styles.buttonDisabled,
                    pressed && !connectDisabled && styles.primaryButtonPressed,
                  ]}
                >
                  {phase.stage === 'probing' ? (
                    <View style={styles.inlineRow}>
                      <ActivityIndicator size="small" color={COLORS.textPrimary} />
                      <Text style={styles.buttonDisabledText}>Probing Tailscale & LAN…</Text>
                    </View>
                  ) : (
                    <Text
                      style={
                        connectDisabled ? styles.buttonDisabledText : styles.primaryButtonText
                      }
                    >
                      Connect & Pair
                    </Text>
                  )}
                </Pressable>
              </View>
            </>
          )}

          {phase.stage === 'error' ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorTitle}>Pairing failed</Text>
              <Text style={styles.errorText}>{phase.message}</Text>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 32,
    gap: 16,
  },
  headerBlock: {
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  eyebrow: {
    color: COLORS.accentText,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 4,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 26,
    fontWeight: '700',
  },
  subtitle: {
    color: COLORS.textSecondary,
    fontSize: 14,
    lineHeight: 21,
  },
  inlineCode: {
    fontFamily: MONO_FONT,
    color: COLORS.textPrimary,
    fontSize: 13,
  },
  noticeBanner: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
  },
  noticeText: {
    color: COLORS.warningText,
    fontSize: 13,
    lineHeight: 19,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  cardLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  scannerBox: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: '#000',
  },
  camera: {
    width: '100%',
    height: 260,
  },
  closeScannerButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceElevated,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingVertical: 12,
  },
  closeScannerText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  inputLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    minHeight: 46,
    backgroundColor: COLORS.bg,
    borderColor: COLORS.borderStrong,
    borderWidth: 1,
    borderRadius: 10,
    color: COLORS.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  uriInput: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    minHeight: 84,
    textAlignVertical: 'top',
  },
  primaryButton: {
    minHeight: 48,
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: {
    backgroundColor: COLORS.primaryPressed,
  },
  buttonDisabled: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  primaryButtonText: {
    color: COLORS.primaryText,
    fontSize: 15,
    fontWeight: '700',
  },
  buttonDisabledText: {
    color: COLORS.textMuted,
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryButton: {
    minHeight: 48,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.borderStrong,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonPressed: {
    backgroundColor: COLORS.surfaceHover,
  },
  secondaryButtonText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  ghostButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  ghostButtonText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sasCode: {
    color: COLORS.textPrimary,
    fontFamily: MONO_FONT,
    fontSize: 40,
    fontWeight: '800',
    letterSpacing: 6,
    textAlign: 'center',
    paddingVertical: 14,
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  sasHint: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  metaKey: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  metaVal: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  metaMono: {
    color: COLORS.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 12,
    flex: 1,
    textAlign: 'right',
  },
  pollingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  pollingText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: '600',
  },
  errorBanner: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 4,
  },
  errorTitle: {
    color: COLORS.dangerText,
    fontSize: 13,
    fontWeight: '700',
  },
  errorText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    lineHeight: 19,
  },
});

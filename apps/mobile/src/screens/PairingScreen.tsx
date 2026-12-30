import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon.js';
import { Banner, Button, Card } from '../components/ui.js';
import { generateDeviceKeyPair } from '../lib/dpop.js';
import {
  exchangePairingToken,
  PairingClientError,
  pollUntilPaired,
} from '../lib/pairing-client.js';
import { parsePairingUri, type PairingPayload } from '../lib/pairing-uri.js';
import { getDaemonTransport } from '../lib/pinned-transport.js';
import { probeDaemonEndpoints, ProbeError, type ProbeResult } from '../lib/probe.js';
import type { PairedCredentials } from '../lib/storage.js';
import { COLORS, CONTENT_MAX_WIDTH, FONTS, RADIUS, TOUCH_TARGET, TYPE } from '../theme.js';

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
  const scrollRef = useRef<ScrollViewInstance>(null);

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

  // Errors and the confirmation code render at the top, so bring them into view.
  useEffect(() => {
    if (phase.stage === 'error' || phase.stage === 'awaiting_sas') {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  }, [phase.stage]);

  const startPairing = useCallback(
    async (rawUri: string) => {
      cancelInFlight();
      Keyboard.dismiss();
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

      const transport = getDaemonTransport();
      const fetchImpl = transport.fetchFor(payload.spkiFp);
      try {
        const probe = await probeDaemonEndpoints({
          tsUrl: payload.tsUrl,
          lanUrl: payload.lanUrl,
          expectedSpkiFp: payload.spkiFp,
          probeFn: transport.probeFn,
          requireVerifiedSpki: transport.pinned,
        });
        if (controller.signal.aborted) return;

        const keyPair = generateDeviceKeyPair();
        const safeName = deviceName.trim().slice(0, 64) || 'Mobile Companion';

        const exchange = await exchangePairingToken({
          baseUrl: probe.url,
          pairToken: payload.pairToken,
          deviceName: safeName,
          devicePubKey: keyPair.publicKey,
          fetchImpl,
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
          fetchImpl,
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

  const probing = phase.stage === 'probing';
  // One primary action at a time: scanning, until a URI has been entered.
  const hasUri = manualUri.trim().length > 0;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.brandRow}>
            <View style={styles.brandMark}>
              <Icon name="hexagon" size={18} color={COLORS.primaryForeground} />
            </View>
            <Text style={styles.brandName}>hextrail</Text>
            {onCancel ? (
              <Button
                label="Cancel"
                variant="outline"
                onPress={onCancel}
                accessibilityLabel="Cancel pairing"
              />
            ) : null}
          </View>

          <View style={styles.intro}>
            <Text style={TYPE.title} accessibilityRole="header">
              Pair Host Daemon
            </Text>
            <Text style={[TYPE.body, styles.muted]}>
              Run <Text style={styles.code}>agentd pair</Text> on your host machine, then scan the QR
              code or paste the <Text style={styles.code}>t3pair://v1</Text> URI to pair this
              view-only monitor (no remote control).
            </Text>
          </View>

          {phase.stage === 'error' ? (
            <Banner tone="destructive" title="Pairing failed" body={phase.message} />
          ) : notice ? (
            <Banner tone="warning" body={notice} />
          ) : null}

          {phase.stage === 'awaiting_sas' ? (
            <Card title="Confirm code on host">
              <Text
                style={styles.sasCode}
                accessibilityLabel={`Confirmation code ${phase.sasCode.split('').join(' ')}`}
              >
                {phase.sasCode}
              </Text>
              <Text style={[TYPE.body, styles.muted]}>
                Verify this 4-digit code matches the host terminal, then run{' '}
                <Text style={styles.code} selectable>
                  agentd pair approve {phase.requestId}
                </Text>
                .
              </Text>

              <View style={styles.metaRow}>
                <Text style={[TYPE.body, styles.muted]}>Transport</Text>
                <Text style={TYPE.label}>
                  {phase.probe.kind === 'lan' ? 'LAN' : 'Tailscale'} ({phase.probe.latencyMs} ms)
                </Text>
              </View>
              <View>
                <Text style={[TYPE.body, styles.muted]}>TLS pin</Text>
                <Text style={TYPE.mono} selectable>
                  {phase.probe.expectedSpkiFp}
                </Text>
              </View>

              <View style={styles.pollingRow} accessibilityLiveRegion="polite">
                <ActivityIndicator size="small" color={COLORS.foreground} />
                <Text style={TYPE.label}>Waiting for host confirmation…</Text>
              </View>

              <Button label="Cancel Pairing" variant="outline" onPress={handleReset} />
            </Card>
          ) : (
            <>
              {scannerOpen ? (
                <Card title="Scan QR code">
                  <View style={styles.scannerBox}>
                    <CameraView
                      style={styles.camera}
                      facing="back"
                      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                      onBarcodeScanned={handleBarcodeScanned}
                    />
                  </View>
                  <Button
                    label="Close Camera"
                    variant="outline"
                    onPress={() => setScannerOpen(false)}
                  />
                </Card>
              ) : (
                <Button
                  label="Scan Pairing QR Code"
                  icon="qr-code"
                  variant={hasUri ? 'outline' : 'primary'}
                  onPress={() => void handleOpenScanner()}
                  disabled={probing}
                />
              )}

              <Card title="Pair with a URI">
                <View style={styles.field}>
                  <Text style={TYPE.label}>Device name</Text>
                  <TextInput
                    style={styles.input}
                    value={deviceName}
                    onChangeText={setDeviceName}
                    accessibilityLabel="Device name"
                    placeholder="My Phone"
                    placeholderTextColor={COLORS.mutedForeground}
                    selectionColor={COLORS.controlBorder}
                    cursorColor={COLORS.foreground}
                    maxLength={64}
                    autoCapitalize="words"
                  />
                </View>

                <View style={styles.field}>
                  <Text style={TYPE.label}>Pairing URI</Text>
                  <TextInput
                    style={[styles.input, styles.uriInput]}
                    value={manualUri}
                    onChangeText={setManualUri}
                    accessibilityLabel="Pairing URI"
                    placeholder="t3pair://v1?ts=https://...&fp=sha256:...&tok=..."
                    placeholderTextColor={COLORS.mutedForeground}
                    selectionColor={COLORS.controlBorder}
                    cursorColor={COLORS.foreground}
                    autoCapitalize="none"
                    autoCorrect={false}
                    multiline
                  />
                </View>

                <Button
                  label={probing ? 'Probing Tailscale & LAN…' : 'Connect & Pair'}
                  icon="link"
                  variant={hasUri ? 'primary' : 'outline'}
                  onPress={() => void startPairing(manualUri)}
                  disabled={!hasUri}
                  busy={probing}
                  accessibilityLabel={probing ? 'Probing Tailscale and LAN' : 'Connect and Pair'}
                />
              </Card>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flex: {
    flex: 1,
  },
  content: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
    gap: 16,
  },
  brandRow: {
    minHeight: TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandMark: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primary,
  },
  brandName: {
    flex: 1,
    color: COLORS.foreground,
    fontFamily: FONTS.semibold,
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.3,
  },
  intro: {
    gap: 6,
    marginBottom: 4,
  },
  muted: {
    color: COLORS.mutedForeground,
  },
  code: {
    color: COLORS.foreground,
    fontFamily: FONTS.mono,
    fontSize: 13,
  },
  scannerBox: {
    borderRadius: RADIUS.md,
    overflow: 'hidden',
    backgroundColor: COLORS.background,
  },
  camera: {
    width: '100%',
    height: 280,
  },
  field: {
    gap: 6,
  },
  input: {
    minHeight: TOUCH_TARGET,
    backgroundColor: COLORS.muted,
    borderColor: COLORS.controlBorder,
    borderWidth: 1,
    borderRadius: RADIUS.md,
    color: COLORS.foreground,
    fontFamily: FONTS.regular,
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  uriInput: {
    fontFamily: FONTS.mono,
    fontSize: 13,
    minHeight: 88,
    textAlignVertical: 'top',
  },
  sasCode: {
    color: COLORS.foreground,
    fontFamily: FONTS.monoMedium,
    fontSize: 44,
    lineHeight: 56,
    letterSpacing: 12,
    textAlign: 'center',
    paddingVertical: 12,
    paddingLeft: 12,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.muted,
    overflow: 'hidden',
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 12,
  },
  pollingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
});

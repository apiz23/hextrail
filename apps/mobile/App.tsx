import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Linking, StyleSheet, Text, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { safeParseSummaryResponse } from '@hextrail/protocol';
import { parseAppLink } from './src/lib/app-link.js';
import { createDpopHeader } from './src/lib/dpop.js';
import { getDaemonTransport } from './src/lib/pinned-transport.js';
import { probeDaemonEndpoints, type ProbeResult } from './src/lib/probe.js';
import { CredentialStore, type PairedCredentials } from './src/lib/storage.js';
import { createWidgetBridge, type WidgetBridge } from './src/lib/widget-bridge.js';
import {
  WsController,
  type WsControllerState,
} from './src/lib/ws-controller.js';
import { BottomNav, type BottomNavTab } from './src/components/BottomNav.js';
import { PairingScreen } from './src/screens/PairingScreen.js';
import { SettingsScreen } from './src/screens/SettingsScreen.js';
import { StatsScreen } from './src/screens/StatsScreen.js';
import { COLORS, FONTS } from './src/theme.js';

// Bundled with the app, so no font is ever fetched over the network.
const FONT_ASSETS = {
  [FONTS.heading]: require('./assets/fonts/SpaceGrotesk_600SemiBold.ttf'),
  [FONTS.regular]: require('./assets/fonts/Inter_400Regular.ttf'),
  [FONTS.medium]: require('./assets/fonts/Inter_500Medium.ttf'),
  [FONTS.semibold]: require('./assets/fonts/Inter_600SemiBold.ttf'),
  [FONTS.mono]: require('./assets/fonts/GeistMono_400Regular.ttf'),
  [FONTS.monoMedium]: require('./assets/fonts/GeistMono_500Medium.ttf'),
};

type Route =
  | { name: 'Pairing' }
  | { name: BottomNavTab };

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

export default function App() {
  const credentialStoreRef = useRef<CredentialStore | null>(null);
  if (!credentialStoreRef.current) {
    credentialStoreRef.current = new CredentialStore();
  }

  const widgetBridgeRef = useRef<WidgetBridge | null>(null);
  if (!widgetBridgeRef.current) {
    widgetBridgeRef.current = createWidgetBridge();
  }

  const initialLinkHandledRef = useRef(false);

  const [fontsLoaded, fontError] = useFonts(FONT_ASSETS);
  const [booting, setBooting] = useState(true);
  const [credentials, setCredentials] = useState<PairedCredentials | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'Pairing' });
  const [notice, setNotice] = useState<string | null>(null);
  const [statsRefreshKey, setStatsRefreshKey] = useState(0);

  const wsRef = useRef<WsController | null>(null);
  if (!wsRef.current) {
    wsRef.current = new WsController({
      wsFactory: getDaemonTransport().wsFactory,
      onRevoked: (reason) => {
        void widgetBridgeRef.current?.clear();
        void credentialStoreRef.current?.clear();
        setCredentials(null);
        setNotice(`Device was revoked by the host (${reason}). Scan a new QR code to re-pair.`);
        setRoute({ name: 'Pairing' });
      },
    });
  }

  const [wsState, setWsState] = useState<WsControllerState>(() => wsRef.current!.getState());

  useEffect(() => {
    const controller = wsRef.current!;
    const unsubscribe = controller.subscribe((next) => {
      setWsState(next);
    });
    return () => {
      unsubscribe();
      controller.disconnect();
    };
  }, []);

  const hydrateFromHost = useCallback(async (creds: PairedCredentials, baseUrl: string) => {
    const controller = wsRef.current!;
    const cleanBase = normalizeBaseUrl(baseUrl);
    const daemonFetch = getDaemonTransport().fetchFor(creds.spkiFp);

    try {
      const summaryDpop = createDpopHeader({
        method: 'GET',
        path: '/api/summary',
        accessToken: creds.widgetToken,
        privateKey: creds.privateKeyJwk,
      });
      const summaryRes = await daemonFetch(`${cleanBase}/api/summary`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.widgetToken}`,
          DPoP: summaryDpop,
          Accept: 'application/json',
        },
      });
      if (summaryRes.ok) {
        const json: unknown = await summaryRes.json();
        const parsed = safeParseSummaryResponse(json);
        if (parsed.ok) {
          controller.hydrateFromSummary(parsed.data);
        }
      }
    } catch {
      // Summary hydration is best-effort
    }
  }, []);

  const connectWithCredentials = useCallback(
    async (creds: PairedCredentials, precomputedProbe?: ProbeResult) => {
      const controller = wsRef.current!;
      let chosenUrl = creds.tsUrl;
      let chosenTransport: 'tailscale' | 'lan' = 'tailscale';
      let latencyMs: number | undefined;

      if (precomputedProbe) {
        chosenUrl = precomputedProbe.url;
        chosenTransport = precomputedProbe.kind;
        latencyMs = precomputedProbe.latencyMs;
      } else {
        try {
          const probe = await probeDaemonEndpoints({
            tsUrl: creds.tsUrl,
            lanUrl: creds.lanUrl,
            expectedSpkiFp: creds.spkiFp,
            probeFn: getDaemonTransport().probeFn,
            requireVerifiedSpki: getDaemonTransport().pinned,
          });
          chosenUrl = probe.url;
          chosenTransport = probe.kind;
          latencyMs = probe.latencyMs;
        } catch {
          // Fall back to Tailscale URL so WS controller handles reconnect/Host Asleep state
          chosenUrl = creds.tsUrl;
          chosenTransport = 'tailscale';
        }
      }

      controller.connect({
        baseUrl: chosenUrl,
        transport: chosenTransport,
        spkiFp: creds.spkiFp,
        hostName: creds.hostName,
        deviceId: creds.deviceId,
        bearerToken: creds.bearerToken,
        privateKey: creds.privateKeyJwk,
        latencyMs,
      });

      void hydrateFromHost(creds, chosenUrl);
    },
    [hydrateFromHost],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await credentialStoreRef.current!.load();
      if (cancelled) return;
      if (loaded) {
        setCredentials(loaded);
        setRoute({ name: 'Stats' });
        setBooting(false);
        void widgetBridgeRef.current?.syncFromCredentials(loaded);
        void connectWithCredentials(loaded);
      } else {
        setRoute({ name: 'Pairing' });
        setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectWithCredentials]);

  const handlePaired = useCallback(
    async (nextCreds: PairedCredentials, probe: ProbeResult) => {
      await credentialStoreRef.current!.save(nextCreds);
      await widgetBridgeRef.current!.syncFromCredentials(nextCreds);
      wsRef.current!.reset();
      setCredentials(nextCreds);
      setNotice(null);
      setRoute({ name: 'Stats' });
      await connectWithCredentials(nextCreds, probe);
    },
    [connectWithCredentials],
  );

  const handleReconnect = useCallback(() => {
    if (!credentials) return;
    wsRef.current!.reconnectNow();
    setStatsRefreshKey((k) => k + 1);
    void widgetBridgeRef.current?.reload();
    if (wsState.endpointUrl) {
      void hydrateFromHost(credentials, wsState.endpointUrl);
    }
  }, [credentials, hydrateFromHost, wsState.endpointUrl]);

  const handleRevokeLocal = useCallback(async () => {
    wsRef.current!.reset();
    await widgetBridgeRef.current!.clear();
    await credentialStoreRef.current!.clear();
    setCredentials(null);
    setNotice('Local credentials and device key cleared.');
    setRoute({ name: 'Pairing' });
  }, []);

  const handleSelectTab = useCallback((tab: BottomNavTab) => {
    setRoute({ name: tab });
  }, []);

  // Android system Back walks up the route tree and leaves the app from Stats.
  const hasCredentials = credentials !== null;
  useEffect(() => {
    const parent: Route | null =
      route.name === 'Settings' || (route.name === 'Pairing' && hasCredentials)
        ? { name: 'Stats' }
        : null;
    if (!parent) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setRoute(parent);
      return true;
    });
    return () => subscription.remove();
  }, [route.name, hasCredentials]);

  // Widget taps open a read-only screen, but only once a phone is paired.
  useEffect(() => {
    if (!hasCredentials) return;
    let cancelled = false;
    const open = (url: string | null | undefined) => {
      const link = parseAppLink(url);
      if (link && !cancelled) setRoute(link);
    };
    if (!initialLinkHandledRef.current) {
      initialLinkHandledRef.current = true;
      void Linking.getInitialURL().then(open, () => undefined);
    }
    const subscription = Linking.addEventListener('url', ({ url }) => open(url));
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [hasCredentials]);

  if (booting || (!fontsLoaded && !fontError)) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <View style={styles.bootContainer}>
          <ActivityIndicator size="large" color={COLORS.foreground} />
          <Text style={styles.bootText}>Loading Hextrail…</Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {route.name === 'Pairing' ? (
        <PairingScreen
          onPaired={handlePaired}
          onCancel={credentials ? () => setRoute({ name: 'Stats' }) : undefined}
          notice={notice}
        />
      ) : (
        <View style={styles.appShell}>
          <View style={styles.screenArea}>
            {route.name === 'Stats' ? (
              <StatsScreen
                credentials={credentials}
                baseUrl={wsState.endpointUrl ?? credentials?.tsUrl ?? ''}
                wsState={wsState}
                refreshKey={statsRefreshKey}
                onReconnect={handleReconnect}
              />
            ) : (
              <SettingsScreen
                credentials={credentials}
                wsState={wsState}
                onReconnect={handleReconnect}
                onRepair={() => setRoute({ name: 'Pairing' })}
                onRevokeLocal={handleRevokeLocal}
              />
            )}
          </View>
          <BottomNav activeTab={route.name} onSelectTab={handleSelectTab} />
        </View>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  appShell: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  screenArea: {
    flex: 1,
  },
  bootContainer: {
    flex: 1,
    backgroundColor: COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  bootText: {
    color: COLORS.mutedForeground,
    fontSize: 14,
  },
});

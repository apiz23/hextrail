import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  safeParseSummaryResponse,
  type ThreadRow,
} from '@hextrail/protocol';
import { createDpopHeader } from './src/lib/dpop.js';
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
import { ThreadDetailScreen } from './src/screens/ThreadDetailScreen.js';
import { ThreadsScreen } from './src/screens/ThreadsScreen.js';
import { COLORS } from './src/theme.js';

type Route =
  | { name: 'Pairing' }
  | { name: 'Stats' }
  | { name: 'Threads' }
  | { name: 'ThreadDetail'; threadId: string }
  | { name: 'Settings'; returnTo?: 'Stats' | 'Threads' };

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

  const [booting, setBooting] = useState(true);
  const [credentials, setCredentials] = useState<PairedCredentials | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'Pairing' });
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [statsRefreshKey, setStatsRefreshKey] = useState(0);

  const wsRef = useRef<WsController | null>(null);
  if (!wsRef.current) {
    wsRef.current = new WsController({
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

    try {
      const summaryDpop = createDpopHeader({
        method: 'GET',
        path: '/api/summary',
        accessToken: creds.widgetToken,
        privateKey: creds.privateKeyJwk,
      });
      const summaryRes = await fetch(`${cleanBase}/api/summary`, {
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
      // Summary hydration is best-effort; WS replay_batch is authoritative
    }

    try {
      const dpop = createDpopHeader({
        method: 'GET',
        path: '/api/threads',
        accessToken: creds.bearerToken,
        privateKey: creds.privateKeyJwk,
      });
      const threadsRes = await fetch(`${cleanBase}/api/threads`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.bearerToken}`,
          DPoP: dpop,
          Accept: 'application/json',
        },
      });
      if (threadsRes.ok) {
        const json = (await threadsRes.json()) as { threads?: ThreadRow[] };
        if (Array.isArray(json.threads)) {
          controller.hydrateThreads(json.threads);
        }
      }
    } catch {
      // Best-effort metadata hydration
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

  const handleRefresh = useCallback(() => {
    if (!credentials) return;
    setRefreshing(true);
    setStatsRefreshKey((k) => k + 1);
    void widgetBridgeRef.current?.reload();
    void connectWithCredentials(credentials).finally(() => {
      setRefreshing(false);
    });
  }, [connectWithCredentials, credentials]);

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
    if (tab === 'Stats') {
      setRoute({ name: 'Stats' });
    } else if (tab === 'Threads') {
      setRoute({ name: 'Threads' });
    } else {
      setRoute({ name: 'Settings' });
    }
  }, []);

  if (booting) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <View style={styles.bootContainer}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.bootText}>Loading Hextrail…</Text>
        </View>
      </SafeAreaProvider>
    );
  }

  const isTabRoute =
    route.name === 'Stats' || route.name === 'Threads' || route.name === 'Settings';

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {route.name === 'Pairing' ? (
        <PairingScreen
          onPaired={handlePaired}
          onCancel={credentials ? () => setRoute({ name: 'Stats' }) : undefined}
          notice={notice}
        />
      ) : route.name === 'ThreadDetail' ? (
        <ThreadDetailScreen
          thread={wsState.threads.find((t) => t.id === route.threadId) ?? null}
          events={wsState.eventsByThread[route.threadId] ?? []}
          pendingApprovals={wsState.pendingApprovalsByThread[route.threadId] ?? []}
          connected={wsState.connectionStatus === 'connected'}
          onBack={() => setRoute({ name: 'Threads' })}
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
                onOpenThreads={() => setRoute({ name: 'Threads' })}
                onReconnect={handleReconnect}
              />
            ) : route.name === 'Threads' ? (
              <ThreadsScreen
                state={wsState}
                refreshing={refreshing}
                onRefresh={handleRefresh}
                onReconnect={handleReconnect}
                onSelectThread={(threadId) => setRoute({ name: 'ThreadDetail', threadId })}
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
          {isTabRoute ? (
            <BottomNav
              activeTab={route.name}
              onSelectTab={handleSelectTab}
              waitingApprovalCount={wsState.counts.waitingApproval}
            />
          ) : null}
        </View>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  appShell: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  screenArea: {
    flex: 1,
  },
  bootContainer: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  bootText: {
    color: COLORS.textSecondary,
    fontSize: 14,
  },
});

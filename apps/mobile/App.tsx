import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  safeParseSummaryResponse,
  type ApprovalDecision,
  type ThreadRow,
} from '@hextrail/protocol';
import { createDpopHeader } from './src/lib/dpop.js';
import { probeDaemonEndpoints, type ProbeResult } from './src/lib/probe.js';
import { CredentialStore, type PairedCredentials } from './src/lib/storage.js';
import {
  WsController,
  type PendingApproval,
  type WsControllerState,
} from './src/lib/ws-controller.js';
import { PairingScreen } from './src/screens/PairingScreen.js';
import { SettingsScreen } from './src/screens/SettingsScreen.js';
import { ThreadDetailScreen } from './src/screens/ThreadDetailScreen.js';
import { ThreadsScreen } from './src/screens/ThreadsScreen.js';
import { COLORS } from './src/theme.js';

type Route =
  | { name: 'Pairing' }
  | { name: 'Threads' }
  | { name: 'ThreadDetail'; threadId: string }
  | { name: 'Settings' };

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

export default function App() {
  const credentialStoreRef = useRef<CredentialStore | null>(null);
  if (!credentialStoreRef.current) {
    credentialStoreRef.current = new CredentialStore();
  }

  const [booting, setBooting] = useState(true);
  const [credentials, setCredentials] = useState<PairedCredentials | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'Pairing' });
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const wsRef = useRef<WsController | null>(null);
  if (!wsRef.current) {
    wsRef.current = new WsController({
      onRevoked: (reason) => {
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
      const summaryRes = await fetch(`${cleanBase}/api/summary`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.widgetToken}`,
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
        deviceId: creds.deviceId,
        method: 'GET',
        path: '/api/threads',
        body: '',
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
        setRoute({ name: 'Threads' });
        setBooting(false);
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
      wsRef.current!.reset();
      setCredentials(nextCreds);
      setNotice(null);
      setRoute({ name: 'Threads' });
      await connectWithCredentials(nextCreds, probe);
    },
    [connectWithCredentials],
  );

  const handleRefresh = useCallback(() => {
    if (!credentials) return;
    setRefreshing(true);
    void connectWithCredentials(credentials).finally(() => {
      setRefreshing(false);
    });
  }, [connectWithCredentials, credentials]);

  const handleReconnect = useCallback(() => {
    if (!credentials) return;
    wsRef.current!.reconnectNow();
    if (wsState.endpointUrl) {
      void hydrateFromHost(credentials, wsState.endpointUrl);
    }
  }, [credentials, hydrateFromHost, wsState.endpointUrl]);

  const handleRevokeLocal = useCallback(async () => {
    wsRef.current!.reset();
    await credentialStoreRef.current!.clear();
    setCredentials(null);
    setNotice('Local credentials and device key cleared.');
    setRoute({ name: 'Pairing' });
  }, []);

  const handleSendPrompt = useCallback((threadId: string, text: string) => {
    wsRef.current!.sendPrompt(threadId, text);
  }, []);

  const handleResolveApproval = useCallback(
    (approval: PendingApproval, decision: ApprovalDecision) => {
      wsRef.current!.resolveApproval({
        approvalId: approval.approvalId,
        decision,
        actionHash: approval.actionHash,
      });
    },
    [],
  );

  const handleInterrupt = useCallback((threadId: string) => {
    wsRef.current!.interruptThread(threadId);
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

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {route.name === 'Pairing' ? (
        <PairingScreen
          onPaired={handlePaired}
          onCancel={credentials ? () => setRoute({ name: 'Threads' }) : undefined}
          notice={notice}
        />
      ) : route.name === 'Threads' ? (
        <ThreadsScreen
          state={wsState}
          refreshing={refreshing}
          onRefresh={handleRefresh}
          onReconnect={handleReconnect}
          onSelectThread={(threadId) => setRoute({ name: 'ThreadDetail', threadId })}
          onOpenSettings={() => setRoute({ name: 'Settings' })}
        />
      ) : route.name === 'ThreadDetail' ? (
        <ThreadDetailScreen
          thread={wsState.threads.find((t) => t.id === route.threadId) ?? null}
          events={wsState.eventsByThread[route.threadId] ?? []}
          pendingApprovals={wsState.pendingApprovalsByThread[route.threadId] ?? []}
          connected={wsState.connectionStatus === 'connected'}
          onBack={() => setRoute({ name: 'Threads' })}
          onSendPrompt={(text) => handleSendPrompt(route.threadId, text)}
          onResolveApproval={handleResolveApproval}
          onInterrupt={() => handleInterrupt(route.threadId)}
        />
      ) : (
        <SettingsScreen
          credentials={credentials}
          wsState={wsState}
          onBack={() => setRoute({ name: 'Threads' })}
          onReconnect={handleReconnect}
          onRepair={() => setRoute({ name: 'Pairing' })}
          onRevokeLocal={handleRevokeLocal}
        />
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Provider, StatsResponse, StatsTokenFields } from '@hextrail/protocol';
import { Icon } from '../components/Icon.js';
import { ScreenHeader } from '../components/ScreenHeader.js';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ScreenFooter,
  Segmented,
  toneColor,
  type Tone,
} from '../components/ui.js';
import {
  computeProviderShares,
  fetchStats,
  formatCompactTokens,
  formatPercent,
  formatProviderLabel,
  formatUsd,
  getTopModels,
  getTopTools,
  hasAnyStatsActivity,
  STATS_WINDOWS,
  StatsClientError,
  type StatsWindowDays,
} from '../lib/stats.js';
import { getDaemonTransport } from '../lib/pinned-transport.js';
import type { PairedCredentials } from '../lib/storage.js';
import { deriveConnectionPill, type WsControllerState } from '../lib/ws-controller.js';
import {
  COLORS,
  CONTENT_MAX_WIDTH,
  FONTS,
  PROVIDER_COLORS,
  RADIUS,
  TOKEN_OPACITY,
  TYPE,
} from '../theme.js';

export interface StatsScreenProps {
  credentials: PairedCredentials | null;
  baseUrl: string;
  wsState: WsControllerState;
  refreshKey?: number;
  onReconnect?: () => void;
}

const WINDOW_OPTIONS = STATS_WINDOWS.map((win) => ({
  value: win.days,
  label: win.label,
  accessibilityLabel: `${win.label} stats window`,
}));

/** Token types in stack order, strongest color first. */
const TOKEN_PARTS = [
  { label: 'Cache read', field: 'cacheReadTokens', opacity: TOKEN_OPACITY.cacheRead },
  { label: 'Cache write', field: 'cacheWriteTokens', opacity: TOKEN_OPACITY.cacheWrite },
  { label: 'Output', field: 'outputTokens', opacity: TOKEN_OPACITY.output },
  { label: 'Input', field: 'inputTokens', opacity: TOKEN_OPACITY.input },
] as const satisfies readonly { label: string; field: keyof StatsTokenFields; opacity: number }[];

function ProviderDot({ provider }: { provider: Provider }) {
  return <View style={[styles.providerDot, { backgroundColor: PROVIDER_COLORS[provider] }]} />;
}

function formatShortDay(day: string): string {
  return day.length >= 10 ? day.slice(5) : day;
}

function formatCostSubtext(stats: StatsResponse): string {
  const { reportedCostUsd, estimatedCostUsd } = stats.totals;
  if (reportedCostUsd > 0 && estimatedCostUsd > 0) {
    return `Reported ${formatUsd(reportedCostUsd)} · Estimated ${formatUsd(estimatedCostUsd)}`;
  }
  if (reportedCostUsd > 0) {
    return 'Reported by agent';
  }
  if (estimatedCostUsd > 0) {
    return 'Estimated from model pricing';
  }
  return 'No priced usage in window';
}

function Metric({
  label,
  value,
  tone = 'active',
}: {
  label: string;
  value: string;
  tone?: Tone;
}) {
  return (
    <View style={styles.metric} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.metricValue, { color: toneColor(tone) }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={TYPE.caption} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function StatsScreen({
  credentials,
  baseUrl,
  wsState,
  refreshKey = 0,
  onReconnect,
}: StatsScreenProps) {
  const [windowDays, setWindowDays] = useState<StatsWindowDays>(1);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const pill = useMemo(() => deriveConnectionPill(wsState), [wsState]);

  useEffect(() => {
    if (!credentials || !baseUrl) {
      setStats(null);
      setLoading(false);
      setRefreshing(false);
      setError('Host endpoint or paired credentials unavailable.');
      return;
    }

    const controller = new AbortController();
    setError(null);
    setLoading((prev) => (refreshing ? prev : true));

    void fetchStats({
      baseUrl,
      credentials,
      days: windowDays,
      fetchImpl: getDaemonTransport().fetchFor(credentials.spkiFp),
      signal: controller.signal,
    })
      .then((nextStats) => {
        if (controller.signal.aborted) return;
        setStats(nextStats);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof StatsClientError && err.code === 'aborted') {
          return;
        }
        // Fail closed: clear stats so unvalidated or stale-window figures are never shown
        setStats(null);
        setError(err instanceof Error ? err.message : 'Unable to load stats from host.');
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      controller.abort();
    };
  }, [baseUrl, credentials, windowDays, refreshKey, reloadTick]);

  const handleManualRefresh = useCallback(() => {
    setRefreshing(true);
    setReloadTick((t) => t + 1);
  }, []);

  const handleSelectWindow = useCallback((nextDays: StatsWindowDays) => {
    setWindowDays(nextDays);
  }, []);

  // Only display stats whose validated window matches the active tab (fail closed)
  const activeStats = stats && stats.windowDays === windowDays ? stats : null;

  const providerShares = useMemo(
    () => (activeStats ? computeProviderShares(activeStats.byProvider) : []),
    [activeStats],
  );
  const topModels = useMemo(
    () => (activeStats ? getTopModels(activeStats.byModel, 8) : []),
    [activeStats],
  );
  const topTools = useMemo(
    () => (activeStats ? getTopTools(activeStats.byTool, 8) : []),
    [activeStats],
  );
  const unpricedSet = useMemo(
    () => new Set(activeStats?.unpricedModels ?? []),
    [activeStats],
  );
  const maxDailyTokens = useMemo(() => {
    if (!activeStats || activeStats.daily.length === 0) return 0;
    return activeStats.daily.reduce((max, row) => Math.max(max, row.totalTokens), 0);
  }, [activeStats]);

  const hasActivity = activeStats ? hasAnyStatsActivity(activeStats) : false;
  const refreshBusy = refreshing || (loading && !activeStats);

  const renderStats = (data: StatsResponse) => {
    const { totals } = data;
    const tokenProviders = data.byProvider
      .filter((row) => row.totalTokens > 0)
      .sort((a, b) => b.totalTokens - a.totalTokens);
    const maxProviderTokens = tokenProviders[0]?.totalTokens ?? 0;
    const latestDay = data.daily[data.daily.length - 1];

    return (
      <>
        {error ? <Banner tone="destructive" body={error} /> : null}

        <Card>
          <View>
            <View style={styles.spendHeader}>
              <Text style={styles.spendLabel}>Est. spend</Text>
              <Icon name="coins" size={16} color={COLORS.mutedForeground} />
            </View>
            <Text style={styles.spendValue} numberOfLines={1} adjustsFontSizeToFit>
              {formatUsd(totals.totalCostUsd)}
            </Text>
            <Text style={TYPE.caption}>{formatCostSubtext(data)}</Text>
          </View>
          <View style={styles.metricGrid}>
            <View style={styles.metricRow}>
              <Metric label="Tokens" value={formatCompactTokens(totals.totalTokens)} />
              <Metric label="Cache hit" value={formatPercent(totals.cacheHitRate)} />
              <Metric label="Turns" value={String(totals.turns)} />
            </View>
            <View style={styles.metricRow}>
              <Metric label="Tool calls" value={String(totals.toolCalls)} />
              <Metric
                label="Cost per turn"
                value={formatUsd(totals.turns > 0 ? totals.totalCostUsd / totals.turns : 0)}
              />
              <Metric
                label="Errors"
                value={String(totals.errors)}
                tone={totals.errors > 0 ? 'destructive' : 'active'}
              />
            </View>
          </View>
        </Card>

        {!hasActivity ? (
          <Card>
            <EmptyState
              icon="activity"
              title="No usage recorded in this window"
              body="Run an agent session on your host or switch to a wider window (7d / 30d)."
            />
          </Card>
        ) : null}

        {totals.totalTokens > 0 ? (
          <Card title="Token breakdown" description="One bar per provider, solid to faint by type">
            <View style={styles.stackBars} importantForAccessibility="no-hide-descendants">
              {tokenProviders.map((row) => (
                <View
                  key={row.provider}
                  style={[
                    styles.stackBar,
                    { width: `${Math.max(3, (row.totalTokens / maxProviderTokens) * 100)}%` },
                  ]}
                >
                  {TOKEN_PARTS.filter((part) => row[part.field] > 0).map((part) => (
                    <View
                      key={part.label}
                      style={{
                        flex: row[part.field],
                        opacity: part.opacity,
                        backgroundColor: PROVIDER_COLORS[row.provider],
                      }}
                    />
                  ))}
                </View>
              ))}
            </View>
            <View style={styles.legend}>
              {TOKEN_PARTS.map((part) => (
                <View key={part.label} style={styles.legendRow} accessible>
                  <View style={[styles.legendSwatch, { opacity: part.opacity }]} />
                  <Text style={[TYPE.body, styles.flexText]}>{part.label}</Text>
                  <Text style={TYPE.number}>{formatCompactTokens(totals[part.field])}</Text>
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        {providerShares.length > 0 ? (
          <Card title="Providers" description="Share of tokens and cost">
            {providerShares.map((item) => (
              <View key={item.provider} style={styles.providerRow} accessible>
                <View style={styles.providerHeader}>
                  <ProviderDot provider={item.provider} />
                  <Text style={[TYPE.label, styles.flexText]} numberOfLines={1}>
                    {formatProviderLabel(item.provider)}
                  </Text>
                  <Text style={styles.providerMeta}>
                    {formatCompactTokens(item.totalTokens)} · {formatUsd(item.totalCostUsd)}
                  </Text>
                  <Text style={styles.providerShare}>{Math.round(item.sharePercent)}%</Text>
                </View>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        width: `${Math.max(item.sharePercent > 0 ? 3 : 0, item.sharePercent)}%`,
                        backgroundColor: PROVIDER_COLORS[item.provider],
                      },
                    ]}
                  />
                </View>
              </View>
            ))}
          </Card>
        ) : null}

        {windowDays > 1 && data.daily.length > 0 ? (
          <Card
            title="Daily tokens"
            description={`Last ${windowDays} days · peak ${formatCompactTokens(maxDailyTokens)}/day`}
          >
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={`Daily tokens for the last ${windowDays} days. Peak ${formatCompactTokens(maxDailyTokens)} in one day, latest day ${formatCompactTokens(latestDay?.totalTokens ?? 0)}.`}
            >
              <View style={[styles.dailyChart, windowDays > 7 && styles.dailyChartDense]}>
                {data.daily.map((row) => {
                  const ratio = maxDailyTokens > 0 ? row.totalTokens / maxDailyTokens : 0;
                  return (
                    <View
                      key={row.day}
                      style={[
                        styles.dailyBar,
                        {
                          height: row.totalTokens > 0 ? Math.max(4, Math.round(ratio * 96)) : 2,
                          // Older hosts send no split by provider.
                          backgroundColor:
                            row.totalTokens === 0
                              ? COLORS.muted
                              : row.byProvider
                                ? undefined
                                : COLORS.chartNeutral,
                        },
                      ]}
                    >
                      {row.byProvider?.map((part) => (
                        <View
                          key={part.provider}
                          style={{
                            flex: part.totalTokens,
                            backgroundColor: PROVIDER_COLORS[part.provider],
                          }}
                        />
                      ))}
                    </View>
                  );
                })}
              </View>
              <View style={styles.dailyAxis}>
                <Text style={styles.axisLabel}>{formatShortDay(data.daily[0]?.day ?? '')}</Text>
                {data.daily.length >= 7 ? (
                  <Text style={styles.axisLabel}>
                    {formatShortDay(data.daily[Math.floor(data.daily.length / 2)]?.day ?? '')}
                  </Text>
                ) : null}
                <Text style={styles.axisLabel}>{formatShortDay(latestDay?.day ?? '')}</Text>
              </View>
            </View>
          </Card>
        ) : null}

        {topModels.length > 0 ? (
          <Card title="Top models" description="Tokens and cost">
            <View>
              {topModels.map((row, idx) => {
                const isUnpriced = unpricedSet.has(row.model);
                return (
                  <View
                    key={`${row.provider}:${row.model}`}
                    style={[styles.listRow, idx > 0 && styles.listRowDivider]}
                  >
                    <View style={styles.listRowMain}>
                      <Text style={styles.monoLabel} numberOfLines={1} ellipsizeMode="middle">
                        {row.model}
                      </Text>
                      <View style={styles.modelMeta}>
                        <ProviderDot provider={row.provider} />
                        <Text style={[TYPE.caption, styles.flexText]} numberOfLines={1}>
                          {formatProviderLabel(row.provider)} · {row.turns}{' '}
                          {row.turns === 1 ? 'turn' : 'turns'}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.listRowEnd}>
                      <Text style={TYPE.number}>{formatCompactTokens(row.totalTokens)}</Text>
                      {isUnpriced ? (
                        <Text style={styles.unpriced}>Unpriced</Text>
                      ) : (
                        <Text style={styles.listRowCost}>{formatUsd(row.totalCostUsd)}</Text>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          </Card>
        ) : null}

        {topTools.length > 0 ? (
          <Card title="Top tools" description="Calls in this window">
            <View>
              {topTools.map((row, idx) => (
                <View
                  key={row.tool}
                  style={[styles.listRow, idx > 0 && styles.listRowDivider]}
                  accessible
                  accessibilityLabel={`${row.tool}, ${row.calls} ${row.calls === 1 ? 'call' : 'calls'}${row.errors > 0 ? `, ${row.errors} ${row.errors === 1 ? 'error' : 'errors'}` : ''}`}
                >
                  <Text style={[styles.monoLabel, styles.flexText]} numberOfLines={1}>
                    {row.tool}
                  </Text>
                  {row.errors > 0 ? (
                    <Badge
                      label={`${row.errors} ${row.errors === 1 ? 'error' : 'errors'}`}
                      tone="destructive"
                    />
                  ) : null}
                  <Text style={[TYPE.number, styles.toolCalls]}>{row.calls}</Text>
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        {data.unpricedModels.length > 0 ? (
          <Card title="Unpriced models">
            <Text style={[TYPE.body, styles.unpricedBody]}>
              Tokens are counted, but cost could not be estimated for:{' '}
              <Text style={styles.monoLabel}>{data.unpricedModels.join(', ')}</Text>
            </Text>
          </Card>
        ) : null}
      </>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScreenHeader
        title="Stats"
        hostName={wsState.hostName ?? credentials?.hostName ?? 'Host Daemon'}
        pill={pill}
        onReconnect={onReconnect}
        refresh={{
          onPress: handleManualRefresh,
          busy: refreshBusy,
          accessibilityLabel: 'Refresh usage stats',
        }}
      />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleManualRefresh}
            tintColor={COLORS.foreground}
            colors={[COLORS.primaryForeground]}
            progressBackgroundColor={COLORS.primary}
          />
        }
      >
        <Segmented<StatsWindowDays>
          options={WINDOW_OPTIONS}
          value={windowDays}
          onChange={handleSelectWindow}
        />

        {activeStats ? (
          renderStats(activeStats)
        ) : loading ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Loading usage stats"
            style={styles.skeletons}
          >
            <Card style={styles.skeletonSpend}>
              <View style={[styles.skeletonLine, styles.skeletonShort]} />
              <View style={[styles.skeletonLine, styles.skeletonTall]} />
              <View style={styles.skeletonLine} />
            </Card>
            <Card style={styles.skeletonCard}>
              <View style={[styles.skeletonLine, styles.skeletonShort]} />
              <View style={styles.skeletonLine} />
              <View style={styles.skeletonLine} />
            </Card>
          </View>
        ) : error ? (
          <Banner tone="destructive" title="Stats unavailable" body={error}>
            <Button
              label="Retry"
              icon="refresh-cw"
              variant="outline"
              onPress={handleManualRefresh}
              accessibilityLabel="Retry loading stats"
              style={styles.retry}
            />
          </Banner>
        ) : null}

        <ScreenFooter text="Read-only monitor · Aggregates only · No remote control from mobile" />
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
  flexText: {
    flex: 1,
    minWidth: 0,
  },
  spendHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  spendLabel: {
    color: COLORS.mutedForeground,
    fontFamily: FONTS.medium,
    fontSize: 14,
    lineHeight: 20,
  },
  spendValue: {
    color: COLORS.foreground,
    fontFamily: FONTS.semibold,
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
    marginTop: 4,
  },
  metricGrid: {
    gap: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 14,
  },
  metricRow: {
    flexDirection: 'row',
    gap: 12,
  },
  metric: {
    flex: 1,
    minWidth: 0,
  },
  metricValue: {
    fontFamily: FONTS.semibold,
    fontSize: 18,
    lineHeight: 24,
    fontVariant: ['tabular-nums'],
  },
  stackBars: {
    gap: 6,
  },
  providerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    alignSelf: 'center',
  },
  modelMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stackBar: {
    height: 10,
    flexDirection: 'row',
    borderRadius: 5,
    overflow: 'hidden',
  },
  legend: {
    gap: 8,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  legendSwatch: {
    width: 10,
    height: 10,
    borderRadius: 3,
    backgroundColor: COLORS.foreground,
  },
  providerRow: {
    gap: 8,
  },
  providerHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
  },
  providerMeta: {
    color: COLORS.mutedForeground,
    fontFamily: FONTS.regular,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  providerShare: {
    ...StyleSheet.flatten(TYPE.number),
    minWidth: 40,
    textAlign: 'right',
  },
  barTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.muted,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 4,
  },
  dailyChart: {
    height: 96,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  dailyChartDense: {
    gap: 2,
  },
  dailyBar: {
    flex: 1,
    overflow: 'hidden',
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  dailyAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  axisLabel: {
    ...StyleSheet.flatten(TYPE.caption),
    fontVariant: ['tabular-nums'],
  },
  listRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
  },
  listRowDivider: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  listRowMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  listRowEnd: {
    alignItems: 'flex-end',
    gap: 2,
  },
  listRowCost: {
    ...StyleSheet.flatten(TYPE.caption),
    fontVariant: ['tabular-nums'],
  },
  monoLabel: {
    ...StyleSheet.flatten(TYPE.mono),
  },
  unpriced: {
    ...StyleSheet.flatten(TYPE.caption),
    color: COLORS.warning,
  },
  unpricedBody: {
    color: COLORS.mutedForeground,
  },
  toolCalls: {
    minWidth: 36,
    textAlign: 'right',
  },
  retry: {
    marginTop: 12,
  },
  skeletons: {
    gap: 12,
  },
  skeletonSpend: {
    minHeight: 200,
  },
  skeletonCard: {
    minHeight: 150,
  },
  skeletonLine: {
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.muted,
  },
  skeletonShort: {
    width: '35%',
  },
  skeletonTall: {
    width: '50%',
    height: 32,
    borderRadius: 8,
  },
});

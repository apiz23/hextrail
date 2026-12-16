import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Provider, StatsResponse } from '@hextrail/protocol';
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
import type { PairedCredentials } from '../lib/storage.js';
import {
  deriveConnectionPill,
  type ConnectionPill,
  type WsControllerState,
} from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface StatsScreenProps {
  credentials: PairedCredentials | null;
  baseUrl: string;
  wsState: WsControllerState;
  refreshKey?: number;
  onOpenThreads: () => void;
  onOpenSettings: () => void;
  onReconnect?: () => void;
}

function pillColor(pill: ConnectionPill): { bg: string; fg: string; dot: string } {
  switch (pill) {
    case 'LAN':
      return { bg: COLORS.successDim, fg: COLORS.success, dot: COLORS.success };
    case 'Tailscale':
      return { bg: COLORS.accentDim, fg: COLORS.accent, dot: COLORS.accent };
    case 'Reconnecting':
      return { bg: COLORS.warningDim, fg: COLORS.warning, dot: COLORS.warning };
    case 'Host Asleep':
      return { bg: COLORS.surfaceElevated, fg: COLORS.textMuted, dot: COLORS.textMuted };
  }
}

function providerBarColor(provider: Provider): string {
  switch (provider) {
    case 'claude_code':
      return COLORS.accent;
    case 'codex':
      return COLORS.success;
    case 'opencode':
      return COLORS.purple;
    case 'pty':
    case 'shell':
      return COLORS.cyan;
    case 'demo':
    default:
      return COLORS.teal;
  }
}

function formatShortDay(day: string): string {
  return day.length >= 10 ? day.slice(5) : day;
}

function formatCostSubtext(stats: StatsResponse): string {
  const { reportedCostUsd, estimatedCostUsd } = stats.totals;
  if (reportedCostUsd > 0 && estimatedCostUsd > 0) {
    return `Rep ${formatUsd(reportedCostUsd)} · Est ${formatUsd(estimatedCostUsd)}`;
  }
  if (reportedCostUsd > 0) {
    return 'Reported by agent';
  }
  if (estimatedCostUsd > 0) {
    return 'Estimated from model pricing';
  }
  return 'No priced usage in window';
}

export function StatsScreen({
  credentials,
  baseUrl,
  wsState,
  refreshKey = 0,
  onOpenThreads,
  onOpenSettings,
  onReconnect,
}: StatsScreenProps) {
  const [windowDays, setWindowDays] = useState<StatsWindowDays>(1);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const pill = useMemo(() => deriveConnectionPill(wsState), [wsState]);
  const pillColors = pillColor(pill);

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

  const liveCounts = useMemo(() => {
    if (wsState.connectionStatus === 'connected' || wsState.threads.length > 0) {
      return wsState.counts;
    }
    return activeStats?.statusCounts ?? wsState.counts;
  }, [activeStats, wsState.connectionStatus, wsState.counts, wsState.threads.length]);

  const totalThreads = Math.max(
    wsState.threads.length,
    liveCounts.waitingApproval + liveCounts.running + liveCounts.error + liveCounts.idle,
  );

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

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <View style={styles.hostBlock}>
          <Text style={styles.hostName} numberOfLines={1}>
            {wsState.hostName ?? credentials?.hostName ?? 'Host Daemon'}
          </Text>
          <View style={styles.pillRow}>
            <View style={[styles.pill, { backgroundColor: pillColors.bg }]}>
              <View style={[styles.pillDot, { backgroundColor: pillColors.dot }]} />
              <Text style={[styles.pillText, { color: pillColors.fg }]}>{pill}</Text>
            </View>
            <Text style={styles.monitorTag}>Read-only monitor</Text>
          </View>
        </View>

        <View style={styles.topActions}>
          {(pill === 'Reconnecting' || pill === 'Host Asleep') && onReconnect ? (
            <Pressable onPress={onReconnect} style={styles.actionChip}>
              <Text style={styles.actionChipText}>Reconnect</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={handleManualRefresh} style={styles.actionChip}>
            <Text style={styles.actionChipText}>Refresh</Text>
          </Pressable>
          <Pressable onPress={onOpenSettings} style={styles.actionChip}>
            <Text style={styles.actionChipText}>Settings</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleManualRefresh}
            tintColor={COLORS.accent}
          />
        }
      >
        <Pressable
          onPress={onOpenThreads}
          style={({ pressed }) => [
            styles.threadsCard,
            liveCounts.waitingApproval > 0 && styles.threadsCardAttention,
            pressed && styles.cardPressed,
          ]}
        >
          <View style={styles.threadsHeaderRow}>
            <View style={styles.threadsTitleBlock}>
              <Text style={styles.threadsTitle}>Live Threads ({totalThreads})</Text>
              <Text style={styles.threadsSubtitle}>
                {liveCounts.running} running · {liveCounts.idle} idle · {liveCounts.error} error
              </Text>
            </View>
            {liveCounts.waitingApproval > 0 ? (
              <View style={styles.approvalWarnPill}>
                <Text style={styles.approvalWarnText}>
                  {liveCounts.waitingApproval} approval
                </Text>
              </View>
            ) : (
              <Text style={styles.threadsChevron}>Threads ›</Text>
            )}
          </View>
        </Pressable>

        <View style={styles.segmentContainer}>
          {STATS_WINDOWS.map((win) => {
            const active = windowDays === win.days;
            return (
              <Pressable
                key={win.days}
                onPress={() => handleSelectWindow(win.days)}
                style={[styles.segmentButton, active && styles.segmentActive]}
              >
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                  {win.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {loading && !activeStats ? (
          <View style={styles.stateCard}>
            <ActivityIndicator size="small" color={COLORS.accent} />
            <Text style={styles.stateTitle}>Loading usage stats…</Text>
          </View>
        ) : error && !activeStats ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>Stats unavailable</Text>
            <Text style={styles.errorBody}>{error}</Text>
            <Pressable onPress={handleManualRefresh} style={styles.retryButton}>
              <Text style={styles.retryButtonText}>Retry</Text>
            </Pressable>
          </View>
        ) : activeStats ? (
          <>
            {error ? (
              <View style={styles.errorStrip}>
                <Text style={styles.errorStripText} numberOfLines={2}>
                  {error}
                </Text>
              </View>
            ) : null}

            {!hasActivity ? (
              <View style={styles.stateCard}>
                <Text style={styles.stateTitle}>No usage recorded in this window</Text>
                <Text style={styles.stateHint}>
                  Run an agent session on your host or switch to a wider window (7d / 30d).
                </Text>
              </View>
            ) : null}

            <View style={styles.heroGrid}>
              <View style={styles.heroCard}>
                <Text style={styles.heroLabel}>EST. SPEND</Text>
                <Text style={[styles.heroValue, styles.spendAccent]}>
                  {formatUsd(activeStats.totals.totalCostUsd)}
                </Text>
                <Text style={styles.heroSub} numberOfLines={1}>
                  {formatCostSubtext(activeStats)}
                </Text>
              </View>

              <View style={styles.heroCard}>
                <Text style={styles.heroLabel}>TOTAL TOKENS</Text>
                <Text style={styles.heroValue}>
                  {formatCompactTokens(activeStats.totals.totalTokens)}
                </Text>
                <Text style={styles.heroSub} numberOfLines={1}>
                  {formatCompactTokens(activeStats.totals.inputTokens)} in ·{' '}
                  {formatCompactTokens(activeStats.totals.outputTokens)} out
                </Text>
              </View>

              <View style={styles.heroCard}>
                <Text style={styles.heroLabel}>CACHE HIT</Text>
                <Text style={[styles.heroValue, styles.cacheAccent]}>
                  {formatPercent(activeStats.totals.cacheHitRate)}
                </Text>
                <Text style={styles.heroSub} numberOfLines={1}>
                  {formatCompactTokens(activeStats.totals.cacheReadTokens)} read
                </Text>
              </View>

              <View style={styles.heroCard}>
                <Text style={styles.heroLabel}>TURNS</Text>
                <Text style={styles.heroValue}>{activeStats.totals.turns}</Text>
                <Text style={styles.heroSub} numberOfLines={1}>
                  {activeStats.totals.toolCalls} tool calls
                </Text>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>TOKEN & ACTIVITY BREAKDOWN</Text>

              <View style={styles.metricRow}>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {formatCompactTokens(activeStats.totals.inputTokens)}
                  </Text>
                  <Text style={styles.metricLabel}>Input</Text>
                </View>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {formatCompactTokens(activeStats.totals.outputTokens)}
                  </Text>
                  <Text style={styles.metricLabel}>Output</Text>
                </View>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {formatCompactTokens(activeStats.totals.cacheReadTokens)}
                  </Text>
                  <Text style={styles.metricLabel}>Cache Read</Text>
                </View>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {formatCompactTokens(activeStats.totals.cacheWriteTokens)}
                  </Text>
                  <Text style={styles.metricLabel}>Cache Write</Text>
                </View>
              </View>

              <View style={styles.metricRow}>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>{activeStats.totals.toolCalls}</Text>
                  <Text style={styles.metricLabel}>Tool Calls</Text>
                </View>
                <View style={styles.metricTile}>
                  <Text
                    style={[
                      styles.metricValue,
                      activeStats.totals.approvalRequests > 0 && styles.warnText,
                    ]}
                  >
                    {activeStats.totals.approvalRequests}
                  </Text>
                  <Text style={styles.metricLabel}>Approvals</Text>
                </View>
                <View style={styles.metricTile}>
                  <Text
                    style={[
                      styles.metricValue,
                      activeStats.totals.errors > 0 && styles.dangerText,
                    ]}
                  >
                    {activeStats.totals.errors}
                  </Text>
                  <Text style={styles.metricLabel}>Errors</Text>
                </View>
              </View>

              <View style={styles.statusStrip}>
                <Text style={styles.statusStripText}>
                  Live host status: {activeStats.statusCounts.waitingApproval} approval ·{' '}
                  {activeStats.statusCounts.running} running · {activeStats.statusCounts.error}{' '}
                  error · {activeStats.statusCounts.idle} idle
                </Text>
              </View>
            </View>

            {providerShares.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardLabel}>BY PROVIDER</Text>
                {providerShares.map((item) => (
                  <View key={item.provider} style={styles.providerRow}>
                    <View style={styles.providerHeader}>
                      <Text style={styles.providerName}>
                        {formatProviderLabel(item.provider)}
                      </Text>
                      <Text style={styles.providerMeta}>
                        {formatCompactTokens(item.totalTokens)} tok · {formatUsd(item.totalCostUsd)}{' '}
                        ({Math.round(item.sharePercent)}%)
                      </Text>
                    </View>
                    <View style={styles.barTrack}>
                      <View
                        style={[
                          styles.barFill,
                          {
                            width: `${Math.max(item.sharePercent > 0 ? 3 : 0, item.sharePercent)}%`,
                            backgroundColor: providerBarColor(item.provider),
                          },
                        ]}
                      />
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {windowDays > 1 && activeStats.daily.length > 0 ? (
              <View style={styles.card}>
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.cardLabel}>DAILY TOKENS ({windowDays}D)</Text>
                  <Text style={styles.cardSubMeta}>
                    Peak {formatCompactTokens(maxDailyTokens)}/day
                  </Text>
                </View>

                <View style={styles.dailyChartRow}>
                  {activeStats.daily.map((dayRow) => {
                    const ratio = maxDailyTokens > 0 ? dayRow.totalTokens / maxDailyTokens : 0;
                    const barHeight =
                      dayRow.totalTokens > 0 ? Math.max(4, Math.round(ratio * 64)) : 2;
                    return (
                      <View key={dayRow.day} style={styles.dailyBarCol}>
                        <View
                          style={[
                            styles.dailyBar,
                            {
                              height: barHeight,
                              backgroundColor:
                                dayRow.totalTokens > 0 ? COLORS.accent : COLORS.barTrack,
                            },
                          ]}
                        />
                      </View>
                    );
                  })}
                </View>

                <View style={styles.dailyAxisRow}>
                  <Text style={styles.dailyAxisLabel}>
                    {formatShortDay(activeStats.daily[0]?.day ?? '')}
                  </Text>
                  {activeStats.daily.length >= 7 ? (
                    <Text style={styles.dailyAxisLabel}>
                      {formatShortDay(
                        activeStats.daily[Math.floor(activeStats.daily.length / 2)]?.day ?? '',
                      )}
                    </Text>
                  ) : null}
                  <Text style={styles.dailyAxisLabel}>
                    {formatShortDay(
                      activeStats.daily[activeStats.daily.length - 1]?.day ?? '',
                    )}
                  </Text>
                </View>
              </View>
            ) : null}

            {topModels.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardLabel}>TOP MODELS</Text>
                {topModels.map((row) => {
                  const isUnpriced = unpricedSet.has(row.model);
                  return (
                    <View key={`${row.provider}:${row.model}`} style={styles.listRow}>
                      <View style={styles.listRowLeft}>
                        <Text style={styles.listRowTitle} numberOfLines={1}>
                          {row.model}
                        </Text>
                        <View style={styles.listRowSubLine}>
                          <Text style={styles.listRowSub}>
                            {formatProviderLabel(row.provider)} · {row.turns} turns
                          </Text>
                          {isUnpriced ? (
                            <View style={styles.unpricedBadge}>
                              <Text style={styles.unpricedBadgeText}>UNPRICED</Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                      <View style={styles.listRowRight}>
                        <Text style={styles.listRowPrimary}>
                          {formatCompactTokens(row.totalTokens)}
                        </Text>
                        <Text style={styles.listRowSecondary}>
                          {isUnpriced && row.totalCostUsd === 0
                            ? '—'
                            : formatUsd(row.totalCostUsd)}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {topTools.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardLabel}>TOP TOOLS</Text>
                {topTools.map((row) => (
                  <View key={row.tool} style={styles.listRow}>
                    <Text style={styles.toolName} numberOfLines={1}>
                      {row.tool}
                    </Text>
                    <View style={styles.toolRight}>
                      {row.errors > 0 ? (
                        <View style={styles.toolErrorBadge}>
                          <Text style={styles.toolErrorText}>{row.errors} err</Text>
                        </View>
                      ) : null}
                      <Text style={styles.listRowPrimary}>{row.calls} calls</Text>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {activeStats.unpricedModels.length > 0 ? (
              <View style={styles.unpricedNote}>
                <Text style={styles.unpricedNoteTitle}>Unpriced models</Text>
                <Text style={styles.unpricedNoteBody}>
                  Tokens are counted, but cost could not be estimated for:{' '}
                  {activeStats.unpricedModels.join(', ')}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <View style={styles.readOnlyFooter}>
        <Text style={styles.readOnlyFooterText}>
          Read-only monitor · Aggregates only · No remote control from mobile
        </Text>
      </View>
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
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  hostBlock: {
    flex: 1,
    gap: 6,
  },
  hostName: {
    color: COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '700',
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pillDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  monitorTag: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  topActions: {
    flexDirection: 'row',
    gap: 6,
  },
  actionChip: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionChipText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  scrollContent: {
    padding: 16,
    gap: 12,
  },
  threadsCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  threadsCardAttention: {
    borderColor: COLORS.warning,
  },
  cardPressed: {
    opacity: 0.82,
  },
  threadsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  threadsTitleBlock: {
    flex: 1,
    gap: 2,
  },
  threadsTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  threadsSubtitle: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  approvalWarnPill: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  approvalWarnText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  threadsChevron: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  segmentContainer: {
    flexDirection: 'row',
    padding: 4,
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    gap: 4,
  },
  segmentButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 7,
    alignItems: 'center',
  },
  segmentActive: {
    backgroundColor: COLORS.surfaceElevated,
  },
  segmentText: {
    color: COLORS.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: COLORS.textPrimary,
  },
  stateCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  stateTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  stateHint: {
    color: COLORS.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
  errorCard: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 8,
  },
  errorTitle: {
    color: COLORS.danger,
    fontSize: 15,
    fontWeight: '700',
  },
  errorBody: {
    color: COLORS.textPrimary,
    fontSize: 13,
    lineHeight: 18,
  },
  retryButton: {
    alignSelf: 'flex-start',
    marginTop: 4,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  retryButtonText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  errorStrip: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorStripText: {
    color: COLORS.danger,
    fontSize: 12,
  },
  heroGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  heroCard: {
    width: '48.4%',
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 13,
    gap: 4,
  },
  heroLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  heroValue: {
    color: COLORS.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  spendAccent: {
    color: COLORS.success,
  },
  cacheAccent: {
    color: COLORS.cyan,
  },
  heroSub: {
    color: COLORS.textSecondary,
    fontSize: 11,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  cardSubMeta: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  metricRow: {
    flexDirection: 'row',
    gap: 8,
  },
  metricTile: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 2,
  },
  metricValue: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  metricLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: '600',
  },
  warnText: {
    color: COLORS.warning,
  },
  dangerText: {
    color: COLORS.danger,
  },
  statusStrip: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
    paddingTop: 8,
  },
  statusStripText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  providerRow: {
    gap: 5,
  },
  providerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  providerName: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  providerMeta: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  barTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.barTrack,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 4,
  },
  dailyChartRow: {
    height: 72,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
    paddingTop: 6,
  },
  dailyBarCol: {
    flex: 1,
    height: '100%',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  dailyBar: {
    width: '100%',
    minWidth: 3,
    borderRadius: 2,
  },
  dailyAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  dailyAxisLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontFamily: MONO_FONT,
  },
  listRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  listRowLeft: {
    flex: 1,
    gap: 2,
  },
  listRowTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    fontFamily: MONO_FONT,
  },
  listRowSubLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  listRowSub: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  listRowRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  listRowPrimary: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  listRowSecondary: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  unpricedBadge: {
    backgroundColor: COLORS.warningDim,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  unpricedBadgeText: {
    color: COLORS.warning,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  toolName: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    fontFamily: MONO_FONT,
  },
  toolRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  toolErrorBadge: {
    backgroundColor: COLORS.dangerDim,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  toolErrorText: {
    color: COLORS.danger,
    fontSize: 10,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  unpricedNote: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 3,
  },
  unpricedNoteTitle: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  unpricedNoteBody: {
    color: COLORS.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  readOnlyFooter: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
  },
  readOnlyFooterText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
});

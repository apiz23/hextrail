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
  onOpenSettings?: () => void;
  onReconnect?: () => void;
}

function pillColor(pill: ConnectionPill): { bg: string; fg: string; dot: string } {
  switch (pill) {
    case 'LAN':
      return { bg: COLORS.successDim, fg: COLORS.successText, dot: COLORS.success };
    case 'Tailscale':
      return { bg: COLORS.accentDim, fg: COLORS.accentText, dot: COLORS.accent };
    case 'Reconnecting':
      return { bg: COLORS.warningDim, fg: COLORS.warningText, dot: COLORS.warning };
    case 'Host Asleep':
      return { bg: COLORS.surfaceElevated, fg: COLORS.textSecondary, dot: COLORS.textMuted };
  }
}

function providerBarColor(provider: Provider): string {
  switch (provider) {
    case 'claude_code':
      return COLORS.coral;
    case 'codex':
      return COLORS.accent;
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

function windowHeadingTag(days: StatsWindowDays): string {
  if (days === 1) return 'TODAY';
  return `${days}D`;
}

function windowRangeTag(days: StatsWindowDays): string {
  if (days === 1) return 'LAST 24H · LOCAL';
  return `LAST ${days}D · LOCAL`;
}

export function StatsScreen({
  credentials,
  baseUrl,
  wsState,
  refreshKey = 0,
  onOpenThreads,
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
  const refreshBusy = refreshing || (loading && !activeStats);

  const renderLiveStatusStrip = (embedded: boolean) => (
    <Pressable
      onPress={onOpenThreads}
      accessibilityRole="button"
      accessibilityLabel={`Open Threads (${totalThreads} total): ${liveCounts.waitingApproval} waiting approval, ${liveCounts.running} running, ${liveCounts.error} error, ${liveCounts.idle} idle`}
      style={({ pressed }) => [
        embedded ? styles.liveStripEmbedded : styles.liveStripStandalone,
        liveCounts.waitingApproval > 0 && styles.liveStripAttention,
        pressed && styles.liveStripPressed,
      ]}
    >
      <View style={styles.liveCountsGroup}>
        {liveCounts.waitingApproval > 0 ? (
          <View style={styles.approvalPill}>
            <Text style={styles.approvalPillText}>
              {liveCounts.waitingApproval} approval
            </Text>
          </View>
        ) : (
          <Text style={styles.liveCountMuted}>0 approval</Text>
        )}
        <Text
          style={[
            styles.liveCountItem,
            liveCounts.running > 0 ? styles.liveCountRunning : styles.liveCountMuted,
          ]}
        >
          {liveCounts.running} running
        </Text>
        <Text
          style={[
            styles.liveCountItem,
            liveCounts.error > 0 ? styles.liveCountError : styles.liveCountMuted,
          ]}
        >
          {liveCounts.error} error
        </Text>
        <Text style={styles.liveCountMuted}>{liveCounts.idle} idle</Text>
      </View>
      <Text style={styles.threadsLinkText}>Threads ›</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.topBar}>
        <View style={styles.hostBlock}>
          <Text style={styles.hostName} numberOfLines={1} ellipsizeMode="tail">
            {wsState.hostName ?? credentials?.hostName ?? 'Host Daemon'}
          </Text>
          <View style={styles.pillRow}>
            <View
              style={[styles.pill, { backgroundColor: pillColors.bg }]}
              accessibilityLabel={`Connection status: ${pill}`}
            >
              <View style={[styles.pillDot, { backgroundColor: pillColors.dot }]} />
              <Text style={[styles.pillText, { color: pillColors.fg }]}>{pill}</Text>
            </View>
            <Text style={styles.monitorTag} numberOfLines={1}>
              Read-only monitor
            </Text>
          </View>
        </View>

        <View style={styles.topActions}>
          {(pill === 'Reconnecting' || pill === 'Host Asleep') && onReconnect ? (
            <Pressable
              onPress={onReconnect}
              hitSlop={5}
              accessibilityRole="button"
              accessibilityLabel="Reconnect to host daemon"
              style={({ pressed }) => [
                styles.actionChip,
                styles.reconnectChip,
                pressed && styles.actionChipPressed,
              ]}
            >
              <Text style={styles.reconnectChipText}>Reconnect</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={handleManualRefresh}
            disabled={refreshBusy}
            hitSlop={5}
            accessibilityRole="button"
            accessibilityLabel="Refresh usage stats"
            accessibilityState={{ disabled: refreshBusy, busy: refreshBusy }}
            style={({ pressed }) => [
              styles.actionChip,
              refreshBusy && styles.actionChipDisabled,
              pressed && !refreshBusy && styles.actionChipPressed,
            ]}
          >
            {refreshBusy ? (
              <View style={styles.refreshInner}>
                <ActivityIndicator size="small" color={COLORS.accentText} />
                <Text style={styles.actionChipText}>Syncing</Text>
              </View>
            ) : (
              <Text style={styles.actionChipText}>Refresh</Text>
            )}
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
        <View style={styles.segmentContainer} accessibilityRole="tablist">
          {STATS_WINDOWS.map((win) => {
            const active = windowDays === win.days;
            return (
              <Pressable
                key={win.days}
                onPress={() => handleSelectWindow(win.days)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${win.label} stats window`}
                style={({ pressed }) => [
                  styles.segmentButton,
                  active && styles.segmentActive,
                  pressed && !active && styles.segmentPressed,
                ]}
              >
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                  {win.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {loading && !activeStats ? (
          <>
            <View style={styles.stateCard}>
              <ActivityIndicator size="small" color={COLORS.accent} />
              <Text style={styles.stateTitle}>Loading usage stats…</Text>
              <Text style={styles.stateHint}>
                Fetching read-only aggregates from your host daemon.
              </Text>
            </View>
            {renderLiveStatusStrip(false)}
          </>
        ) : error && !activeStats ? (
          <>
            <View style={styles.errorCard}>
              <Text style={styles.errorTitle}>Stats unavailable</Text>
              <Text style={styles.errorBody}>{error}</Text>
              <Pressable
                onPress={handleManualRefresh}
                accessibilityRole="button"
                accessibilityLabel="Retry loading stats"
                style={({ pressed }) => [
                  styles.retryButton,
                  pressed && styles.retryButtonPressed,
                ]}
              >
                <Text style={styles.retryButtonText}>Retry</Text>
              </Pressable>
            </View>
            {renderLiveStatusStrip(false)}
          </>
        ) : activeStats ? (
          <>
            {error ? (
              <View style={styles.errorStrip}>
                <Text style={styles.errorStripText} numberOfLines={2}>
                  {error}
                </Text>
              </View>
            ) : null}

            <View style={styles.heroCard}>
              <View style={styles.heroHeaderRow}>
                <Text style={styles.heroSectionLabel}>
                  STATS · {windowHeadingTag(windowDays)}
                </Text>
                <Text style={styles.heroRangeMeta}>{windowRangeTag(windowDays)}</Text>
              </View>

              <View style={styles.heroMainRow}>
                <View style={styles.heroSpendBlock}>
                  <Text style={styles.heroSpendCaption}>Est. spend</Text>
                  <Text
                    style={styles.heroSpendValue}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.75}
                  >
                    {formatUsd(activeStats.totals.totalCostUsd)}
                  </Text>
                  <Text style={styles.heroCostSub} numberOfLines={1}>
                    {formatCostSubtext(activeStats)}
                  </Text>
                </View>

                <View style={styles.heroRightCols}>
                  <View style={styles.heroRightCol}>
                    <Text style={styles.heroColValue} numberOfLines={1}>
                      {formatCompactTokens(activeStats.totals.totalTokens)}
                    </Text>
                    <Text style={styles.heroColLabel}>TOKENS</Text>
                  </View>

                  <View style={styles.heroColDivider} />

                  <View style={styles.heroRightCol}>
                    <Text style={[styles.heroColValue, styles.cacheAccent]} numberOfLines={1}>
                      {formatPercent(activeStats.totals.cacheHitRate)}
                    </Text>
                    <Text style={styles.heroColLabel}>CACHE</Text>
                  </View>

                  <View style={styles.heroColDivider} />

                  <View style={styles.heroRightCol}>
                    <Text style={styles.heroColValue} numberOfLines={1}>
                      {activeStats.totals.turns}
                    </Text>
                    <Text style={styles.heroColLabel}>TURNS</Text>
                  </View>
                </View>
              </View>

              <View style={styles.heroDivider} />

              <Text style={styles.heroFooterMeta} numberOfLines={1}>
                {activeStats.totals.toolCalls} tools · {activeStats.totals.approvalRequests}{' '}
                approvals · {activeStats.totals.errors} errors
              </Text>

              {renderLiveStatusStrip(true)}
            </View>

            {!hasActivity ? (
              <View style={styles.stateCard}>
                <Text style={styles.stateTitle}>No usage recorded in this window</Text>
                <Text style={styles.stateHint}>
                  Run an agent session on your host or switch to a wider window (7d / 30d).
                </Text>
              </View>
            ) : null}

            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardLabel}>TOKEN BREAKDOWN</Text>
                <Text style={styles.cardSubMeta}>
                  total {formatCompactTokens(activeStats.totals.totalTokens)}
                </Text>
              </View>

              <View style={styles.tokenGridRow}>
                <View style={styles.tokenTile}>
                  <View style={styles.tokenTileHeader}>
                    <View style={[styles.tokenDot, { backgroundColor: COLORS.accent }]} />
                    <Text style={styles.tokenTileLabel}>INPUT</Text>
                  </View>
                  <Text style={styles.tokenTileValue}>
                    {formatCompactTokens(activeStats.totals.inputTokens)}
                  </Text>
                </View>

                <View style={styles.tokenTile}>
                  <View style={styles.tokenTileHeader}>
                    <View style={[styles.tokenDot, { backgroundColor: COLORS.purple }]} />
                    <Text style={styles.tokenTileLabel}>OUTPUT</Text>
                  </View>
                  <Text style={styles.tokenTileValue}>
                    {formatCompactTokens(activeStats.totals.outputTokens)}
                  </Text>
                </View>
              </View>

              <View style={styles.tokenGridRow}>
                <View style={styles.tokenTile}>
                  <View style={styles.tokenTileHeader}>
                    <View style={[styles.tokenDot, { backgroundColor: COLORS.success }]} />
                    <Text style={styles.tokenTileLabel}>CACHE READ</Text>
                  </View>
                  <Text style={styles.tokenTileValue}>
                    {formatCompactTokens(activeStats.totals.cacheReadTokens)}
                  </Text>
                </View>

                <View style={styles.tokenTile}>
                  <View style={styles.tokenTileHeader}>
                    <View style={[styles.tokenDot, { backgroundColor: COLORS.warning }]} />
                    <Text style={styles.tokenTileLabel}>CACHE WRITE</Text>
                  </View>
                  <Text style={styles.tokenTileValue}>
                    {formatCompactTokens(activeStats.totals.cacheWriteTokens)}
                  </Text>
                </View>
              </View>

              <View style={styles.activityRow}>
                <View style={styles.activityTile}>
                  <Text style={styles.activityValue}>{activeStats.totals.toolCalls}</Text>
                  <Text style={styles.activityLabel}>Tool Calls</Text>
                </View>
                <View
                  style={[
                    styles.activityTile,
                    activeStats.totals.approvalRequests > 0 && styles.activityTileWarn,
                  ]}
                >
                  <Text
                    style={[
                      styles.activityValue,
                      activeStats.totals.approvalRequests > 0 && styles.warnText,
                    ]}
                  >
                    {activeStats.totals.approvalRequests}
                  </Text>
                  <Text
                    style={[
                      styles.activityLabel,
                      activeStats.totals.approvalRequests > 0 && styles.warnText,
                    ]}
                  >
                    Approvals
                  </Text>
                </View>
                <View
                  style={[
                    styles.activityTile,
                    activeStats.totals.errors > 0 && styles.activityTileDanger,
                  ]}
                >
                  <Text
                    style={[
                      styles.activityValue,
                      activeStats.totals.errors > 0 && styles.dangerText,
                    ]}
                  >
                    {activeStats.totals.errors}
                  </Text>
                  <Text
                    style={[
                      styles.activityLabel,
                      activeStats.totals.errors > 0 && styles.dangerText,
                    ]}
                  >
                    Errors
                  </Text>
                </View>
              </View>
            </View>

            {providerShares.length > 0 ? (
              <View style={styles.card}>
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.cardLabel}>PROVIDERS · SHARE OF TOKENS</Text>
                  <Text style={styles.cardSubMeta}>by provider</Text>
                </View>
                {providerShares.map((item) => (
                  <View key={item.provider} style={styles.providerRow}>
                    <View style={styles.providerHeader}>
                      <Text style={styles.providerName} numberOfLines={1}>
                        {formatProviderLabel(item.provider)}
                      </Text>
                      <Text style={styles.providerMeta} numberOfLines={1}>
                        {formatCompactTokens(item.totalTokens)} · {Math.round(item.sharePercent)}% ·{' '}
                        {formatUsd(item.totalCostUsd)}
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
                  {activeStats.daily.map((dayRow, idx) => {
                    const ratio = maxDailyTokens > 0 ? dayRow.totalTokens / maxDailyTokens : 0;
                    const barHeight =
                      dayRow.totalTokens > 0 ? Math.max(4, Math.round(ratio * 64)) : 2;
                    const isLatest = idx === activeStats.daily.length - 1;
                    const barColor =
                      dayRow.totalTokens === 0
                        ? COLORS.barTrack
                        : isLatest
                          ? COLORS.accent
                          : COLORS.barMuted;
                    return (
                      <View key={dayRow.day} style={styles.dailyBarCol}>
                        <View
                          style={[
                            styles.dailyBar,
                            {
                              height: barHeight,
                              backgroundColor: barColor,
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
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.cardLabel}>TOP MODELS</Text>
                  <Text style={styles.cardSubMeta}>tokens · cost</Text>
                </View>
                {topModels.map((row, idx) => {
                  const isUnpriced = unpricedSet.has(row.model);
                  const isLast = idx === topModels.length - 1;
                  return (
                    <View
                      key={`${row.provider}:${row.model}`}
                      style={[styles.listRow, isLast && styles.listRowLast]}
                    >
                      <View style={styles.listRowLeft}>
                        <Text style={styles.listRowTitle} numberOfLines={1}>
                          {row.model}
                        </Text>
                        <View style={styles.listRowSubLine}>
                          <Text style={styles.listRowSub} numberOfLines={1}>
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
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.cardLabel}>TOP TOOLS</Text>
                  <Text style={styles.cardSubMeta}>{activeStats.totals.toolCalls} calls</Text>
                </View>
                {topTools.map((row, idx) => {
                  const isLast = idx === topTools.length - 1;
                  return (
                    <View
                      key={row.tool}
                      style={[styles.listRow, isLast && styles.listRowLast]}
                    >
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
                  );
                })}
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

        <View style={styles.readOnlyNoteRow}>
          <Text style={styles.readOnlyNoteText}>
            Read-only monitor · Aggregates only · No remote control from mobile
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
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  hostBlock: {
    flex: 1,
    minWidth: 0,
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
    flexWrap: 'wrap',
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
    alignItems: 'center',
    gap: 8,
  },
  actionChip: {
    minHeight: 38,
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  actionChipPressed: {
    backgroundColor: COLORS.surfaceHover,
    borderColor: COLORS.borderStrong,
  },
  actionChipDisabled: {
    opacity: 0.7,
  },
  actionChipText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  reconnectChip: {
    backgroundColor: COLORS.accentDim,
    borderColor: COLORS.accent,
  },
  reconnectChipText: {
    color: COLORS.accentText,
    fontSize: 12,
    fontWeight: '700',
  },
  refreshInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 24,
    gap: 12,
  },
  segmentContainer: {
    flexDirection: 'row',
    padding: 4,
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    gap: 4,
  },
  segmentButton: {
    flex: 1,
    minHeight: 38,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 8,
  },
  segmentActive: {
    backgroundColor: COLORS.primary,
  },
  segmentPressed: {
    backgroundColor: COLORS.surfaceHover,
  },
  segmentText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: COLORS.primaryText,
    fontWeight: '700',
  },
  stateCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  stateTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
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
    borderRadius: 14,
    padding: 16,
    gap: 8,
  },
  errorTitle: {
    color: COLORS.dangerText,
    fontSize: 15,
    fontWeight: '700',
  },
  errorBody: {
    color: COLORS.textPrimary,
    fontSize: 13,
    lineHeight: 19,
  },
  retryButton: {
    alignSelf: 'flex-start',
    marginTop: 4,
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  retryButtonPressed: {
    backgroundColor: COLORS.surfaceHover,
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
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorStripText: {
    color: COLORS.dangerText,
    fontSize: 12,
  },
  heroCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.borderStrong,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  heroHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  heroSectionLabel: {
    color: COLORS.accentText,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  heroRangeMeta: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  heroMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroSpendBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  heroSpendCaption: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  heroSpendValue: {
    color: COLORS.textPrimary,
    fontSize: 30,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  heroCostSub: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  heroRightCols: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 0,
  },
  heroRightCol: {
    alignItems: 'flex-end',
    gap: 2,
  },
  heroColDivider: {
    width: StyleSheet.hairlineWidth,
    height: 30,
    backgroundColor: COLORS.borderStrong,
  },
  heroColValue: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  heroColLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  cacheAccent: {
    color: COLORS.cyan,
  },
  heroDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: COLORS.border,
  },
  heroFooterMeta: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  liveStripEmbedded: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
  },
  liveStripStandalone: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
  },
  liveStripAttention: {
    borderColor: COLORS.warning,
  },
  liveStripPressed: {
    backgroundColor: COLORS.surfaceHover,
    borderColor: COLORS.borderStrong,
  },
  liveCountsGroup: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  approvalPill: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  approvalPillText: {
    color: COLORS.warningText,
    fontSize: 11,
    fontWeight: '700',
  },
  liveCountItem: {
    fontSize: 12,
    fontWeight: '600',
  },
  liveCountRunning: {
    color: COLORS.successText,
  },
  liveCountError: {
    color: COLORS.dangerText,
  },
  liveCountMuted: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  threadsLinkText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: '700',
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
    gap: 8,
  },
  cardLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
    flexShrink: 1,
  },
  cardSubMeta: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  tokenGridRow: {
    flexDirection: 'row',
    gap: 8,
  },
  tokenTile: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  tokenTileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tokenDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  tokenTileLabel: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  tokenTileValue: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  activityRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  activityTile: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 2,
  },
  activityTileWarn: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
  },
  activityTileDanger: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
  },
  activityValue: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  activityLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  warnText: {
    color: COLORS.warningText,
  },
  dangerText: {
    color: COLORS.dangerText,
  },
  providerRow: {
    gap: 6,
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
    flexShrink: 1,
    color: COLORS.textSecondary,
    fontSize: 12,
    fontFamily: MONO_FONT,
    textAlign: 'right',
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
    height: 74,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
    paddingTop: 6,
    paddingBottom: 2,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderStrong,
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
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  listRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  listRowLast: {
    borderBottomWidth: 0,
    paddingBottom: 2,
  },
  listRowLeft: {
    flex: 1,
    minWidth: 0,
    gap: 3,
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
    flexWrap: 'wrap',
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
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  unpricedBadgeText: {
    color: COLORS.warningText,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  toolName: {
    flex: 1,
    minWidth: 0,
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
    color: COLORS.dangerText,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  unpricedNote: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 4,
  },
  unpricedNoteTitle: {
    color: COLORS.warningText,
    fontSize: 12,
    fontWeight: '700',
  },
  unpricedNoteBody: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  readOnlyNoteRow: {
    paddingTop: 6,
    paddingBottom: 6,
    alignItems: 'center',
  },
  readOnlyNoteText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
});

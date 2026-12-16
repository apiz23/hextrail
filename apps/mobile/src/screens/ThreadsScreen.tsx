import { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ThreadStatus } from '@hextrail/protocol';
import {
  deriveConnectionPill,
  type ConnectionPill,
  type DerivedThread,
  type WsControllerState,
} from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface ThreadsScreenProps {
  state: WsControllerState;
  refreshing: boolean;
  onRefresh: () => void;
  onReconnect: () => void;
  onSelectThread: (threadId: string) => void;
  onOpenStats?: () => void;
  onOpenSettings?: () => void;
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

function statusBadgeStyle(
  status: ThreadStatus,
): { label: string; bg: string; fg: string; border: string } {
  switch (status) {
    case 'waiting_approval':
      return {
        label: 'APPROVAL',
        bg: COLORS.warningDim,
        fg: COLORS.warningText,
        border: COLORS.warning,
      };
    case 'running':
      return {
        label: 'RUNNING',
        bg: COLORS.successDim,
        fg: COLORS.successText,
        border: COLORS.success,
      };
    case 'error':
      return {
        label: 'ERROR',
        bg: COLORS.dangerDim,
        fg: COLORS.dangerText,
        border: COLORS.danger,
      };
    case 'interrupted':
      return {
        label: 'INTERRUPTED',
        bg: COLORS.surfaceElevated,
        fg: COLORS.textSecondary,
        border: COLORS.border,
      };
    case 'archived':
      return {
        label: 'ARCHIVED',
        bg: COLORS.surfaceElevated,
        fg: COLORS.textMuted,
        border: COLORS.border,
      };
    case 'idle':
    default:
      return {
        label: 'IDLE',
        bg: COLORS.surfaceElevated,
        fg: COLORS.textSecondary,
        border: COLORS.border,
      };
  }
}

function formatRelativeTime(tsMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function ThreadsScreen({
  state,
  refreshing,
  onRefresh,
  onReconnect,
  onSelectThread,
}: ThreadsScreenProps) {
  const pill = useMemo(() => deriveConnectionPill(state), [state]);
  const pillColors = pillColor(pill);

  const renderThread = ({ item }: { item: DerivedThread }) => {
    const badge = statusBadgeStyle(item.status);
    const metaLine = [item.repo, item.branch, item.provider].filter(Boolean).join(' · ');
    const approvalA11y =
      item.pendingApprovalCount > 0 ? `, ${item.pendingApprovalCount} pending approval` : '';

    return (
      <Pressable
        onPress={() => onSelectThread(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`${item.title}, status ${badge.label}${approvalA11y}`}
        style={({ pressed }) => [
          styles.threadCard,
          item.status === 'waiting_approval' && styles.threadCardAttention,
          pressed && styles.threadCardPressed,
        ]}
      >
        <View style={styles.threadHeader}>
          <Text style={styles.threadTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <View
            style={[
              styles.statusBadge,
              { backgroundColor: badge.bg, borderColor: badge.border },
            ]}
          >
            <Text style={[styles.statusBadgeText, { color: badge.fg }]}>{badge.label}</Text>
          </View>
        </View>

        <View style={styles.threadMetaRow}>
          <Text style={styles.threadMetaText} numberOfLines={1}>
            {metaLine || item.provider}
          </Text>
          <Text style={styles.threadTime}>{formatRelativeTime(item.lastActivityAt)}</Text>
        </View>

        {item.lastPreview ? (
          <Text style={styles.threadPreview} numberOfLines={2}>
            {item.lastPreview}
          </Text>
        ) : null}

        {item.pendingApprovalCount > 0 ? (
          <View style={styles.approvalStrip}>
            <Text style={styles.approvalStripText}>
              Waiting for host approval ({item.pendingApprovalCount} pending) — tap to inspect
            </Text>
          </View>
        ) : null}
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.topBar}>
        <View style={styles.hostBlock}>
          <Text style={styles.hostName} numberOfLines={1} ellipsizeMode="tail">
            {state.hostName ?? 'Host Daemon'}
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
          {pill === 'Reconnecting' || pill === 'Host Asleep' ? (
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
            onPress={onRefresh}
            disabled={refreshing}
            hitSlop={5}
            accessibilityRole="button"
            accessibilityLabel="Refresh threads"
            accessibilityState={{ disabled: refreshing, busy: refreshing }}
            style={({ pressed }) => [
              styles.actionChip,
              refreshing && styles.actionChipDisabled,
              pressed && !refreshing && styles.actionChipPressed,
            ]}
          >
            {refreshing ? (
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

      <View
        style={styles.countsRow}
        accessibilityLabel={`Thread status counts: ${state.counts.waitingApproval} approval, ${state.counts.running} running, ${state.counts.error} error, ${state.counts.idle} idle`}
      >
        <View
          style={[
            styles.countTile,
            state.counts.waitingApproval > 0 && styles.countTileWarn,
          ]}
        >
          <Text
            style={[
              styles.countValue,
              state.counts.waitingApproval > 0 && styles.warnText,
            ]}
          >
            {state.counts.waitingApproval}
          </Text>
          <Text
            style={[
              styles.countLabel,
              state.counts.waitingApproval > 0 && styles.warnText,
            ]}
          >
            Approval
          </Text>
        </View>
        <View
          style={[
            styles.countTile,
            state.counts.running > 0 && styles.countTileSuccess,
          ]}
        >
          <Text
            style={[
              styles.countValue,
              state.counts.running > 0 && styles.successText,
            ]}
          >
            {state.counts.running}
          </Text>
          <Text
            style={[
              styles.countLabel,
              state.counts.running > 0 && styles.successText,
            ]}
          >
            Running
          </Text>
        </View>
        <View
          style={[
            styles.countTile,
            state.counts.error > 0 && styles.countTileDanger,
          ]}
        >
          <Text
            style={[
              styles.countValue,
              state.counts.error > 0 && styles.dangerText,
            ]}
          >
            {state.counts.error}
          </Text>
          <Text
            style={[
              styles.countLabel,
              state.counts.error > 0 && styles.dangerText,
            ]}
          >
            Error
          </Text>
        </View>
        <View style={styles.countTile}>
          <Text style={styles.countValue}>{state.counts.idle}</Text>
          <Text style={styles.countLabel}>Idle</Text>
        </View>
      </View>

      {state.lastError ? (
        <View style={styles.errorStrip}>
          <Text style={styles.errorStripText} numberOfLines={2}>
            {state.lastError}
          </Text>
        </View>
      ) : null}

      <FlatList
        data={state.threads}
        keyExtractor={(item) => item.id}
        renderItem={renderThread}
        contentContainerStyle={[
          styles.listContent,
          state.threads.length === 0 && styles.listContentEmpty,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={COLORS.accent}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>No active agent threads</Text>
            <Text style={styles.emptyHint}>
              Start a session on your host daemon or pull down to refresh.
            </Text>
            <View style={styles.emptyActions}>
              <Pressable
                onPress={onReconnect}
                accessibilityRole="button"
                accessibilityLabel="Reconnect to Host"
                style={({ pressed }) => [
                  styles.reconnectButton,
                  pressed && styles.reconnectButtonPressed,
                ]}
              >
                <Text style={styles.reconnectButtonText}>Reconnect to Host</Text>
              </Pressable>
            </View>
          </View>
        }
        ListFooterComponent={
          state.threads.length > 0 ? (
            <View style={styles.listFooter}>
              <Text style={styles.listFooterText}>
                Read-only monitor · No remote control from mobile
              </Text>
            </View>
          ) : undefined
        }
      />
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
  monitorTag: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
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
  countsRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  countTile: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    gap: 2,
  },
  countTileWarn: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
  },
  countTileSuccess: {
    backgroundColor: COLORS.successDim,
    borderColor: COLORS.success,
  },
  countTileDanger: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
  },
  countValue: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  countLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  warnText: {
    color: COLORS.warningText,
  },
  successText: {
    color: COLORS.successText,
  },
  dangerText: {
    color: COLORS.dangerText,
  },
  errorStrip: {
    marginHorizontal: 16,
    marginBottom: 10,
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
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 10,
  },
  listContentEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  threadCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 8,
  },
  threadCardAttention: {
    borderColor: COLORS.warning,
  },
  threadCardPressed: {
    backgroundColor: COLORS.surfaceHover,
    borderColor: COLORS.borderStrong,
  },
  threadHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  threadTitle: {
    flex: 1,
    minWidth: 0,
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  statusBadge: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  threadMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  threadMetaText: {
    flex: 1,
    minWidth: 0,
    color: COLORS.textMuted,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  threadTime: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  threadPreview: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  approvalStrip: {
    marginTop: 2,
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  approvalStripText: {
    color: COLORS.warningText,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyBox: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
    gap: 10,
  },
  emptyTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyHint: {
    color: COLORS.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyActions: {
    marginTop: 6,
  },
  reconnectButton: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  reconnectButtonPressed: {
    backgroundColor: COLORS.primaryPressed,
  },
  reconnectButtonText: {
    color: COLORS.primaryText,
    fontSize: 14,
    fontWeight: '700',
  },
  listFooter: {
    paddingTop: 6,
    paddingBottom: 6,
    alignItems: 'center',
  },
  listFooterText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
});

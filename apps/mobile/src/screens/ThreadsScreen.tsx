import { useMemo } from 'react';
import {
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
  onOpenStats: () => void;
  onOpenSettings: () => void;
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

function statusBadgeStyle(status: ThreadStatus): { label: string; bg: string; fg: string } {
  switch (status) {
    case 'waiting_approval':
      return { label: 'APPROVAL', bg: COLORS.warningDim, fg: COLORS.warning };
    case 'running':
      return { label: 'RUNNING', bg: COLORS.successDim, fg: COLORS.success };
    case 'error':
      return { label: 'ERROR', bg: COLORS.dangerDim, fg: COLORS.danger };
    case 'interrupted':
      return { label: 'INTERRUPTED', bg: COLORS.surfaceElevated, fg: COLORS.textSecondary };
    case 'archived':
      return { label: 'ARCHIVED', bg: COLORS.surfaceElevated, fg: COLORS.textMuted };
    case 'idle':
    default:
      return { label: 'IDLE', bg: COLORS.surfaceElevated, fg: COLORS.textSecondary };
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
  onOpenStats,
  onOpenSettings,
}: ThreadsScreenProps) {
  const pill = useMemo(() => deriveConnectionPill(state), [state]);
  const pillColors = pillColor(pill);

  const renderThread = ({ item }: { item: DerivedThread }) => {
    const badge = statusBadgeStyle(item.status);
    return (
      <Pressable
        onPress={() => onSelectThread(item.id)}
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
          <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.statusBadgeText, { color: badge.fg }]}>{badge.label}</Text>
          </View>
        </View>

        <View style={styles.threadMetaRow}>
          <Text style={styles.threadMetaText} numberOfLines={1}>
            {[item.repo, item.branch, item.provider].filter(Boolean).join(' · ')}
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
          <Text style={styles.hostName} numberOfLines={1}>
            {state.hostName ?? 'Host Daemon'}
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
          <Pressable onPress={onOpenStats} style={styles.actionChip}>
            <Text style={styles.actionChipText}>Stats</Text>
          </Pressable>
          {pill === 'Reconnecting' || pill === 'Host Asleep' ? (
            <Pressable onPress={onReconnect} style={styles.actionChip}>
              <Text style={styles.actionChipText}>Reconnect</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={onOpenSettings} style={styles.actionChip}>
            <Text style={styles.actionChipText}>Settings</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.countsRow}>
        <View style={styles.countTile}>
          <Text style={[styles.countValue, state.counts.waitingApproval > 0 && styles.warnText]}>
            {state.counts.waitingApproval}
          </Text>
          <Text style={styles.countLabel}>Approval</Text>
        </View>
        <View style={styles.countTile}>
          <Text style={[styles.countValue, state.counts.running > 0 && styles.successText]}>
            {state.counts.running}
          </Text>
          <Text style={styles.countLabel}>Running</Text>
        </View>
        <View style={styles.countTile}>
          <Text style={[styles.countValue, state.counts.error > 0 && styles.dangerText]}>
            {state.counts.error}
          </Text>
          <Text style={styles.countLabel}>Error</Text>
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
        contentContainerStyle={styles.listContent}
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
            <Pressable onPress={onReconnect} style={styles.reconnectButton}>
              <Text style={styles.reconnectButtonText}>Reconnect to Host</Text>
            </Pressable>
          </View>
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
    gap: 8,
  },
  actionChip: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  actionChipText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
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
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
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
    marginTop: 2,
  },
  warnText: {
    color: COLORS.warning,
  },
  successText: {
    color: COLORS.success,
  },
  dangerText: {
    color: COLORS.danger,
  },
  errorStrip: {
    marginHorizontal: 16,
    marginBottom: 8,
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
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 10,
  },
  threadCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 6,
  },
  threadCardAttention: {
    borderColor: COLORS.warning,
  },
  threadCardPressed: {
    opacity: 0.82,
  },
  threadHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  threadTitle: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  statusBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  threadMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  threadMetaText: {
    flex: 1,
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
    lineHeight: 18,
  },
  approvalStrip: {
    marginTop: 4,
    backgroundColor: COLORS.warningDim,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  approvalStripText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyBox: {
    marginTop: 48,
    alignItems: 'center',
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  emptyHint: {
    color: COLORS.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  reconnectButton: {
    marginTop: 6,
    backgroundColor: COLORS.accentDim,
    borderColor: COLORS.accent,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  reconnectButtonText: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: '700',
  },
});

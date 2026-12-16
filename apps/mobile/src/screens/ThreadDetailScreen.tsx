import { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ServerEventFrame } from '@hextrail/protocol';
import { extractDiffsFromEvents, type DiffFile, type DiffLine } from '../lib/diff.js';
import type { DerivedThread, PendingApproval } from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface ThreadDetailScreenProps {
  thread: DerivedThread | null;
  events: ServerEventFrame[];
  pendingApprovals: PendingApproval[];
  connected: boolean;
  onBack: () => void;
}

type DetailTab = 'stream' | 'diff';

function formatEventBody(event: ServerEventFrame): string {
  const data = event.data;
  if (typeof data.text === 'string') return data.text;
  if (typeof data.delta === 'string') return data.delta;
  if (typeof data.chunk === 'string') return data.chunk;
  if (typeof data.message === 'string') return data.message;
  if (event.kind === 'status_change' && typeof data.status === 'string') {
    return `Status changed to ${data.status}`;
  }
  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return String(data);
  }
}

function formatApprovalInput(input: unknown): string {
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

function eventKindColor(kind: ServerEventFrame['kind']): string {
  switch (kind) {
    case 'user_prompt':
      return COLORS.accentText;
    case 'assistant_delta':
      return COLORS.textPrimary;
    case 'tool_call':
    case 'tool_result':
      return COLORS.purple;
    case 'approval_requested':
      return COLORS.warningText;
    case 'approval_resolved':
      return COLORS.successText;
    case 'error':
      return COLORS.dangerText;
    default:
      return COLORS.textMuted;
  }
}

function diffLineStyle(kind: DiffLine['kind']) {
  switch (kind) {
    case 'add':
      return { bg: COLORS.diffAddBg, fg: COLORS.diffAddText };
    case 'del':
      return { bg: COLORS.diffDelBg, fg: COLORS.diffDelText };
    case 'hunk':
      return { bg: COLORS.diffHunkBg, fg: COLORS.diffHunkText };
    case 'meta':
      return { bg: COLORS.surfaceElevated, fg: COLORS.textMuted };
    default:
      return { bg: 'transparent', fg: COLORS.textSecondary };
  }
}

export function ThreadDetailScreen({
  thread,
  events,
  pendingApprovals,
  connected,
  onBack,
}: ThreadDetailScreenProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('stream');

  const diffs: DiffFile[] = useMemo(() => extractDiffsFromEvents(events), [events]);
  const activeApproval = pendingApprovals[0] ?? null;

  const renderEvent = ({ item }: { item: ServerEventFrame }) => {
    const accent = eventKindColor(item.kind);
    return (
      <View style={styles.eventCard}>
        <View style={styles.eventHeader}>
          <Text style={[styles.eventKind, { color: accent }]}>{item.kind}</Text>
          <Text style={styles.eventSeq}>#{item.seq}</Text>
        </View>
        <Text style={styles.eventBody} selectable>
          {formatEventBody(item)}
        </Text>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Pressable
          onPress={onBack}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Back to Threads"
          style={({ pressed }) => [
            styles.backButton,
            pressed && styles.backButtonPressed,
          ]}
        >
          <Text style={styles.backButtonText}>‹ Threads</Text>
        </Pressable>
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            {thread?.title ?? 'Thread'}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {thread ? `${thread.status} · ${thread.provider}` : 'disconnected'} · view-only
          </Text>
        </View>
        <View style={styles.readOnlyBadge}>
          <Text style={styles.readOnlyBadgeText}>READ-ONLY</Text>
        </View>
      </View>

      <View style={styles.segmentContainer} accessibilityRole="tablist">
        <Pressable
          onPress={() => setActiveTab('stream')}
          accessibilityRole="tab"
          accessibilityState={{ selected: activeTab === 'stream' }}
          accessibilityLabel={`Stream, ${events.length} events`}
          style={({ pressed }) => [
            styles.segmentButton,
            activeTab === 'stream' && styles.segmentActive,
            pressed && activeTab !== 'stream' && styles.segmentPressed,
          ]}
        >
          <Text
            style={[styles.segmentText, activeTab === 'stream' && styles.segmentTextActive]}
          >
            Stream ({events.length})
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveTab('diff')}
          accessibilityRole="tab"
          accessibilityState={{ selected: activeTab === 'diff' }}
          accessibilityLabel={`Diff, ${diffs.length} ${diffs.length === 1 ? 'file' : 'files'}`}
          style={({ pressed }) => [
            styles.segmentButton,
            activeTab === 'diff' && styles.segmentActive,
            pressed && activeTab !== 'diff' && styles.segmentPressed,
          ]}
        >
          <Text style={[styles.segmentText, activeTab === 'diff' && styles.segmentTextActive]}>
            Diff ({diffs.length} {diffs.length === 1 ? 'file' : 'files'})
          </Text>
        </Pressable>
      </View>

      {activeApproval ? (
        <View style={styles.pendingApprovalBanner}>
          <View style={styles.approvalHeaderRow}>
            <Text style={styles.approvalTitle} numberOfLines={1}>
              Waiting for host approval · {activeApproval.tool}
            </Text>
            <View style={styles.approvalBadges}>
              <View style={styles.pendingCountBadge}>
                <Text style={styles.pendingCountText}>
                  {pendingApprovals.length} pending
                </Text>
              </View>
              <View
                style={[
                  styles.riskBadge,
                  activeApproval.riskLevel === 'high'
                    ? styles.riskHigh
                    : activeApproval.riskLevel === 'medium'
                      ? styles.riskMedium
                      : styles.riskLow,
                ]}
              >
                <Text
                  style={[
                    styles.riskBadgeText,
                    activeApproval.riskLevel === 'high'
                      ? styles.riskHighText
                      : activeApproval.riskLevel === 'medium'
                        ? styles.riskMediumText
                        : styles.riskLowText,
                  ]}
                >
                  {activeApproval.riskLevel.toUpperCase()}
                </Text>
              </View>
            </View>
          </View>

          <Text style={styles.approvalCode} numberOfLines={4} selectable>
            {formatApprovalInput(activeApproval.input)}
          </Text>

          {activeApproval.reason ? (
            <Text style={styles.approvalReason} numberOfLines={2}>
              {activeApproval.reason}
            </Text>
          ) : null}

          <Text style={styles.approvalNotice}>
            View-only monitor — resolve this approval on your host or in T3 Code.
            {pendingApprovals.length > 1
              ? ` (+${pendingApprovals.length - 1} more pending)`
              : ''}
          </Text>
        </View>
      ) : null}

      {activeTab === 'stream' ? (
        <FlatList
          data={events}
          keyExtractor={(item) => `${item.threadId}:${item.seq}:${item.globalId}`}
          renderItem={renderEvent}
          contentContainerStyle={[
            styles.streamContent,
            events.length === 0 && styles.emptyListContent,
          ]}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>No events yet</Text>
              <Text style={styles.emptyText}>No events received for this thread yet.</Text>
            </View>
          }
        />
      ) : (
        <ScrollView
          contentContainerStyle={[
            styles.diffScroll,
            diffs.length === 0 && styles.emptyListContent,
          ]}
        >
          {diffs.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>No diffs recorded</Text>
              <Text style={styles.emptyText}>No unified diffs recorded in this thread.</Text>
            </View>
          ) : (
            diffs.map((file) => (
              <View key={file.path} style={styles.diffFileCard}>
                <View style={styles.diffFileHeader}>
                  <Text style={styles.diffFilePath} numberOfLines={1}>
                    {file.path}
                  </Text>
                  <Text style={styles.diffFileStats}>
                    <Text style={styles.diffAddStat}>+{file.additions}</Text>{' '}
                    <Text style={styles.diffDelStat}>-{file.deletions}</Text>
                  </Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View>
                    {file.lines.map((line, idx) => {
                      const colors = diffLineStyle(line.kind);
                      return (
                        <View
                          key={`${file.path}:${idx}`}
                          style={[styles.diffLineRow, { backgroundColor: colors.bg }]}
                        >
                          <Text style={styles.diffLineNum}>
                            {line.oldLineNumber ?? ''}
                          </Text>
                          <Text style={styles.diffLineNum}>
                            {line.newLineNumber ?? ''}
                          </Text>
                          <Text style={[styles.diffLineText, { color: colors.fg }]}>
                            {line.text}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </ScrollView>
              </View>
            ))
          )}
        </ScrollView>
      )}

      <View style={styles.readOnlyFooter}>
        <Text style={styles.readOnlyFooterText}>
          {connected
            ? 'Read-only monitor · No remote control from mobile'
            : 'Offline — waiting to reconnect to host stream'}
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
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  backButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
  },
  backButtonPressed: {
    backgroundColor: COLORS.surfaceHover,
    borderColor: COLORS.borderStrong,
  },
  backButtonText: {
    color: COLORS.accentText,
    fontSize: 13,
    fontWeight: '700',
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  readOnlyBadge: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  readOnlyBadgeText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  segmentContainer: {
    flexDirection: 'row',
    marginHorizontal: 14,
    marginVertical: 12,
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
  pendingApprovalBanner: {
    marginHorizontal: 14,
    marginBottom: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 8,
  },
  approvalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  approvalTitle: {
    flex: 1,
    minWidth: 0,
    color: COLORS.warningText,
    fontSize: 13,
    fontWeight: '700',
  },
  approvalBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pendingCountBadge: {
    backgroundColor: COLORS.warningDim,
    borderColor: COLORS.warning,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  pendingCountText: {
    color: COLORS.warningText,
    fontSize: 11,
    fontWeight: '800',
  },
  riskBadge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  riskHigh: {
    backgroundColor: COLORS.dangerDim,
  },
  riskMedium: {
    backgroundColor: COLORS.warningDim,
  },
  riskLow: {
    backgroundColor: COLORS.successDim,
  },
  riskBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  riskHighText: {
    color: COLORS.dangerText,
  },
  riskMediumText: {
    color: COLORS.warningText,
  },
  riskLowText: {
    color: COLORS.successText,
  },
  approvalCode: {
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    color: COLORS.textPrimary,
    fontFamily: MONO_FONT,
    fontSize: 12,
    lineHeight: 17,
  },
  approvalReason: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  approvalNotice: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  streamContent: {
    paddingHorizontal: 14,
    paddingBottom: 20,
    gap: 10,
  },
  emptyListContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  eventCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 6,
  },
  eventHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  eventKind: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    fontFamily: MONO_FONT,
  },
  eventSeq: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  eventBody: {
    color: COLORS.textPrimary,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: MONO_FONT,
  },
  diffScroll: {
    paddingHorizontal: 14,
    paddingBottom: 20,
    gap: 12,
  },
  diffFileCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
  },
  diffFileHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  diffFilePath: {
    flex: 1,
    minWidth: 0,
    color: COLORS.textPrimary,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  diffFileStats: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  diffAddStat: {
    color: COLORS.successText,
  },
  diffDelStat: {
    color: COLORS.dangerText,
  },
  diffLineRow: {
    flexDirection: 'row',
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  diffLineNum: {
    width: 34,
    color: COLORS.textMuted,
    fontFamily: MONO_FONT,
    fontSize: 11,
    textAlign: 'right',
    marginRight: 6,
  },
  diffLineText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
  },
  emptyBox: {
    paddingVertical: 48,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    textAlign: 'center',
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
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
});

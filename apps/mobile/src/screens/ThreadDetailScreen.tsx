import { useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ApprovalDecision, ServerEventFrame } from '@hextrail/protocol';
import { confirmApprovalDecision } from '../lib/biometrics.js';
import { extractDiffsFromEvents, type DiffFile, type DiffLine } from '../lib/diff.js';
import type { DerivedThread, PendingApproval } from '../lib/ws-controller.js';
import { COLORS, MONO_FONT } from '../theme.js';

export interface ThreadDetailScreenProps {
  thread: DerivedThread | null;
  events: ServerEventFrame[];
  pendingApprovals: PendingApproval[];
  connected: boolean;
  onBack: () => void;
  onSendPrompt: (text: string) => void;
  onResolveApproval: (
    approval: PendingApproval,
    decision: ApprovalDecision,
  ) => Promise<void> | void;
  onInterrupt: () => void;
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
      return COLORS.accent;
    case 'assistant_delta':
      return COLORS.textPrimary;
    case 'tool_call':
    case 'tool_result':
      return COLORS.purple;
    case 'approval_requested':
      return COLORS.warning;
    case 'approval_resolved':
      return COLORS.success;
    case 'error':
      return COLORS.danger;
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
  onSendPrompt,
  onResolveApproval,
  onInterrupt,
}: ThreadDetailScreenProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('stream');
  const [promptText, setPromptText] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const diffs: DiffFile[] = useMemo(() => extractDiffsFromEvents(events), [events]);
  const activeApproval = pendingApprovals[0] ?? null;

  const handleSend = useCallback(() => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setActionError(null);
    try {
      onSendPrompt(trimmed);
      setPromptText('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send prompt');
    }
  }, [onSendPrompt, promptText]);

  const handleDecision = useCallback(
    async (approval: PendingApproval, decision: ApprovalDecision) => {
      setActionError(null);
      setResolvingId(approval.approvalId);
      try {
        const confirmation = await confirmApprovalDecision({
          riskLevel: approval.riskLevel,
          tool: approval.tool,
          decision,
        });
        if (!confirmation.allowed) {
          setActionError(confirmation.reason ?? 'Biometric confirmation required');
          return;
        }
        await onResolveApproval(approval, decision);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to resolve approval');
      } finally {
        setResolvingId(null);
      }
    },
    [onResolveApproval],
  );

  const handleInterrupt = useCallback(() => {
    setActionError(null);
    try {
      onInterrupt();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to interrupt thread');
    }
  }, [onInterrupt]);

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
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.topBar}>
          <Pressable onPress={onBack} style={styles.backButton}>
            <Text style={styles.backButtonText}>‹ Threads</Text>
          </Pressable>
          <View style={styles.titleBlock}>
            <Text style={styles.title} numberOfLines={1}>
              {thread?.title ?? 'Thread'}
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {thread ? `${thread.status} · ${thread.provider}` : 'disconnected'}
            </Text>
          </View>
        </View>

        <View style={styles.segmentContainer}>
          <Pressable
            onPress={() => setActiveTab('stream')}
            style={[styles.segmentButton, activeTab === 'stream' && styles.segmentActive]}
          >
            <Text
              style={[styles.segmentText, activeTab === 'stream' && styles.segmentTextActive]}
            >
              Stream ({events.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setActiveTab('diff')}
            style={[styles.segmentButton, activeTab === 'diff' && styles.segmentActive]}
          >
            <Text style={[styles.segmentText, activeTab === 'diff' && styles.segmentTextActive]}>
              Diff ({diffs.length} {diffs.length === 1 ? 'file' : 'files'})
            </Text>
          </Pressable>
        </View>

        {actionError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>{actionError}</Text>
          </View>
        ) : null}

        {activeTab === 'stream' ? (
          <FlatList
            data={events}
            keyExtractor={(item) => `${item.threadId}:${item.seq}:${item.globalId}`}
            renderItem={renderEvent}
            contentContainerStyle={styles.streamContent}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>No events received for this thread yet.</Text>
              </View>
            }
          />
        ) : (
          <ScrollView contentContainerStyle={styles.diffScroll}>
            {diffs.length === 0 ? (
              <View style={styles.emptyBox}>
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

        <View style={styles.promptBar}>
          <TextInput
            style={styles.promptInput}
            value={promptText}
            onChangeText={setPromptText}
            placeholder={connected ? 'Send prompt to agent…' : 'Offline — reconnect to send'}
            placeholderTextColor={COLORS.textMuted}
            editable={connected}
            onSubmitEditing={handleSend}
            returnKeyType="send"
          />
          <Pressable
            onPress={handleSend}
            disabled={!connected || promptText.trim().length === 0}
            style={[
              styles.sendButton,
              (!connected || promptText.trim().length === 0) && styles.disabledButton,
            ]}
          >
            <Text style={styles.sendButtonText}>Send</Text>
          </Pressable>
        </View>

        {activeApproval ? (
          <View style={styles.stickyApprovalBar}>
            <View style={styles.approvalHeaderRow}>
              <Text style={styles.approvalTitle} numberOfLines={1}>
                Approve `{activeApproval.tool}`?
              </Text>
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
                <Text style={styles.riskBadgeText}>
                  {activeApproval.riskLevel.toUpperCase()} RISK
                </Text>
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

            <View style={styles.approvalActions}>
              <Pressable
                onPress={() => void handleDecision(activeApproval, 'reject')}
                disabled={resolvingId !== null}
                style={[styles.rejectButton, resolvingId !== null && styles.disabledButton]}
              >
                <Text style={styles.rejectButtonText}>Reject</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleDecision(activeApproval, 'approve')}
                disabled={resolvingId !== null || !connected}
                style={[
                  styles.approveButton,
                  (resolvingId !== null || !connected) && styles.disabledButton,
                ]}
              >
                <Text style={styles.approveButtonText}>
                  {activeApproval.riskLevel === 'high' ? 'Approve (Biometric)' : 'Approve'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : thread?.status === 'running' ? (
          <View style={styles.stickyInterruptBar}>
            <Pressable
              onPress={handleInterrupt}
              disabled={!connected}
              style={[styles.interruptButton, !connected && styles.disabledButton]}
            >
              <Text style={styles.interruptButtonText}>Interrupt Running Thread</Text>
            </Pressable>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  flex: {
    flex: 1,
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
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceElevated,
  },
  backButtonText: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  titleBlock: {
    flex: 1,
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
  segmentContainer: {
    flexDirection: 'row',
    margin: 12,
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
  errorBanner: {
    marginHorizontal: 12,
    marginBottom: 8,
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  errorBannerText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  streamContent: {
    paddingHorizontal: 12,
    paddingBottom: 16,
    gap: 8,
  },
  eventCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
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
    paddingHorizontal: 12,
    paddingBottom: 16,
    gap: 12,
  },
  diffFileCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  diffFileHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: COLORS.surfaceElevated,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  diffFilePath: {
    flex: 1,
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
    color: COLORS.success,
  },
  diffDelStat: {
    color: COLORS.danger,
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
    paddingVertical: 44,
    alignItems: 'center',
  },
  emptyText: {
    color: COLORS.textMuted,
    fontSize: 13,
  },
  promptBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.surface,
    gap: 8,
  },
  promptInput: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    color: COLORS.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  sendButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  sendButtonText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  disabledButton: {
    opacity: 0.45,
  },
  stickyApprovalBar: {
    backgroundColor: COLORS.surfaceElevated,
    borderTopWidth: 2,
    borderTopColor: COLORS.warning,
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
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  riskBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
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
    color: COLORS.textPrimary,
    fontSize: 10,
    fontWeight: '800',
  },
  approvalCode: {
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    color: COLORS.textPrimary,
    fontFamily: MONO_FONT,
    fontSize: 12,
  },
  approvalReason: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  approvalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  rejectButton: {
    flex: 1,
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  rejectButtonText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: '700',
  },
  approveButton: {
    flex: 1.5,
    backgroundColor: COLORS.success,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  approveButtonText: {
    color: '#062016',
    fontSize: 14,
    fontWeight: '800',
  },
  stickyInterruptBar: {
    backgroundColor: COLORS.surfaceElevated,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    padding: 12,
  },
  interruptButton: {
    backgroundColor: COLORS.dangerDim,
    borderColor: COLORS.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  interruptButtonText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: '700',
  },
});

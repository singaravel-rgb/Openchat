'use client';

import { useState, useEffect, useCallback, useRef, useMemo, Fragment } from 'react';
import { useParams, useRouter, usePathname, useSearchParams } from 'next/navigation';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { Badge } from '@/components/Badge';
import { Avatar } from '@/components/Avatar';
import { AuthenticatedImage } from '@/components/AuthenticatedImage';
import { format, formatDistanceToNow, isValid, parseISO } from 'date-fns';
import {
  formatCompactTimestamp,
  getPreferredTimeZone,
  getStoredTimeZonePreference,
  setPreferredTimeZone,
  getTimeZoneShortLabel,
  TIMEZONE_OPTIONS,
} from '@/lib/dateFormat';
import type { ConversationListItem, Message, CannedResponse, Attachment, ConversationCustomFieldValue, GlobalNoteResponse, ConversationLinkItem } from '@/lib/types';
import { conversationApi, agentApi, attachmentApi, adminApi, cannedResponseApi, tagApi } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';

const QUEUE_OPTIONS = [
  { value: 'inbox', label: 'Inbox' },
  { value: 'pending', label: 'Pending' },
  { value: 'assigned', label: 'Assigned to Me' },
  { value: 'unassigned', label: 'Unassigned' },
  { value: 'waiting', label: 'Waiting on Customer' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'resolved', label: 'Resolved' },
] as const;

type QueueValue = 'inbox' | 'pending' | 'assigned' | 'unassigned' | 'waiting' | 'on_hold' | 'resolved';

interface ThreePanelWorkspaceProps {
  userRole: 'customer' | 'agent' | 'admin';
  userId: number;
}

// Admin filter types
interface AdminFilters {
  status: string;
  handling?: string;
  filter?: string;
  agent_id: string;
  customer_id: string;
  q: string;
}

const cleanDemoPrefix = (content: string): string => {
  if (content.startsWith('[DEMO AI]')) {
    return content.replace('[DEMO AI]', '').trim();
  }
  return content;
};

const senderInfo = (message: Message) => {
  switch (message.sender_type) {
    case 'customer': return { name: 'Customer', color: 'bg-slate-500', align: 'left' as const };
    case 'agent': return { name: 'Agent', color: 'bg-blue-600', align: 'right' as const };
    case 'ai': return { name: 'AI Assistant', color: 'bg-purple-500', align: 'left' as const };
    case 'system': return { name: 'System', color: 'bg-orange-500', align: 'left' as const };
    default: return { name: 'Unknown', color: 'bg-slate-500', align: 'left' as const };
  }
};

const getStatusBadgeVariant = (status: string) => {
  switch (status) {
    case 'resolved': return 'success'; // Green
    case 'closed': return 'default'; // Slate / Gray
    case 'open': return 'info'; // Sky / Cyan
    case 'assigned': case 'human_handling': return 'primary'; // Blue
    case 'pending': case 'waiting_on_customer': case 'on_hold': return 'warning'; // Amber / Orange
    case 'ai_handling': return 'ai'; // Purple
    default: return 'default';
  }
};

const getPriorityBadgeVariant = (priority: string) => {
  switch (priority) {
    case 'urgent': return 'danger';
    case 'high': return 'warning';
    case 'normal': return 'primary';
    case 'low': return 'info';
    default: return 'default';
  }
};

const withAuthToken = (url: string): string => {
  if (!url || typeof window === 'undefined') return url;
  if (url.includes('token=')) return url;
  const token = window.localStorage.getItem('access_token');
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
};

const formatTimestamp = (dateString: string | null | undefined, tz?: string): string => {
  return formatCompactTimestamp(dateString, tz);
};

const formatFullTimestamp = (dateString: string | null | undefined, tz?: string): string => {
  return formatCompactTimestamp(dateString, tz);
};

export default function ThreePanelWorkspace({ userRole, userId }: ThreePanelWorkspaceProps) {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams();
  const searchParams = useSearchParams();

  // Layout state
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightDetailsSection, setRightDetailsSection] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<'all' | 'unassigned' | 'pending' | 'waiting' | 'on_hold' | 'ai'>('all');
  const [showEmojiMenu, setShowEmojiMenu] = useState(false);
  const [showCannedMenu, setShowCannedMenu] = useState(false);
  const [showKnowledgeMenu, setShowKnowledgeMenu] = useState(false);

  // Data state
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [customFields, setCustomFields] = useState<ConversationCustomFieldValue[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<ConversationListItem | null>(null);
  const [queue, setQueue] = useState<QueueValue>('inbox');
  const [searchTerm, setSearchTerm] = useState('');
  // Admin advanced filters
  const [adminFilters, setAdminFilters] = useState<AdminFilters>({
    status: searchParams?.get('status') || '',
    handling: searchParams?.get('handling') || '',
    filter: searchParams?.get('filter') || '',
    agent_id: '',
    customer_id: '',
    q: '',
  });

  const [conversationLastReadAt, setConversationLastReadAt] = useState<string | null>(null);
  const [conversationLastReadMsgId, setConversationLastReadMsgId] = useState<number | null>(null);

  useEffect(() => {
    const statusParam = searchParams?.get('status');
    const handlingParam = searchParams?.get('handling');
    const filterParam = searchParams?.get('filter');
    if (statusParam !== null || handlingParam !== null || filterParam !== null) {
      setAdminFilters(prev => ({
        ...prev,
        status: statusParam || '',
        handling: handlingParam || '',
        filter: filterParam || '',
      }));
    }
  }, [searchParams]);
  const [messageInput, setMessageInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isInternal, setIsInternal] = useState(false);
  const [cannedSearch, setCannedSearch] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;
  const [serverTotalCount, setServerTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const loadingConversationsInFlightRef = useRef(false);
  const listRequestSeqRef = useRef(0);
  const [isLoadingConversation, setIsLoadingConversation] = useState(false);
  const [showDetailSkeleton, setShowDetailSkeleton] = useState(false);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [preselectedId, setPreselectedId] = useState<number | null>(() => {
    const raw = (params as Record<string, string | string[]> | null)?.id;
    const value = Array.isArray(raw) ? raw[0] : raw;
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const cidParam = searchParams?.get('cid');
    const parsedCid = cidParam ? Number(cidParam) : NaN;
    return Number.isFinite(parsedCid) && parsedCid > 0 ? parsedCid : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assignAgentId, setAssignAgentId] = useState<string>('');
  const [assignNote, setAssignNote] = useState('');
  const [showResolveModal, setShowResolveModal] = useState(false);
  const [resolveDetails, setResolveDetails] = useState('');
  const [showPriorityModal, setShowPriorityModal] = useState(false);
  const [newPriority, setNewPriority] = useState<string>('normal');
  const [showTagModal, setShowTagModal] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [agents, setAgents] = useState<Array<{
    id: number;
    full_name: string;
    email: string;
    is_available?: boolean;
    is_online?: boolean;
    is_approved?: boolean;
    availability_status?: 'available' | 'busy' | 'offline';
    effective_status?: 'available' | 'busy' | 'offline';
    admin_forced_offline?: boolean;
    last_heartbeat_at?: string | null;
    active_conversations?: number;
    max_conversations?: number;
    capacity_remaining?: number;
  }>>([]);
  const [copiedChatId, setCopiedChatId] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'subject' | 'priority_desc' | 'priority_asc'>('newest');
  const [priorityFilter, setPriorityFilter] = useState<string>('');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [availableTags, setAvailableTags] = useState<import('@/lib/types').TagItem[]>([]);

  useEffect(() => {
    tagApi.list(true).then(setAvailableTags).catch(() => {});
  }, []);
  const [aiSuggestion, setAiSuggestion] = useState<string | null>(null);
  const [isGeneratingSuggestion, setIsGeneratingSuggestion] = useState(false);
  const [showContactDetails, setShowContactDetails] = useState(false);
  const [showPropertiesDetails, setShowPropertiesDetails] = useState(false);
  const [showTimeLogs, setShowTimeLogs] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  const [assignmentHistory, setAssignmentHistory] = useState<Array<Record<string, unknown>>>([]);
  const [showGlobalNote, setShowGlobalNote] = useState(true);
  const [globalNote, setGlobalNote] = useState('');
  const [globalNoteDraft, setGlobalNoteDraft] = useState('');
  const [globalNoteUpdatedAt, setGlobalNoteUpdatedAt] = useState<string | null>(null);
  const [globalNoteUpdatedByName, setGlobalNoteUpdatedByName] = useState<string | null>(null);
  const [isEditingGlobalNote, setIsEditingGlobalNote] = useState(false);
  const [savingGlobalNote, setSavingGlobalNote] = useState(false);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [showSecondaryMenu, setShowSecondaryMenu] = useState(false);
  const [primaryFilter, setPrimaryFilter] = useState<'all' | 'ai' | 'me' | 'agent'>('all');
  const [selectedOtherAgentId, setSelectedOtherAgentId] = useState<string>('all');

  // Private note editing
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [editingNoteContent, setEditingNoteContent] = useState<string>('');
  const [savingNoteEdit, setSavingNoteEdit] = useState<boolean>(false);

  // Agent message undo (5-second window)
  const [undoMessage, setUndoMessage] = useState<{ id: number; timeLeft: number } | null>(null);

  // Mention autocomplete state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionTarget, setMentionTarget] = useState<'global_note' | 'message' | null>(null);
  const [mentionCursorIndex, setMentionCursorIndex] = useState<number>(0);
  const [isUploading, setIsUploading] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<{ file: File; source: 'attached' | 'pasted'; previewUrl?: string }[]>([]);
  const [exportTimezone, setExportTimezone] = useState<string>('Asia/Kolkata');
  const [showContactEdit, setShowContactEdit] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const conversationListRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const activeConversationIdRef = useRef<number | null>(null);
  const requestSeqRef = useRef<number>(0);
  const isNearBottomRef = useRef<boolean>(true);
  const draftsRef = useRef<Map<number, { text: string; isInternal: boolean }>>(new Map());
  const scrollPositionsRef = useRef<Map<number, number>>(new Map());
  const skeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendingRef = useRef<boolean>(false);
  const messageInputRef = useRef<string>('');
  const isInternalRef = useRef<boolean>(false);
  messageInputRef.current = messageInput;
  isInternalRef.current = isInternal;

  // Link & Merge state
  const [linkedConversations, setLinkedConversations] = useState<ConversationLinkItem[]>([]);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [linkTargetId, setLinkTargetId] = useState('');
  const [isLinking, setIsLinking] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [confirmCrossCustomer, setConfirmCrossCustomer] = useState(false);
  const [confirmMergeExplicit, setConfirmMergeExplicit] = useState(false);
  const [isMerging, setIsMerging] = useState(false);

  // Composer expansion & floating message indicator
  const [isComposerExpanded, setIsComposerExpanded] = useState(false);
  const [hasUnseenNewMessage, setHasUnseenNewMessage] = useState(false);
  const prevMessageCountRef = useRef(0);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  // Export Modal state
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'xlsx'>('csv');
  const [exportDateFrom, setExportDateFrom] = useState('');
  const [exportDateTo, setExportDateTo] = useState('');
  const [exportFields, setExportFields] = useState<string[]>([
    'chat_id', 'subject', 'status', 'priority', 'customer_name', 'customer_email', 'assigned_agent_name', 'created_at', 'transcript'
  ]);
  const [isExporting, setIsExporting] = useState(false);

  // Escape key global dismissal listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowSecondaryMenu(false);
        setShowStatusMenu(false);
        setShowCannedMenu(false);
        setShowEmojiMenu(false);
        setShowKnowledgeMenu(false);
        setShowLinkModal(false);
        setShowMergeModal(false);
        setShowExportModal(false);
        setPreviewImageUrl(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (messages.length > prevMessageCountRef.current) {
      if (!isNearBottomRef.current && prevMessageCountRef.current > 0) {
        setHasUnseenNewMessage(true);
      }
    }
    prevMessageCountRef.current = messages.length;
  }, [messages.length]);

  // Determine current queue from URL
  const currentQueueFromUrl = useMemo(() => {
    if (pathname === '/agent' || pathname === '/agent/inbox') return 'inbox';
    if (pathname === '/agent/pending') return 'pending';
    if (pathname === '/agent/assigned') return 'assigned';
    if (pathname === '/agent/unassigned') return 'unassigned';
    if (pathname === '/agent/resolved') return 'resolved';
    return 'inbox';
  }, [pathname]);

  // Sync queue with URL
  useEffect(() => {
    if (queue !== currentQueueFromUrl) {
      setQueue(currentQueueFromUrl);
    }
  }, [currentQueueFromUrl, queue]);

  // Load agents
  const loadAgents = useCallback(async () => {
    try {
      const data = await agentApi.listAgents();
      setAgents(data);
    } catch {
      // Silent fail
    }
  }, []);

  // Reset to page 1 when filters or search change
  useEffect(() => {
    setCurrentPage(1);
  }, [queue, searchTerm, adminFilters.status, adminFilters.handling, adminFilters.filter, adminFilters.agent_id, adminFilters.customer_id, adminFilters.q, priorityFilter, tagFilter, sortBy, primaryFilter, selectedOtherAgentId]);

  // Load conversations for current queue & page
  const loadConversations = useCallback(async (isRetry = false, isBackground = false) => {
    if (isBackground && loadingConversationsInFlightRef.current) return;
    if (isBackground && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    loadingConversationsInFlightRef.current = true;
    const seq = ++listRequestSeqRef.current;
    if (isRetry) {
      setRetryCount(c => c + 1);
    } else if (!isBackground) {
      setIsLoading(true);
      setError(null);
      setRetryCount(0);
    }
    try {
      const effectiveHandling =
        adminFilters.handling || (primaryFilter === 'ai' ? 'ai' : undefined);
      const effectiveAgentId =
        adminFilters.agent_id
          ? parseInt(adminFilters.agent_id, 10)
          : primaryFilter === 'me' && userRole === 'admin'
          ? userId
          : primaryFilter === 'agent' && selectedOtherAgentId !== 'all' && userRole === 'admin'
          ? parseInt(selectedOtherAgentId, 10)
          : undefined;

      if (userRole === 'admin') {
        const res = await adminApi.listConversationsPaginated({
          status: adminFilters.status || undefined,
          handling: effectiveHandling,
          filter: adminFilters.filter || undefined,
          agent_id: effectiveAgentId,
          customer_id: adminFilters.customer_id ? parseInt(adminFilters.customer_id, 10) : undefined,
          priority: priorityFilter || undefined,
          tag: tagFilter || undefined,
          sort_by: sortBy,
          q: adminFilters.q || undefined,
          page: currentPage,
          page_size: pageSize,
        });
        if (seq !== listRequestSeqRef.current) return;
        setConversations(res.items);
        setServerTotalCount(res.total_count);
        setTotalPages(res.total_pages);
      } else if (userRole === 'agent') {
        const effectiveQueue = primaryFilter === 'me' ? 'assigned' : queue;
        const res = await agentApi.listConversationsPaginated({
          queue: effectiveQueue,
          handling: effectiveHandling,
          priority: priorityFilter || undefined,
          tag: tagFilter || undefined,
          sort_by: sortBy,
          q: searchTerm || undefined,
          page: currentPage,
          page_size: pageSize,
        });
        if (seq !== listRequestSeqRef.current) return;
        setConversations(res.items);
        setServerTotalCount(res.total_count);
        setTotalPages(res.total_pages);
      } else {
        const data = await conversationApi.list();
        if (seq !== listRequestSeqRef.current) return;
        setConversations(data);
        setServerTotalCount(data.length);
        setTotalPages(1);
      }
      setIsReconnecting(false);
    } catch (err) {
      if (isBackground) {
        setIsReconnecting(true);
      } else {
        const errorMessage = err instanceof Error ? err.message : 'Failed to load conversations';
        setError(errorMessage);
        console.error('[ThreePanelWorkspace] Failed to load conversations:', err);
      }
    } finally {
      loadingConversationsInFlightRef.current = false;
      if (!isRetry && !isBackground) {
        setIsLoading(false);
      }
    }
  }, [userRole, userId, queue, searchTerm, adminFilters, priorityFilter, tagFilter, sortBy, primaryFilter, selectedOtherAgentId, currentPage, pageSize]);

  // Load single conversation detail
  const loadConversation = useCallback(async (id: number, silent = false) => {
    const seq = ++requestSeqRef.current;
    const prevId = activeConversationIdRef.current;
    const isSwitching = prevId !== id;

    if (isSwitching) {
      // Save previous conversation's draft and scroll position before switching
      if (prevId !== null) {
        if (messageInputRef.current.trim()) {
          draftsRef.current.set(prevId, { text: messageInputRef.current, isInternal: isInternalRef.current });
        } else {
          draftsRef.current.delete(prevId);
        }
        if (messagesContainerRef.current) {
          scrollPositionsRef.current.set(prevId, messagesContainerRef.current.scrollTop);
        }
      }

      // Restore draft for target conversation (or clear composer)
      const savedDraft = draftsRef.current.get(id);
      setMessageInput(savedDraft ? savedDraft.text : '');
      setIsInternal(savedDraft ? savedDraft.isInternal : false);

      // Clear stale content immediately so previous conversation's messages never flash
      setMessages([]);
      setAttachments([]);
      setCustomFields([]);
      setAssignmentHistory([]);
      setLinkedConversations([]);
      setGlobalNote('');
      setGlobalNoteDraft('');
      setGlobalNoteUpdatedAt(null);
      setGlobalNoteUpdatedByName(null);
      setIsEditingGlobalNote(false);
      setAiSuggestion(null);
      setHasUnseenNewMessage(false);
    }

    activeConversationIdRef.current = id;
    setConversationError(null);
    setError(null);

    if (!silent) {
      setIsLoadingConversation(true);
      if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
      if (isSwitching) {
        skeletonTimerRef.current = setTimeout(() => {
          if (requestSeqRef.current === seq) {
            setShowDetailSkeleton(true);
          }
        }, 120);
      }
    }

    try {
      let detail;
      if (userRole === 'admin') {
        detail = await adminApi.getConversation(id);
      } else if (userRole === 'agent') {
        detail = await agentApi.getConversation(id);
      } else {
        detail = await conversationApi.get(id);
      }

      // Drop stale responses if user switched conversations quickly
      if (seq !== requestSeqRef.current || activeConversationIdRef.current !== id) {
        return;
      }

      if (skeletonTimerRef.current) {
        clearTimeout(skeletonTimerRef.current);
        skeletonTimerRef.current = null;
      }
      setShowDetailSkeleton(false);

      const fromDetail: ConversationListItem = {
        id: detail.id,
        chat_id: (detail as any).chat_id,
        customer_id: detail.customer_id,
        assigned_agent_id: detail.assigned_agent_id ?? null,
        assigned_agent_name: detail.assigned_agent_name ?? null,
        subject: detail.subject ?? null,
        status: detail.status,
        channel: detail.channel ?? null,
        priority: detail.priority ?? 'normal',
        tags: detail.tags ?? [],
        resolution_details: detail.resolution_details ?? null,
        created_at: detail.created_at,
        updated_at: detail.updated_at,
        resolved_at: detail.resolved_at ?? null,
        closed_at: detail.closed_at ?? null,
        customer_last_read_at: detail.customer_last_read_at ?? null,
        agent_last_read_at: detail.agent_last_read_at ?? null,
        customer_name: detail.customer_name || 'Unknown Customer',
        customer_email: detail.customer_email || '',
        last_message: detail.last_message ?? null,
        last_message_at: detail.last_message_at ?? null,
        unread_count: detail.unread_count ?? 0,
        merged_into_id: detail.merged_into_id ?? null,
        version: (detail as any).version,
      };

      setSelectedConversation((prev) => ({ ...(prev?.id === id ? prev : {}), ...fromDetail }));
      setConversations((prev) => {
        const existing = prev.find((c) => c.id === id);
        if (!existing) {
          return [fromDetail, ...prev];
        }
        return prev.map((c) => (c.id === id ? { ...c, ...fromDetail } : c));
      });

      const msgs = detail.messages || [];
      setMessages(msgs);
      if (detail.attachments && detail.attachments.length > 0) {
        setAttachments(detail.attachments);
      } else {
        attachmentApi.list(id).then((list) => {
          if (activeConversationIdRef.current === id) setAttachments(list || []);
        }).catch(() => {});
      }
      setCustomFields(detail.custom_fields || []);
      setAssignmentHistory(detail.assignment_history || []);
      setGlobalNote(detail.global_note || '');
      setGlobalNoteDraft(detail.global_note || '');
      setGlobalNoteUpdatedAt(detail.global_note_updated_at || null);
      setGlobalNoteUpdatedByName(detail.global_note_updated_by_name || null);
      setLinkedConversations(detail.linked_conversations || []);
      setIsEditingGlobalNote(false);

      // Save last read info to compute unread separator
      setConversationLastReadAt(detail.user_last_read_at || detail.agent_last_read_at || null);
      setConversationLastReadMsgId(detail.last_read_message_id || null);

      // Restore saved scroll position when returning to a conversation, else scroll to bottom
      if (isSwitching) {
        const savedScroll = scrollPositionsRef.current.get(id);
        requestAnimationFrame(() => {
          const el = messagesContainerRef.current;
          if (!el) return;
          if (savedScroll !== undefined) {
            el.scrollTop = savedScroll;
            isNearBottomRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 150;
          } else {
            el.scrollTop = el.scrollHeight;
            isNearBottomRef.current = true;
          }
        });
      }

      // If conversation has unread messages, mark as read on server & clear unread_count locally
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
      if ((detail.unread_count ?? 0) > 0) {
        conversationApi.markAsRead(id, lastMsg?.id).catch(() => {});
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c)));
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        if (skeletonTimerRef.current) {
          clearTimeout(skeletonTimerRef.current);
          skeletonTimerRef.current = null;
        }
        setShowDetailSkeleton(false);
        const errorMessage = err instanceof Error ? err.message : 'Failed to load conversation';
        setConversationError(errorMessage);
        console.error('[ThreePanelWorkspace] Failed to load conversation:', err);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingConversation(false);
      }
    }
  }, [userRole]);

  useEffect(() => {
    if (!rightDetailsSection) return;
    if (rightDetailsSection === 'contact') {
      setShowContactDetails(true);
      setShowPropertiesDetails(false);
      setShowTimeLogs(false);
      setShowGlobalNote(false);
      setShowTimeline(false);
    } else if (rightDetailsSection === 'properties') {
      setShowPropertiesDetails(true);
      setShowContactDetails(false);
      setShowTimeLogs(false);
      setShowGlobalNote(false);
      setShowTimeline(false);
    } else if (rightDetailsSection === 'time') {
      setShowTimeLogs(true);
      setShowContactDetails(false);
      setShowPropertiesDetails(false);
      setShowGlobalNote(false);
      setShowTimeline(false);
    } else if (rightDetailsSection === 'note' || rightDetailsSection === 'todo') {
      setShowGlobalNote(true);
      setShowContactDetails(false);
      setShowPropertiesDetails(false);
      setShowTimeLogs(false);
      setShowTimeline(false);
    } else if (rightDetailsSection === 'timeline') {
      setShowTimeline(true);
      setShowContactDetails(false);
      setShowPropertiesDetails(false);
      setShowTimeLogs(false);
      setShowGlobalNote(false);
    }
  }, [rightDetailsSection]);

  // Open the conversation referenced by the URL (/agent/conversations/{id} or ?cid={id}) once on mount.
  const preselectDone = useRef(false);
  useEffect(() => {
    if (preselectDone.current || !preselectedId) return;
    preselectDone.current = true;
    lastLoadedIdRef.current = preselectedId;
    loadConversation(preselectedId);
  }, [preselectedId, loadConversation]);

  // Handle browser Back/Forward navigation cleanly without remounting workspace
  useEffect(() => {
    const handlePopState = () => {
      const match = window.location.pathname.match(/\/conversations\/(\d+)/);
      const cidParam = new URLSearchParams(window.location.search).get('cid');
      const targetId = match ? parseInt(match[1], 10) : cidParam ? parseInt(cidParam, 10) : null;
      if (targetId && Number.isFinite(targetId)) {
        if (activeConversationIdRef.current !== targetId) {
          lastLoadedIdRef.current = targetId;
          loadConversation(targetId);
        }
      } else {
        activeConversationIdRef.current = null;
        lastLoadedIdRef.current = null;
        setSelectedConversation(null);
        setMessages([]);
        setAttachments([]);
        setCustomFields([]);
        setAssignmentHistory([]);
        setLinkedConversations([]);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [loadConversation]);

  // Global Note handlers
  const handleSaveGlobalNote = useCallback(async () => {
    if (!selectedConversation) return;
    setSavingGlobalNote(true);
    try {
      let res: GlobalNoteResponse;
      if (userRole === 'admin') {
        res = await adminApi.updateGlobalNote(selectedConversation.id, globalNoteDraft);
      } else {
        res = await agentApi.updateGlobalNote(selectedConversation.id, globalNoteDraft);
      }
      setGlobalNote(res.global_note);
      setGlobalNoteDraft(res.global_note);
      setGlobalNoteUpdatedAt(res.global_note_updated_at);
      setGlobalNoteUpdatedByName(res.global_note_updated_by_name);
      setIsEditingGlobalNote(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update global note');
    } finally {
      setSavingGlobalNote(false);
    }
  }, [selectedConversation, userRole, globalNoteDraft]);

  const handleTextareaChange = useCallback((
    value: string,
    target: 'global_note' | 'message',
    cursorPos: number
  ) => {
    if (target === 'global_note') {
      setGlobalNoteDraft(value);
    } else {
      setMessageInput(value);
      setCannedSearch(value);
    }

    const textBeforeCursor = value.slice(0, cursorPos);
    const lastAtIndex = textBeforeCursor.lastIndexOf('@');
    if (lastAtIndex !== -1) {
      const charBeforeAt = lastAtIndex > 0 ? textBeforeCursor[lastAtIndex - 1] : ' ';
      if (/[\s\n]/.test(charBeforeAt) || lastAtIndex === 0) {
        const queryText = textBeforeCursor.slice(lastAtIndex + 1);
        if (!/[\n\r]/.test(queryText) && queryText.length <= 25) {
          setMentionQuery(queryText);
          setMentionTarget(target);
          setMentionCursorIndex(lastAtIndex);
          return;
        }
      }
    }
    setMentionQuery(null);
    setMentionTarget(null);
  }, []);

  const insertMention = useCallback((agent: { id: number; full_name: string; email: string }) => {
    const mentionTag = `@${agent.full_name} `;
    if (mentionTarget === 'global_note') {
      const before = globalNoteDraft.slice(0, mentionCursorIndex);
      const after = globalNoteDraft.slice(mentionCursorIndex + (mentionQuery ? mentionQuery.length + 1 : 1));
      setGlobalNoteDraft(before + mentionTag + after);
    } else if (mentionTarget === 'message') {
      const before = messageInput.slice(0, mentionCursorIndex);
      const after = messageInput.slice(mentionCursorIndex + (mentionQuery ? mentionQuery.length + 1 : 1));
      setMessageInput(before + mentionTag + after);
    }
    setMentionQuery(null);
    setMentionTarget(null);
  }, [mentionTarget, globalNoteDraft, messageInput, mentionCursorIndex, mentionQuery]);

  const matchingAgents = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return agents.filter(a =>
      a.full_name.toLowerCase().includes(q) ||
      a.email.toLowerCase().includes(q)
    ).slice(0, 6);
  }, [mentionQuery, agents]);

  const handleStatusChange = useCallback(async (targetStatus: string, details?: string) => {
    if (!selectedConversation) return;
    try {
      if (userRole === 'admin') {
        await adminApi.updateConversationStatus(selectedConversation.id, targetStatus, details);
      } else {
        await agentApi.updateStatus(selectedConversation.id, targetStatus, details);
      }
      setSelectedConversation(prev => prev ? {
        ...prev,
        status: targetStatus as any,
        assigned_agent_id: targetStatus === 'on_hold' ? null : prev.assigned_agent_id,
        assigned_agent_name: targetStatus === 'on_hold' ? null : prev.assigned_agent_name,
      } : null);
      setConversations(prev => prev.map(c => c.id === selectedConversation.id ? {
        ...c,
        status: targetStatus as any,
        assigned_agent_id: targetStatus === 'on_hold' ? null : c.assigned_agent_id,
        assigned_agent_name: targetStatus === 'on_hold' ? null : c.assigned_agent_name,
      } : c));
      await loadConversation(selectedConversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    }
  }, [selectedConversation, userRole, loadConversation]);

  // Undo countdown timer
  useEffect(() => {
    if (!undoMessage) return;
    if (undoMessage.timeLeft <= 0) {
      setUndoMessage(null);
      return;
    }
    const timer = setTimeout(() => {
      setUndoMessage((prev) => {
        if (!prev) return null;
        if (prev.timeLeft <= 1) return null;
        return { ...prev, timeLeft: prev.timeLeft - 1 };
      });
    }, 1000);
    return () => clearTimeout(timer);
  }, [undoMessage]);

  const handleUndoMessage = useCallback(async (msgId: number) => {
    if (!selectedConversation) return;
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.retractMessage(selectedConversation.id, msgId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId ? { ...m, is_retracted: true, retracted_at: new Date().toISOString() } : m
        )
      );
      setUndoMessage(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to undo message');
    }
  }, [selectedConversation, userRole]);

  const handleStartEditNote = useCallback((message: Message) => {
    setEditingNoteId(message.id);
    setEditingNoteContent(message.content);
  }, []);

  const handleCancelEditNote = useCallback(() => {
    setEditingNoteId(null);
    setEditingNoteContent('');
  }, []);

  const handleSaveEditNote = useCallback(async (messageId: number) => {
    if (!selectedConversation || !editingNoteContent.trim()) return;
    setSavingNoteEdit(true);
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      const updated = await api.editMessage(selectedConversation.id, messageId, editingNoteContent.trim());
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                content: updated.content,
                edited_at: updated.edited_at,
                edited_by_id: updated.edited_by_id,
              }
            : m
        )
      );
      setEditingNoteId(null);
      setEditingNoteContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to edit note');
    } finally {
      setSavingNoteEdit(false);
    }
  }, [selectedConversation, editingNoteContent, userRole]);

  const handleSaveContact = useCallback(async () => {
    if (!selectedConversation || !contactName.trim()) {
      setError('Customer name is required');
      return;
    }
    setSavingContact(true);
    setError(null);
    try {
      await agentApi.updateCustomer(selectedConversation.id, {
        full_name: contactName.trim(),
        email: contactEmail.trim() || undefined,
      });
      setShowContactEdit(false);
      await loadConversations();
      if (selectedConversation) {
        await loadConversation(selectedConversation.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update contact');
    } finally {
      setSavingContact(false);
    }
  }, [selectedConversation, contactName, contactEmail, loadConversations, loadConversation]);

  const queueFilesForComposer = useCallback((files: File[], source: 'attached' | 'pasted') => {
    if (!files.length) return;
    const MAX_BYTES = 10 * 1024 * 1024;
    const accepted: { file: File; source: 'attached' | 'pasted'; previewUrl?: string }[] = [];
    for (const file of files) {
      if (file.size > MAX_BYTES) {
        setError(`"${file.name}" exceeds the 10 MB upload limit.`);
        continue;
      }
      const isImg = file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
      const previewUrl = isImg && typeof URL !== 'undefined' ? URL.createObjectURL(file) : undefined;
      accepted.push({ file, source, previewUrl });
    }
    if (accepted.length > 0) {
      setError(null);
      setPendingFiles((prev) => [...prev, ...accepted]);
    }
  }, []);

  const handleAttachmentSelect = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (!files.length || !selectedConversation) return;
      queueFilesForComposer(files, 'attached');
    },
    [selectedConversation, queueFilesForComposer],
  );

  const handleComposerPaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      if (!selectedConversation) return;
      const items = event.clipboardData?.items;
      const pastedFiles: File[] = [];
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === 'file') {
            const raw = item.getAsFile();
            if (raw) {
              const ext = raw.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
              const needsName = !raw.name || raw.name === 'image.png' || raw.name === 'blob';
              const named = needsName
                ? new File([raw], `pasted-${Date.now()}-${i + 1}.${ext}`, { type: raw.type || 'image/png' })
                : raw;
              pastedFiles.push(named);
            }
          }
        }
      } else if (event.clipboardData?.files?.length) {
        pastedFiles.push(...Array.from(event.clipboardData.files));
      }
      if (pastedFiles.length > 0) {
        event.preventDefault();
        queueFilesForComposer(pastedFiles, 'pasted');
      }
    },
    [selectedConversation, queueFilesForComposer],
  );

  // Load canned responses
  const loadCannedResponses = useCallback(async () => {
    try {
      const data = await cannedResponseApi.list({ is_active: true });
      setCannedResponses(data);
    } catch {
      // Silent fail
    }
  }, []);

  // Load static reference data once on mount
  useEffect(() => {
    loadCannedResponses();
    loadAgents();
  }, [loadCannedResponses, loadAgents]);

  // Load conversations whenever filters, queue, or page change
  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  // Periodic background polling for live agent presence & new incoming conversations
  useEffect(() => {
    const interval = setInterval(() => {
      loadConversations(false, true);
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        loadAgents();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [loadConversations, loadAgents]);

  // Load conversation when selected (with duplicate fetch prevention)
  const lastLoadedIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (selectedConversation) {
      if (lastLoadedIdRef.current !== selectedConversation.id) {
        lastLoadedIdRef.current = selectedConversation.id;
        loadConversation(selectedConversation.id);
      }
    } else {
      lastLoadedIdRef.current = null;
      setMessages([]);
      setAttachments([]);
      setCustomFields([]);
      setAssignmentHistory([]);
      setLinkedConversations([]);
    }
  }, [selectedConversation?.id, loadConversation]);

  // Light polling keeps new customer/agent messages visible without touching composer state
  useEffect(() => {
    if (!selectedConversation || isLoadingConversation) return;
    const conversationId = selectedConversation.id;
    let inFlight = false;
    const interval = setInterval(async () => {
      if (inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        if (activeConversationIdRef.current !== conversationId) return;
        const detail =
          userRole === 'admin'
            ? await adminApi.getConversation(conversationId)
            : await agentApi.getConversation(conversationId);
        if (activeConversationIdRef.current !== conversationId) return;
        setIsReconnecting(false);
        setMessages((prev) => {
          if (
            prev.length === detail.messages.length &&
            prev.every((m, i) => m.id === detail.messages[i].id && m.content === detail.messages[i].content)
          ) {
            return prev;
          }
          return detail.messages;
        });
        setAttachments((prev) =>
          prev.length === (detail.attachments || []).length ? prev : detail.attachments || [],
        );
        if (detail.linked_conversations) {
          setLinkedConversations(detail.linked_conversations);
        }
      } catch {
        setIsReconnecting(true);
      } finally {
        inFlight = false;
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [selectedConversation?.id, isLoadingConversation, userRole]);

  // Auto-scroll messages only when user is near bottom
  useEffect(() => {
    if (isNearBottomRef.current && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const handleSelectConversation = useCallback((conv: ConversationListItem) => {
    if (activeConversationIdRef.current === conv.id && selectedConversation?.id === conv.id) {
      return;
    }
    lastLoadedIdRef.current = conv.id;
    setSelectedConversation(conv);
    loadConversation(conv.id);
    // Update browser URL cleanly without triggering Next.js route unmount/remount
    const basePath = userRole === 'admin' ? '/admin' : '/agent';
    const targetUrl = `${basePath}/conversations/${conv.id}`;
    if (typeof window !== 'undefined' && window.location.pathname !== targetUrl) {
      window.history.pushState({ conversationId: conv.id }, '', targetUrl);
    }
  }, [userRole, loadConversation, selectedConversation?.id]);

  // Link & Merge handlers
  const handleLinkConversation = useCallback(async () => {
    if (!selectedConversation || !linkTargetId.trim()) return;
    const trimmed = linkTargetId.trim();
    let targetIdNum: number | null = /^\d+$/.test(trimmed) ? parseInt(trimmed, 10) : null;
    if (!targetIdNum) {
      const match = conversations.find((c) => c.chat_id?.toLowerCase() === trimmed.toLowerCase());
      if (match) targetIdNum = match.id;
    }
    if (!targetIdNum || isNaN(targetIdNum)) {
      setError('Please enter a valid numeric conversation ID or Chat ID (e.g. OC-2026-000001)');
      return;
    }
    setIsLinking(true);
    setError(null);
    try {
      await agentApi.linkConversation(selectedConversation.id, targetIdNum);
      setShowLinkModal(false);
      setLinkTargetId('');
      const links = await agentApi.listLinks(selectedConversation.id);
      setLinkedConversations(links);
      await loadConversation(selectedConversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link conversation');
    } finally {
      setIsLinking(false);
    }
  }, [selectedConversation, linkTargetId, conversations, loadConversation]);

  const handleUnlinkConversation = useCallback(async (targetId: number) => {
    if (!selectedConversation) return;
    try {
      await agentApi.unlinkConversation(selectedConversation.id, targetId);
      const links = await agentApi.listLinks(selectedConversation.id);
      setLinkedConversations(links);
      await loadConversation(selectedConversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink conversation');
    }
  }, [selectedConversation, loadConversation]);

  const handleMergeConversation = useCallback(async () => {
    if (!selectedConversation || !mergeTargetId.trim() || !confirmMergeExplicit) return;
    const trimmed = mergeTargetId.trim();
    let targetIdNum: number | null = /^\d+$/.test(trimmed) ? parseInt(trimmed, 10) : null;
    if (!targetIdNum) {
      const match = conversations.find((c) => c.chat_id?.toLowerCase() === trimmed.toLowerCase());
      if (match) targetIdNum = match.id;
    }
    if (!targetIdNum || isNaN(targetIdNum)) {
      setError('Please enter a valid numeric target conversation ID or Chat ID (e.g. OC-2026-000001)');
      return;
    }
    setIsMerging(true);
    setError(null);
    try {
      await agentApi.mergeConversation(
        selectedConversation.id,
        targetIdNum,
        confirmCrossCustomer,
      );
      setShowMergeModal(false);
      setMergeTargetId('');
      setConfirmCrossCustomer(false);
      setConfirmMergeExplicit(false);
      await loadConversations();
      lastLoadedIdRef.current = targetIdNum;
      await loadConversation(targetIdNum);
      const basePath = userRole === 'admin' ? '/admin' : '/agent';
      if (typeof window !== 'undefined') {
        window.history.replaceState({ conversationId: targetIdNum }, '', `${basePath}/conversations/${targetIdNum}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to merge conversations');
    } finally {
      setIsMerging(false);
    }
  }, [selectedConversation, mergeTargetId, confirmCrossCustomer, confirmMergeExplicit, conversations, loadConversations, loadConversation, userRole]);

  const handleDeleteConversation = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      setIsDeleting(true);
      setError(null);
      if (userRole === 'admin' || (user as { role?: string })?.role === 'super_admin') {
        await adminApi.deleteConversation(selectedConversation.id);
      } else {
        await conversationApi.delete(selectedConversation.id);
      }
      setShowDeleteModal(false);
      activeConversationIdRef.current = null;
      lastLoadedIdRef.current = null;
      setSelectedConversation(null);
      await loadConversations();
      const basePath = userRole === 'admin' ? '/admin/conversations' : '/agent';
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', basePath);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete conversation');
    } finally {
      setIsDeleting(false);
    }
  }, [selectedConversation, userRole, user, loadConversations]);

  const handleQueueChange = useCallback((newQueue: QueueValue) => {
    setQueue(newQueue);
    setSelectedConversation(null);
    setMessages([]);
    setAttachments([]);
    setCustomFields([]);
    setAssignmentHistory([]);
    // Update URL
    const queuePaths: Record<QueueValue, string> = {
      inbox: '/agent',
      pending: '/agent/pending',
      assigned: '/agent/assigned',
      unassigned: '/agent/unassigned',
      waiting: '/agent/pending?status=waiting_on_customer',
      on_hold: '/agent/pending?status=on_hold',
      resolved: '/agent/resolved',
    };
    router.push(queuePaths[newQueue]);
  }, [router]);

  const handleSearch = useCallback((term: string) => {
    setSearchTerm(term);
  }, []);

  const handleSendMessage = useCallback(async () => {
    const hasText = Boolean(messageInput.trim());
    const hasFiles = pendingFiles.length > 0;
    if ((!hasText && !hasFiles) || !selectedConversation || sendingRef.current) return;
    sendingRef.current = true;
    setIsSending(true);
    const targetConvId = selectedConversation.id;
    const filesToUpload = [...pendingFiles];
    try {
      const clientId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const api = userRole === 'admin' ? adminApi : agentApi;
      const sentIsInternal = isInternal;
      const fallbackCaption = filesToUpload
        .map((item) => (item.source === 'pasted' ? 'Pasted image' : item.file.name))
        .join(', ');
      const newMsg = await api.sendMessage(targetConvId, {
        content: hasText ? messageInput : `[Attachment] ${fallbackCaption}`,
        is_internal: sentIsInternal,
        client_message_id: clientId,
        expected_version: selectedConversation.version,
      } as any);

      const uploadErrors: string[] = [];
      if (filesToUpload.length > 0 && newMsg?.id) {
        setIsUploading(true);
        for (const item of filesToUpload) {
          try {
            await attachmentApi.upload(targetConvId, item.file, newMsg.id);
          } catch (uploadErr) {
            uploadErrors.push(
              `${item.file.name}: ${uploadErr instanceof Error ? uploadErr.message : 'Upload failed'}`,
            );
          }
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        setIsUploading(false);
      }

      setMessages(prev => [...prev, newMsg]);
      setMessageInput('');
      setPendingFiles([]);
      setIsInternal(false);
      draftsRef.current.delete(targetConvId);

      if (uploadErrors.length > 0) {
        setError(`Message sent, but attachment upload failed: ${uploadErrors.join('; ')}`);
      }

      // 5-second undo window for customer-facing agent messages
      if (!sentIsInternal && newMsg && newMsg.id && filesToUpload.length === 0) {
        setUndoMessage({ id: newMsg.id, timeLeft: 5 });
      }

      await loadConversation(targetConvId, true);
      attachmentApi.list(targetConvId).then((list) => {
        if (activeConversationIdRef.current === targetConvId) setAttachments(list || []);
      }).catch(() => {});
      await loadConversations(false, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send message';
      setError(msg);
      if (msg.toLowerCase().includes('another agent') || msg.toLowerCase().includes('owned by')) {
        await loadConversation(targetConvId, true);
        await loadConversations(false, true);
      }
    } finally {
      setIsUploading(false);
      sendingRef.current = false;
      setIsSending(false);
    }
  }, [messageInput, pendingFiles, selectedConversation, isInternal, userRole, loadConversation, loadConversations]);

  const handleAssign = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      const aid = assignAgentId === '' ? null : parseInt(assignAgentId, 10);
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.assignConversation(selectedConversation.id, aid, assignNote || undefined);
      setShowAssignModal(false);
      setAssignAgentId('');
      setAssignNote('');
      await loadConversation(selectedConversation.id);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign conversation');
    }
  }, [selectedConversation, assignAgentId, assignNote, userRole, loadConversation, loadConversations]);

  const handleResolve = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      const targetId = selectedConversation.id;
      // Optimistic update
      setSelectedConversation((prev) => prev ? {
        ...prev,
        status: 'resolved' as any,
        resolved_at: new Date().toISOString(),
      } : null);
      setConversations((prev) => prev.map((c) => c.id === targetId ? {
        ...c,
        status: 'resolved' as any,
        resolved_at: new Date().toISOString(),
      } : c));

      await api.resolveConversation(targetId, resolveDetails || undefined);
      setShowResolveModal(false);
      setResolveDetails('');
      await loadConversation(targetId);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve conversation');
    }
  }, [selectedConversation, resolveDetails, userRole, loadConversation, loadConversations]);

  const handleReopen = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.reopenConversation(selectedConversation.id);
      await loadConversation(selectedConversation.id);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reopen conversation');
    }
  }, [selectedConversation, userRole, loadConversation, loadConversations]);

  const handlePriorityChange = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.updateConversation(selectedConversation.id, { priority: newPriority });
      setShowPriorityModal(false);
      await loadConversation(selectedConversation.id);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change priority');
    }
  }, [selectedConversation, newPriority, userRole, loadConversation, loadConversations]);

  const handleTagModalClose = useCallback(() => {
    setShowTagModal(false);
    setNewTag('');
  }, []);

  const handleTagAdd = useCallback(async () => {
    if (!newTag.trim() || !selectedConversation) return;
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.updateConversation(selectedConversation.id, {
        tags: [...(selectedConversation.tags || []), newTag.trim()],
      });
      await loadConversation(selectedConversation.id);
      await loadConversations();
      handleTagModalClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add tag');
    }
  }, [selectedConversation, newTag, userRole, loadConversation, loadConversations]);

  const handleTagRemove = useCallback(async (tag: string) => {
    if (!selectedConversation) return;
    const currentTags = selectedConversation.tags || [];
    const newTags = currentTags.filter((t) => t !== tag);
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      await api.updateConversation(selectedConversation.id, { tags: newTags });
      await loadConversation(selectedConversation.id);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove tag');
    }
  }, [selectedConversation, userRole, loadConversation, loadConversations]);

  const handleGenerateAiSuggestion = useCallback(async () => {
    if (!selectedConversation) {
      setAiSuggestion(null);
      return;
    }
    setIsGeneratingSuggestion(true);
    setAiSuggestion(null);
    try {
      const api = userRole === 'admin' ? adminApi : agentApi;
      const result = await api.suggestAgentReply(selectedConversation.id);
      setAiSuggestion(result.draft ?? null);
      if (result.draft) {
        setMessageInput(result.draft);
        setIsInternal(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate AI suggestion');
      setAiSuggestion(null);
    } finally {
      setIsGeneratingSuggestion(false);
    }
  }, [selectedConversation, userRole]);

  const handleTake = useCallback(async () => {
    if (!selectedConversation) return;
    try {
      await agentApi.takeConversation(selectedConversation.id);
      await loadConversation(selectedConversation.id);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to take conversation');
    }
  }, [selectedConversation, loadConversation, loadConversations]);

  const handleRetry = useCallback(() => {
    loadConversations(true);
  }, [loadConversations]);

  const handleDownloadExport = useCallback(async () => {
    setIsExporting(true);
    try {
      const filters: Record<string, any> = {};
      if (exportDateFrom) filters.start_date = `${exportDateFrom}T00:00:00`;
      if (exportDateTo) filters.end_date = `${exportDateTo}T23:59:59`;

      const payload = {
        report_type: 'conversations',
        format: exportFormat,
        filters,
        fields: exportFields,
        timezone: exportTimezone === 'auto' ? getPreferredTimeZone() : exportTimezone,
      };

      const res = await fetch('/api/v1/admin/reports/export', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('access_token') || ''}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || `Export failed with HTTP ${res.status}`);
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `conversations_export_${new Date().toISOString().slice(0, 10)}.${exportFormat}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
      setShowExportModal(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setIsExporting(false);
    }
  }, [exportFormat, exportDateFrom, exportDateTo, exportFields, exportTimezone]);

  const aiCount = useMemo(() => conversations.filter(c => c.status === 'ai_handling').length, [conversations]);
  const meCount = useMemo(() => conversations.filter(c => c.assigned_agent_id === userId).length, [conversations, userId]);
  const otherAgentCount = useMemo(() => conversations.filter(c => c.assigned_agent_id && c.assigned_agent_id !== userId).length, [conversations, userId]);
  const totalCount = serverTotalCount || conversations.length;

  const firstUnreadIndex = useMemo(() => {
    if (!selectedConversation || (!conversationLastReadAt && !conversationLastReadMsgId)) {
      return -1;
    }
    const readTime = conversationLastReadAt ? new Date(conversationLastReadAt).getTime() : 0;
    return messages.findIndex((m) => {
      if (m.sender_type === 'agent' && m.sender_id === userId) return false;
      if (conversationLastReadMsgId && m.id > conversationLastReadMsgId) return true;
      if (readTime && new Date(m.created_at).getTime() > readTime) return true;
      return false;
    });
  }, [messages, selectedConversation, conversationLastReadAt, conversationLastReadMsgId, userId]);

  const filteredConversations = useMemo(() => {
    const searchQuery = userRole === 'admin' ? adminFilters.q : searchTerm;
    const filtered = conversations.filter((c) => {
      if (primaryFilter === 'ai' && c.status !== 'ai_handling') return false;
      if (primaryFilter === 'me' && c.assigned_agent_id !== userId) return false;
      if (primaryFilter === 'agent') {
        if (!c.assigned_agent_id || c.assigned_agent_id === userId) return false;
        if (selectedOtherAgentId !== 'all' && c.assigned_agent_id !== Number(selectedOtherAgentId)) return false;
      }

      if (adminFilters.status) {
        if (adminFilters.status === 'resolved') {
          if (c.status !== 'resolved' && c.status !== 'closed') return false;
        } else if (adminFilters.status === 'open') {
          // Open means an active, unresolved conversation with an unread customer message requiring attention/response
          if (c.status === 'resolved' || c.status === 'closed') return false;
          if (!c.unread_count || c.unread_count <= 0) return false;
        } else if (adminFilters.status === 'pending') {
          if (c.status !== 'pending') return false;
        } else if (adminFilters.status !== 'all') {
          if (c.status !== adminFilters.status) return false;
        }
      } else {
        // Default view: exclude resolved and closed unless searching with a search query
        if (!searchQuery && (c.status === 'resolved' || c.status === 'closed')) return false;
      }
      if (adminFilters.agent_id && String(c.assigned_agent_id) !== String(adminFilters.agent_id)) return false;

      const agentObj = c.assigned_agent_id ? agents.find(a => a.id === c.assigned_agent_id) : null;
      const agentName = c.assigned_agent_name || (agentObj ? agentObj.full_name : '');
      const matchesSearch =
        (c.chat_id || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.subject || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.customer_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.customer_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.last_message || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        agentName.toLowerCase().includes(searchQuery.toLowerCase());
      if (!matchesSearch) return false;
      if (userRole !== 'agent' || queueFilter === 'all') return true;
      if (queueFilter === 'unassigned') return !c.assigned_agent_id;
      if (queueFilter === 'pending') return c.status === 'pending';
      if (queueFilter === 'waiting') return c.status === 'waiting_on_customer';
      if (queueFilter === 'on_hold') return c.status === 'on_hold';
      if (queueFilter === 'ai') return c.status === 'ai_handling';
      return true;
    }).filter(c => {
      if (priorityFilter && (c.priority || 'normal').toLowerCase() !== priorityFilter) return false;
      if (tagFilter && !(c.tags || []).some(t => t.toLowerCase() === tagFilter.toLowerCase())) return false;
      return true;
    });
    const sorted = [...filtered];
    const timeOf = (c: ConversationListItem) => new Date(c.last_message_at || c.updated_at).getTime();
    const prioRank: Record<string, number> = { urgent: 4, high: 3, normal: 2, low: 1 };
    sorted.sort((a, b) => {
      if (sortBy === 'priority_desc') {
        const diff = (prioRank[(b.priority || 'normal').toLowerCase()] || 0) - (prioRank[(a.priority || 'normal').toLowerCase()] || 0);
        return diff !== 0 ? diff : timeOf(b) - timeOf(a);
      }
      if (sortBy === 'priority_asc') {
        const diff = (prioRank[(a.priority || 'normal').toLowerCase()] || 0) - (prioRank[(b.priority || 'normal').toLowerCase()] || 0);
        return diff !== 0 ? diff : timeOf(b) - timeOf(a);
      }
      if (sortBy === 'subject') {
        return (a.subject || '').localeCompare(b.subject || '');
      }
      if (sortBy === 'oldest') {
        return timeOf(a) - timeOf(b);
      }
      return timeOf(b) - timeOf(a);
    });
    return sorted;
  }, [conversations, searchTerm, adminFilters.q, adminFilters.status, adminFilters.agent_id, userRole, sortBy, priorityFilter, tagFilter, queueFilter, primaryFilter, selectedOtherAgentId, userId, agents]);

  // Layout dimensions
  const rightWidth = rightPanelOpen ? 330 : 56;

  return (
    <div className="flex h-full w-full min-w-0 overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* Global error banner */}
      {error && (
        <div className="fixed top-0 left-0 right-0 z-50 bg-red-50 dark:bg-red-900/30 border-b border-red-200 dark:border-red-800 px-4 py-2 flex items-center justify-between animate-slide-down">
          <span className="text-sm text-red-700 dark:text-red-400 flex items-center gap-2">
            <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            {error}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={handleRetry} disabled={retryCount > 3}>
              {retryCount > 0 ? `Retry (${retryCount}/3)` : 'Retry'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setError(null)}>✕</Button>
          </div>
        </div>
      )}

      {/* Left Panel: Conversation List (always expanded; no collapse control) */}
      <aside
        className="flex w-full min-w-0 shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-[380px] lg:min-w-[380px] lg:max-w-[380px]"
        aria-label="Conversation list"
        data-testid="conversation-list"
      >
        {/* Panel Header */}
        <div className="flex flex-col flex-shrink-0 p-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between w-full min-w-0">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">{totalCount} Conversations</h2>
              {isReconnecting && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 flex-shrink-0"
                  title="Connection lost — reconnecting"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                  Reconnecting…
                </span>
              )}
              {userRole === 'admin' ? (
                <Badge variant="primary" className="text-xs flex-shrink-0">All</Badge>
              ) : (
                <Badge variant={queue === 'inbox' ? 'primary' : queue === 'pending' ? 'warning' : queue === 'assigned' ? 'info' : queue === 'unassigned' ? 'danger' : 'success'} className="text-xs flex-shrink-0">
                  {QUEUE_OPTIONS.find(q => q.value === queue)?.label}
                </Badge>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 shadow-2xs hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 flex-shrink-0 ml-2"
              title="Export conversations (CSV/Excel)"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              <span>Export</span>
            </button>
          </div>

          {/* Freshdesk-style View Dropdown */}
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-1">
              <span className="font-semibold text-slate-700 dark:text-slate-300">View</span>
              <span className="text-[11px] font-medium text-[var(--color-primary)] dark:text-blue-400" data-testid="conversation-range">
                {totalCount === 0
                  ? '0 of 0'
                  : `${(currentPage - 1) * pageSize + 1}–${Math.min((currentPage - 1) * pageSize + filteredConversations.length, totalCount)} of ${totalCount}`}
              </span>
            </div>
            <select
              id="conversation-view-dropdown"
              value={primaryFilter}
              onChange={(e) => {
                const val = e.target.value as 'all' | 'ai' | 'me' | 'agent';
                setPrimaryFilter(val);
                if (val !== 'agent') {
                  setSelectedOtherAgentId('all');
                }
              }}
              className="w-full text-xs font-semibold py-1.5 px-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-2xs focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              <option value="all">All Conversations ({totalCount})</option>
              <option value="ai">AI Handling ({aiCount})</option>
              <option value="me">Assigned to Me ({meCount})</option>
              <option value="agent">Assigned to Other Agents ({otherAgentCount})</option>
            </select>
          </div>

          {/* Searchable Agent Selector when "Assigned to Other Agents" is selected */}
          {primaryFilter === 'agent' && (
            <div className="mt-2 pt-2 border-t border-slate-200/80 dark:border-slate-800">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Other Agent:</label>
              <select
                id="other-agent-selector"
                value={selectedOtherAgentId}
                onChange={(e) => setSelectedOtherAgentId(e.target.value)}
                className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="all">All Other Agents ({otherAgentCount})</option>
                {agents.filter(a => a.id !== userId).map(a => {
                  const count = conversations.filter(c => c.assigned_agent_id === a.id).length;
                  return (
                    <option key={a.id} value={String(a.id)}>
                      {a.effective_status === 'available' ? 'Online' : a.effective_status === 'busy' ? 'Busy' : 'Offline'} — {a.full_name} ({count} active)
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {/* Compact Filter Toolbar */}
          <div className="mt-2.5 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <select
                  id="filter-status-dropdown"
                  value={adminFilters.status}
                  onChange={(e) => setAdminFilters(prev => ({ ...prev, status: e.target.value }))}
                  className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium"
                  aria-label="Filter by status"
                >
                  <option value="">All Statuses (Active)</option>
                  <option value="open">Open</option>
                  <option value="pending">Pending</option>
                  <option value="waiting_on_customer">Waiting on Customer</option>
                  <option value="on_hold">On Hold</option>
                  <option value="resolved">Resolved</option>
                  <option value="ai_handling">AI Handling</option>
                  <option value="all">All (Including Resolved)</option>
                </select>
              </div>

              {userRole === 'admin' ? (
                <div>
                  <select
                    id="filter-agent-dropdown"
                    value={adminFilters.agent_id}
                    onChange={(e) => setAdminFilters(prev => ({ ...prev, agent_id: e.target.value }))}
                    className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    aria-label="Filter by agent"
                  >
                    <option value="">All Agents</option>
                    {agents.map(a => {
                      const count = conversations.filter(c => c.assigned_agent_id === a.id).length;
                      return (
                        <option key={a.id} value={String(a.id)}>
                          {a.effective_status === 'available' ? 'Online' : a.effective_status === 'busy' ? 'Busy' : 'Offline'} — {a.full_name} ({count})
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                    className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    aria-label="Sort conversations"
                  >
                    <option value="newest">Sort: Newest</option>
                    <option value="oldest">Sort: Oldest</option>
                    <option value="priority_desc">Sort: Priority (High → Low)</option>
                    <option value="priority_asc">Sort: Priority (Low → High)</option>
                    <option value="subject">Sort: Subject</option>
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                aria-label="Filter by priority"
              >
                <option value="">All Priorities</option>
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </select>
              <select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="w-full text-xs py-1.5 px-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                aria-label="Filter by tag"
              >
                <option value="">All Tags</option>
                {availableTags.map((t) => (
                  <option key={t.id} value={t.name}>{t.name}</option>
                ))}
              </select>
            </div>

            {/* Customer Search & Reset Button */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder="Search customer, email, Chat ID..."
                  value={userRole === 'admin' ? adminFilters.q : searchTerm}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (userRole === 'admin') {
                      setAdminFilters(prev => ({ ...prev, q: val }));
                    } else {
                      handleSearch(val);
                    }
                  }}
                  className="w-full text-xs pl-7 pr-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  aria-label="Search conversations"
                />
                <svg className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>

              {(adminFilters.status || adminFilters.agent_id || adminFilters.q || searchTerm || primaryFilter !== 'all' || selectedOtherAgentId !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setPrimaryFilter('all');
                    setSelectedOtherAgentId('all');
                    setAdminFilters({ status: '', handling: '', filter: '', agent_id: '', customer_id: '', q: '' });
                    setSearchTerm('');
                    setQueueFilter('all');
                  }}
                  className="text-xs px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md text-slate-600 dark:text-slate-300 transition-colors whitespace-nowrap flex-shrink-0 font-medium"
                  title="Clear all filters"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Conversation List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1" ref={conversationListRef}>
          {isLoading && conversations.length === 0 ? (
            <div className="flex items-center justify-center h-32 text-slate-500 dark:text-slate-400">
              <div className="animate-spin rounded-full h-6 w-6 border-2 border-blue-600 border-t-transparent"></div>
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 text-slate-500 dark:text-slate-400 text-sm px-4 text-center">
              <svg className="w-10 h-10 mb-2 text-slate-300 dark:text-slate-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              <p>{(userRole === 'admin' ? adminFilters.q : searchTerm) ? 'No conversations match your search' : 'No conversations found'}</p>
              {(userRole === 'admin' ? adminFilters.q : searchTerm) && (
                <Button variant="ghost" size="sm" onClick={() => userRole === 'admin' ? setAdminFilters({ status: '', handling: '', filter: '', agent_id: '', customer_id: '', q: '' }) : setSearchTerm('')} className="mt-2">
                  Clear search
                </Button>
              )}
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const isSelected = selectedConversation?.id === conv.id;
              return (
                <button
                  key={conv.id}
                  onClick={() => handleSelectConversation(conv)}
                  className={`group relative w-full overflow-hidden rounded-xl border px-3 py-3 text-left transition-all ${
                    isSelected
                      ? 'border-[var(--color-primary)]/30 bg-[var(--color-primary-soft)] shadow-2xs dark:border-slate-700 dark:bg-slate-800/80'
                      : conv.unread_count > 0
                      ? 'border-[var(--color-border)] bg-[var(--color-primary-soft)]/35 shadow-2xs dark:border-slate-800 dark:bg-sky-950/20'
                      : 'border-transparent hover:border-[var(--color-border)] hover:bg-[var(--color-background)] dark:hover:border-slate-700 dark:hover:bg-slate-800/50'
                  }`}
                  aria-selected={isSelected}
                  aria-label={conv.subject || 'No Subject'}
                >
                  {isSelected ? (
                    <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-[var(--color-primary)]" aria-hidden="true" />
                  ) : conv.unread_count > 0 ? (
                    <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-[var(--color-accent)]" aria-hidden="true" />
                  ) : null}
                  <div className="flex items-start gap-3">
                    <Avatar
                      name={conv.customer_name || 'Guest Visitor'}
                      size="md"
                      role="customer"
                      className="flex-shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                        <div className="mb-1 flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono text-xs font-medium text-slate-500 dark:text-slate-400">
                                {conv.chat_id || `#${conv.id}`}
                              </span>
                              <span className={`truncate text-sm font-semibold ${isSelected ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-100'}`}>
                                {conv.customer_name || 'Unknown Customer'}
                              </span>
                              {conv.unread_count > 0 && (
                                <span className="flex-shrink-0 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[11px] font-semibold text-white">
                                  {conv.unread_count > 99 ? '99+' : conv.unread_count}
                                </span>
                              )}
                            </div>
                            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                              {conv.subject || 'No Subject'}
                            </p>
                          </div>
                          <span className="flex-shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
                            {formatTimestamp(conv.last_message_at || conv.updated_at)}
                          </span>
                        </div>
                        <p className={`line-clamp-2 text-xs ${conv.unread_count > 0 ? 'font-bold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'}`}>
                          {conv.last_message || 'No messages yet'}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <Badge variant={getStatusBadgeVariant(conv.status)} className="text-[10px]">
                            {conv.status.replace('_', ' ')}
                          </Badge>
                          {(conv.priority || 'normal') !== 'normal' && (
                            <Badge variant={getPriorityBadgeVariant(conv.priority || 'normal')} className="text-[10px]">
                              {conv.priority}
                            </Badge>
                          )}
                          {conv.channel && (
                            <Badge variant="default" className="text-[10px] capitalize">
                              {conv.channel}
                            </Badge>
                          )}
                          {conv.assigned_agent_name && (
                            <span className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                              {conv.assigned_agent_name}
                            </span>
                          )}
                        </div>
                      </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Pagination Footer */}
        {totalCount > 0 && (
          <div
            className="flex items-center justify-between gap-2 px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 flex-shrink-0 text-xs"
            data-testid="conversation-pagination"
          >
            <span className="text-slate-500 dark:text-slate-400 tabular-nums">
              {(currentPage - 1) * pageSize + 1}–{Math.min((currentPage - 1) * pageSize + filteredConversations.length, totalCount)} of {totalCount}
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentPage((p) => Math.max(1, p - 1));
                    if (conversationListRef.current) conversationListRef.current.scrollTop = 0;
                  }}
                  disabled={currentPage <= 1 || isLoading}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors"
                  aria-label="Previous page"
                >
                  Prev
                </button>
                {Array.from({ length: totalPages }, (_, idx) => idx + 1)
                  .filter((p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1)
                  .reduce<(number | 'ellipsis')[]>((acc, p, idx, arr) => {
                    if (idx > 0 && p - arr[idx - 1] > 1) acc.push('ellipsis');
                    acc.push(p);
                    return acc;
                  }, [])
                  .map((item, idx) =>
                    item === 'ellipsis' ? (
                      <span key={`e-${idx}`} className="px-1 text-slate-400">…</span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => {
                          setCurrentPage(item);
                          if (conversationListRef.current) conversationListRef.current.scrollTop = 0;
                        }}
                        disabled={isLoading}
                        aria-current={item === currentPage ? 'page' : undefined}
                        className={`min-w-[26px] px-1.5 py-1 rounded border text-center font-medium tabular-nums transition-colors ${
                          item === currentPage
                            ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-white'
                            : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                        }`}
                      >
                        {item}
                      </button>
                    )
                  )}
                <button
                  type="button"
                  onClick={() => {
                    setCurrentPage((p) => Math.min(totalPages, p + 1));
                    if (conversationListRef.current) conversationListRef.current.scrollTop = 0;
                  }}
                  disabled={currentPage >= totalPages || isLoading}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors"
                  aria-label="Next page"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Center Panel: Conversation Detail */}
      <main className="flex-1 flex flex-col min-w-0 relative bg-slate-50 dark:bg-slate-950 overflow-hidden">
        {!selectedConversation ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-500 dark:text-slate-400 px-6">
            <div className="w-20 h-20 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-3xl mb-6">
              💬
            </div>
            <p className="text-xl font-medium text-slate-900 dark:text-white">Select a conversation</p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2 text-center max-w-md">
              Choose a conversation from the list to view messages and reply.
            </p>
          </div>
        ) : (
          <div className="flex flex-col h-full">
            {/* Conversation Header */}
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-shrink-0 sticky top-0 z-10">
              {/* Row 1: Left Identity & Context, Right Quick Actions */}
              <div className="flex items-center justify-between gap-3 min-w-0">
                {/* Left Section: Avatar, Title, Chat ID, Verified Indicator */}
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <Avatar
                    name={selectedConversation.customer_name || 'Guest Visitor'}
                    size="lg"
                    role="customer"
                    className="flex-shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    {/* Top Line: Customer Name + Verified Badge + Chat ID */}
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="font-semibold text-base text-slate-900 dark:text-white truncate max-w-[220px]">
                        {selectedConversation.customer_name || 'Guest Visitor'}
                      </span>
                      
                      {/* Verification indicator, positioned neatly */}
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex-shrink-0 select-none">
                        <svg className="w-3 h-3 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                        </svg>
                        Verified
                      </span>

                      {/* Unique Chat ID badge with Copy Action */}
                      <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex-shrink-0 select-none">
                        <span className="font-mono text-xs font-bold text-blue-700 dark:text-blue-300 select-all">
                          {selectedConversation.chat_id || `#${selectedConversation.id}`}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(selectedConversation.chat_id || String(selectedConversation.id));
                            setCopiedChatId(true);
                            setTimeout(() => setCopiedChatId(false), 2000);
                          }}
                          title="Copy Chat ID"
                          className="text-blue-500 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-200 transition-colors"
                        >
                          {copiedChatId ? (
                            <span className="text-[10px] text-green-600 dark:text-green-400 font-semibold">Copied!</span>
                          ) : (
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                            </svg>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Subtitle Line: Conversation Title/Subject + Customer Email */}
                    <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                      <h2
                        className="font-normal text-slate-600 dark:text-slate-300 truncate"
                        title={selectedConversation.subject || 'No Subject'}
                      >
                        {selectedConversation.subject || 'No Subject'}
                      </h2>
                      {selectedConversation.customer_email && (
                        <>
                          <span className="flex-shrink-0 text-slate-300 dark:text-slate-600">•</span>
                          <span className="truncate max-w-[200px]" title={selectedConversation.customer_email}>
                            {selectedConversation.customer_email}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right Top Controls: Channel Badge + Customer Details Sidebar Toggle */}
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                    <span>💬</span>
                    <span className="capitalize">{selectedConversation.channel || 'Chat'}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={`h-8 px-2 text-xs font-medium border border-slate-200 dark:border-slate-700 ${
                      rightPanelOpen
                        ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                    onClick={() => setRightPanelOpen((v) => !v)}
                    aria-label={rightPanelOpen ? 'Hide customer details' : 'Show customer details'}
                    title={rightPanelOpen ? 'Hide customer details' : 'Show customer details'}
                  >
                    <svg className="h-4 w-4 mr-1 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                    <span className="hidden md:inline">Details</span>
                  </Button>
                </div>
              </div>

              {/* Row 2: Action Toolbar */}
              <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                {/* Left Action Group: Take, Assign, Priority, Status */}
                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                  {(selectedConversation.status === 'pending' || selectedConversation.status === 'ai_handling') && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleTake}
                      className="h-8 px-3 text-xs font-medium whitespace-nowrap shadow-sm bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center"
                      title={selectedConversation.status === 'ai_handling' ? 'Take over conversation from AI' : 'Assign to me'}
                    >
                      <svg className="w-3.5 h-3.5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      {selectedConversation.status === 'ai_handling' ? 'Take Over' : 'Take'}
                    </Button>
                  )}

                  {/* Assign / Reassign Button */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { setShowAssignModal(true); setAssignAgentId(''); setAssignNote(''); }}
                    className="h-8 px-2.5 text-xs font-medium whitespace-nowrap bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-750 inline-flex items-center"
                    title="Assign or reassign this conversation"
                  >
                    <svg className="w-3.5 h-3.5 mr-1.5 text-slate-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                    <span>
                      {selectedConversation.assigned_agent_id ? (
                        <>Agent: <strong className="font-semibold text-blue-600 dark:text-blue-400">{selectedConversation.assigned_agent_name || agents.find(a => a.id === selectedConversation.assigned_agent_id)?.full_name || 'Assigned Agent'}</strong></>
                      ) : (
                        'Assign'
                      )}
                    </span>
                  </Button>

                  {/* Priority Button */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { setShowPriorityModal(true); setNewPriority(selectedConversation.priority || 'normal'); }}
                    className="h-8 px-2.5 text-xs font-medium whitespace-nowrap bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-750 inline-flex items-center"
                    title="Change priority"
                  >
                    <span className={`mr-1.5 inline-block h-2 w-2 rounded-full flex-shrink-0 ${
                      selectedConversation.priority === 'urgent' ? 'bg-red-500' :
                      selectedConversation.priority === 'high' ? 'bg-amber-500' :
                      selectedConversation.priority === 'low' ? 'bg-slate-400' : 'bg-blue-500'
                    }`} />
                    <span className="capitalize">{selectedConversation.priority || 'Normal'}</span>
                  </Button>

                  {/* Status Dropdown */}
                  <div className="relative">
                    <Button
                      id="header-status-dropdown"
                      aria-label="Change conversation status"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowStatusMenu((v) => !v)}
                      className="h-8 px-2.5 text-xs font-medium whitespace-nowrap bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-750 capitalize inline-flex items-center"
                    >
                      <span
                        className={`mr-1.5 inline-block h-2 w-2 rounded-full flex-shrink-0 ${
                          selectedConversation.status === 'open' ? 'bg-blue-500' :
                          selectedConversation.status === 'pending' ? 'bg-amber-500' :
                          selectedConversation.status === 'waiting_on_customer' ? 'bg-purple-500' :
                          selectedConversation.status === 'on_hold' ? 'bg-slate-500' :
                          selectedConversation.status === 'resolved' || selectedConversation.status === 'closed' ? 'bg-emerald-500' :
                          'bg-blue-500'
                        }`}
                      />
                      <span>
                        {selectedConversation.status === 'waiting_on_customer'
                          ? 'Waiting on Customer'
                          : selectedConversation.status === 'on_hold'
                          ? 'On Hold'
                          : selectedConversation.status.charAt(0).toUpperCase() + selectedConversation.status.slice(1)}
                      </span>
                      <svg className="ml-1.5 h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </Button>

                    {showStatusMenu && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setShowStatusMenu(false)} />
                        <div className="absolute left-0 top-full z-40 mt-1 w-56 rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          Change Status
                        </div>
                        {[
                          { key: 'open', label: 'Open', desc: 'Active & awaiting attention', dot: 'bg-sky-500' },
                          { key: 'pending', label: 'Pending', desc: 'Status set by agent', dot: 'bg-amber-500' },
                          { key: 'waiting_on_customer', label: 'Waiting on Customer', desc: 'Waiting for customer reply', dot: 'bg-purple-500' },
                          { key: 'on_hold', label: 'On Hold', desc: 'Paused & unassigned', dot: 'bg-slate-500' },
                          { key: 'resolved', label: 'Resolved', desc: 'Issue marked resolved', dot: 'bg-emerald-500' },
                        ].map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => {
                              setShowStatusMenu(false);
                              if (item.key === 'resolved') {
                                setShowResolveModal(true);
                              } else {
                                handleStatusChange(item.key);
                              }
                            }}
                            className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-slate-800 ${
                              selectedConversation.status === item.key
                                ? 'bg-slate-100 font-semibold text-blue-600 dark:bg-slate-800 dark:text-blue-400'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <span className={`h-2 w-2 rounded-full flex-shrink-0 ${item.dot}`} />
                              <div>
                                <p className="font-medium leading-none">{item.label}</p>
                                <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">{item.desc}</p>
                              </div>
                            </div>
                            {selectedConversation.status === item.key && (
                              <svg className="h-4 w-4 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  </div>
                </div>

                {/* Right Action Group: Resolve, Link, Merge, Delete */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {selectedConversation.status !== 'resolved' && selectedConversation.status !== 'closed' ? (
                    <Button
                      variant="primary"
                      size="sm"
                      id="header-resolve-btn"
                      className="h-8 px-3 text-xs font-semibold whitespace-nowrap bg-slate-800 hover:bg-slate-900 dark:bg-slate-200 dark:hover:bg-white dark:text-slate-900 text-white inline-flex items-center shadow-2xs"
                      onClick={() => setShowResolveModal(true)}
                      title="Mark conversation as resolved"
                    >
                      <svg className="w-3.5 h-3.5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                      </svg>
                      Resolve
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      id="header-reopen-btn"
                      className="h-8 px-3 text-xs font-medium whitespace-nowrap bg-white dark:bg-slate-800 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 inline-flex items-center shadow-xs"
                      onClick={handleReopen}
                      title="Reopen resolved conversation"
                    >
                      <svg className="w-3.5 h-3.5 mr-1 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                      Reopen
                    </Button>
                  )}

                  {/* Secondary Actions: Three-Dot Overflow Menu */}
                  <div className="relative">
                    <Button
                      id="header-more-actions-btn"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowSecondaryMenu((v) => !v)}
                      className="h-8 w-8 p-0 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center rounded-lg shadow-2xs"
                      aria-label="More conversation actions"
                      title="More actions (Link, Merge, Tags, Delete)"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
                      </svg>
                    </Button>
                    {showSecondaryMenu && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => setShowSecondaryMenu(false)} />
                        <div className="absolute right-0 mt-1 w-52 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl py-1 z-30 animate-in fade-in-50 zoom-in-95">
                          <button
                            type="button"
                            onClick={() => {
                              setShowSecondaryMenu(false);
                              setLinkTargetId('');
                              setShowLinkModal(true);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left font-medium"
                          >
                            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                            </svg>
                            <span>Link conversation</span>
                          </button>

                          <button
                            type="button"
                            disabled={selectedConversation.status === 'merged' || Boolean(selectedConversation.merged_into_id)}
                            onClick={() => {
                              setShowSecondaryMenu(false);
                              setMergeTargetId('');
                              setConfirmCrossCustomer(false);
                              setConfirmMergeExplicit(false);
                              setShowMergeModal(true);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors text-left font-medium"
                          >
                            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                            </svg>
                            <span>Merge conversation</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setShowSecondaryMenu(false);
                              setShowTagModal(true);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left font-medium"
                          >
                            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                            </svg>
                            <span>Manage tags</span>
                          </button>

                          {(userRole === 'admin' || (user as { role?: string })?.role === 'super_admin') && (
                            <>
                              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                              <button
                                type="button"
                                onClick={() => {
                                  setShowSecondaryMenu(false);
                                  setShowDeleteModal(true);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors text-left font-medium"
                              >
                                <svg className="w-4 h-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                                <span>Delete conversation</span>
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

              {/* Merged Banner */}
              {selectedConversation.merged_into_id && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 px-4 py-2 flex items-center justify-between text-xs text-amber-800 dark:text-amber-200 flex-shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-amber-700 dark:text-amber-300">MERGED:</span>
                    <span>This conversation was merged into <strong>#{selectedConversation.merged_into_id}</strong>.</span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-6 text-[11px] px-2"
                    onClick={() => handleSelectConversation({ id: selectedConversation.merged_into_id! } as ConversationListItem)}
                  >
                    View Conversation #{selectedConversation.merged_into_id} →
                  </Button>
                </div>
              )}

              {/* Internal Resolution Details Banner (visible to staff only) */}
              {(selectedConversation.status === 'resolved' || selectedConversation.status === 'closed') && selectedConversation.resolution_details && (
                <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border-b border-emerald-200 dark:border-emerald-800/60 px-4 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex-shrink-0">
                  <span className="font-semibold">Resolution Details (Internal): </span>
                  <span className="whitespace-pre-wrap">{selectedConversation.resolution_details}</span>
                </div>
              )}

            {/* Messages Area */}
            <div
              className="flex-1 overflow-y-auto p-4 space-y-4"
              ref={messagesContainerRef}
              role="log"
              aria-live="polite"
              onScroll={() => {
                const el = messagesContainerRef.current;
                if (el) {
                  const nearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 150;
                  isNearBottomRef.current = nearBottom;
                  if (nearBottom) {
                    setHasUnseenNewMessage(false);
                  }
                }
              }}
            >
              {conversationError && messages.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-center px-4">
                  <div className="w-12 h-12 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mb-3">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">Failed to load messages</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">{conversationError}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    onClick={() => loadConversation(selectedConversation.id)}
                  >
                    Retry
                  </Button>
                </div>
              ) : isLoadingConversation && messages.length === 0 ? (
                showDetailSkeleton ? (
                  <div className="space-y-4 animate-pulse py-2" aria-label="Loading conversation">
                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 flex-shrink-0" />
                      <div className="space-y-2 flex-1 max-w-md">
                        <div className="h-3 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-14 bg-slate-200 dark:bg-slate-800 rounded-xl" />
                      </div>
                    </div>
                    <div className="flex items-start gap-3 justify-end">
                      <div className="space-y-2 flex-1 max-w-md flex flex-col items-end">
                        <div className="h-3 w-20 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-12 w-3/4 bg-blue-100 dark:bg-blue-900/30 rounded-xl" />
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 flex-shrink-0" />
                      <div className="space-y-2 flex-1 max-w-sm">
                        <div className="h-10 bg-slate-200 dark:bg-slate-800 rounded-xl" />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="h-32" />
                )
              ) : messages.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-32 text-slate-500 dark:text-slate-400">
                  <div className="w-16 h-16 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-2xl mb-4">
                    💬
                  </div>
                  <p className="text-lg font-medium text-slate-900 dark:text-white">No messages yet</p>
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Start the conversation by sending a message below</p>
                </div>
              ) : (
                <>
                  {isLoadingConversation && (
                    <div className="sticky top-0 z-10 flex items-center justify-center py-1 bg-blue-50/80 dark:bg-blue-900/30 backdrop-blur text-xs text-blue-600 dark:text-blue-400 border-b border-blue-100 dark:border-blue-800 rounded">
                      <span className="animate-pulse">Refreshing…</span>
                    </div>
                  )}

                  {selectedConversation.status === 'ai_handling' && (
                    <div className="rounded-lg border border-slate-200 bg-slate-100/80 p-3.5 dark:border-slate-800 dark:bg-slate-900/70 text-slate-800 dark:text-slate-100 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/50 flex items-center justify-center flex-shrink-0">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                          </svg>
                        </div>
                        <div>
                          <p className="text-xs font-semibold">AI Assistant Active</p>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            The AI Assistant is currently handling this conversation. You can take over at any time.
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={handleTake}
                        className="bg-slate-800 hover:bg-slate-900 dark:bg-slate-200 dark:text-slate-900 text-white text-xs px-3 py-1.5 h-8 flex-shrink-0"
                      >
                        Take Conversation
                      </Button>
                    </div>
                  )}

                  {selectedConversation.status === 'pending' && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/90 p-3.5 dark:border-amber-800 dark:bg-amber-950/40 text-amber-900 dark:text-amber-100 flex items-center justify-between gap-3 shadow-xs">
                      <div className="flex items-center gap-2.5">
                        <span className="text-xl">⏳</span>
                        <div>
                          <p className="text-xs font-semibold">Pending Human Assignment</p>
                          <p className="text-xs text-amber-700 dark:text-amber-300">
                            Waiting for an available support agent with capacity.
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={handleTake}
                        className="bg-amber-600 hover:bg-amber-700 text-white text-xs px-3 py-1.5 h-8 flex-shrink-0 shadow-xs"
                      >
                        Assign to Me
                      </Button>
                    </div>
                  )}
                  {messages.map((message, idx) => {
                  const info = senderInfo(message);
                  const unreadSeparator = idx === firstUnreadIndex ? (
                    <div className="flex items-center my-4 gap-3">
                      <div className="flex-1 h-px bg-emerald-500/40"></div>
                      <span className="px-3 py-1 text-xs font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 dark:text-emerald-300 rounded-full border border-emerald-500/30 shadow-xs">
                        ─── Unread Messages ───
                      </span>
                      <div className="flex-1 h-px bg-emerald-500/40"></div>
                    </div>
                  ) : null;
                  const isSystemEvent =
                    message.message_type === 'system_event' || String(message.sender_type) === 'system';
                  if (isSystemEvent) {
                    return (
                      <Fragment key={message.id}>
                        {unreadSeparator}
                        <div className="flex justify-center my-2">
                          <div className="max-w-[80%] rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-center text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {cleanDemoPrefix(message.content)}{' '}
                            <span className="text-slate-400 dark:text-slate-500">
                              {formatFullTimestamp(message.created_at)}
                            </span>
                          </div>
                        </div>
                      </Fragment>
                    );
                  }

                  // Retracted message display (visible only to agents/admins)
                  if (message.is_retracted) {
                    return (
                      <Fragment key={message.id}>
                        {unreadSeparator}
                        <div className="flex justify-end my-1.5">
                          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/80 px-3 py-1.5 text-xs italic text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
                            <span className="flex items-center gap-1.5">
                              <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
                              </svg>
                              Message retracted
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 not-italic">
                                {formatTimestamp(message.retracted_at || message.created_at)}
                              </span>
                            </span>
                          </div>
                        </div>
                      </Fragment>
                    );
                  }

                  const isInternalNote = message.message_type === 'internal_note' || message.is_internal;

                  // Requirement 4 & 5: Private Note (Internal collaboration card)
                  if (isInternalNote) {
                    const canEdit = userRole === 'admin' || (message.sender_id === userId);
                    return (
                      <Fragment key={message.id}>
                        {unreadSeparator}
                        <div
                          className="mx-auto my-2 w-full max-w-2xl rounded-lg border border-amber-200 bg-amber-50/90 p-3 shadow-sm dark:border-amber-800/60 dark:bg-amber-950/30"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-amber-200/60 pb-1.5 mb-2 dark:border-amber-800/40">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1 rounded bg-amber-200/80 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                                <svg className="w-3 h-3 text-amber-700 dark:text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                                </svg>
                                PRIVATE NOTE / INTERNAL
                              </span>
                              <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                                {message.sender_id === userId ? 'You' : (userRole === 'admin' ? 'Agent/Admin' : 'Colleague')}
                              </span>
                              {message.edited_at && (
                                <span className="text-[11px] text-amber-700/80 dark:text-amber-400/80 italic">
                                  (edited {formatTimestamp(message.edited_at)})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              <time className="text-[11px] text-amber-800/70 dark:text-amber-400/70">
                                {formatFullTimestamp(message.created_at)}
                              </time>
                              {canEdit && editingNoteId !== message.id && (
                                <button
                                  type="button"
                                  onClick={() => handleStartEditNote(message)}
                                  className="text-xs font-medium text-amber-800 hover:text-amber-950 dark:text-amber-300 dark:hover:text-amber-100 underline ml-2"
                                >
                                  Edit
                                </button>
                              )}
                            </div>
                          </div>

                          {editingNoteId === message.id ? (
                            <div className="space-y-2 mt-2">
                              <textarea
                                value={editingNoteContent}
                                onChange={(e) => setEditingNoteContent(e.target.value)}
                                rows={3}
                                className="w-full rounded border border-amber-300 bg-white p-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 dark:border-amber-700 dark:bg-slate-900 dark:text-slate-100"
                                autoFocus
                              />
                              <div className="flex justify-end gap-2">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 px-2 text-xs"
                                  onClick={handleCancelEditNote}
                                  disabled={savingNoteEdit}
                                >
                                  Cancel
                                </Button>
                                <Button
                                  size="sm"
                                  className="h-6 px-3 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                                  onClick={() => handleSaveEditNote(message.id)}
                                  disabled={savingNoteEdit || !editingNoteContent.trim()}
                                >
                                  {savingNoteEdit ? 'Saving...' : 'Save'}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="text-xs leading-relaxed text-amber-950 dark:text-amber-100 whitespace-pre-wrap">
                              {message.content.split(/(@[a-zA-Z0-9_\s.-]+?)(?=[,\.!?\s]|$)/g).map((part, i) =>
                                part.startsWith('@') ? (
                                  <span key={i} className="inline-flex items-center rounded bg-amber-200/80 px-1 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                                    {part}
                                  </span>
                                ) : (
                                  <span key={i}>{part}</span>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </Fragment>
                    );
                  }

                  const isAiMessage = info.name === 'AI Assistant' || String(message.sender_type) === 'ai';
                  const isAgent = message.sender_type === 'agent' || info.align === 'right';

                  // Requirement 5: WhatsApp-style alignment
                  // Customer or AI: Aligned to LEFT
                  if (!isAgent) {
                    return (
                      <Fragment key={message.id}>
                        {unreadSeparator}
                        <div className="flex gap-3 justify-start items-start">
                        {isAiMessage ? (
                          <Avatar
                            name="AI Assistant"
                            size="sm"
                            role="ai"
                            className="flex-shrink-0"
                          />
                        ) : (
                          <Avatar
                            name={selectedConversation?.customer_name || 'Customer'}
                            size="sm"
                            role="customer"
                            className="flex-shrink-0"
                          />
                        )}
                        <div className="max-w-[75%]">
                          <div className="mb-1 flex items-center gap-2">
                            <span className={`text-xs font-semibold ${isAiMessage ? 'text-purple-700 dark:text-purple-300' : 'text-slate-800 dark:text-slate-200'}`}>
                              {isAiMessage ? 'AI Assistant' : (selectedConversation?.customer_name || 'Customer')}
                            </span>
                            {isAiMessage && (
                              <>
                                <Badge variant="info" className="text-[10px]">
                                  AI
                                </Badge>
                                {message.ai_metadata?.model && (
                                  <span className="text-[10px] text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded font-mono">
                                    {String(message.ai_metadata.model)}
                                  </span>
                                )}
                                {message.ai_metadata?.confidence !== undefined && (
                                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                    {Math.round(Number(message.ai_metadata.confidence) * 100)}% conf
                                  </span>
                                )}
                              </>
                            )}
                            <time className="text-[11px] text-slate-400 dark:text-slate-500">
                              {formatTimestamp(message.created_at)}
                            </time>
                          </div>
                          <div className={`rounded-lg rounded-tl-none p-3 shadow-2xs text-sm ${
                            isAiMessage
                              ? 'border border-slate-200/90 bg-slate-100/80 text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100'
                              : 'border border-slate-200 bg-white text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
                          }`}>
                            {isAiMessage && String(message.content).startsWith('[DEMO AI]') && (
                              <Badge variant="info" className="mr-1 text-[10px]">
                                Demo
                              </Badge>
                            )}
                            {!(message.attachments && message.attachments.length > 0 && String(message.content || '').startsWith('[Attachment] ')) && (
                              <div className="whitespace-pre-wrap">{cleanDemoPrefix(message.content)}</div>
                            )}
                            {message.attachments && message.attachments.length > 0 && (
                              <div className="mt-1 space-y-2">
                                {message.attachments.map((att) => {
                                  const mime = att.mime_type || att.content_type || '';
                                  const isImg = mime.startsWith('image/') || att.is_image || /\.(png|jpe?g|gif|webp|bmp)$/i.test(att.original_filename);
                                  const isPasted = /^pasted-\d+/i.test(att.original_filename || '');
                                  const url = withAuthToken(att.download_url || `/api/v1/attachments/${att.id}/download`);
                                  return (
                                    <div key={att.id} className="overflow-hidden rounded-md border border-slate-200 dark:border-slate-700">
                                      {isImg ? (
                                        <button
                                          type="button"
                                          onClick={() => setPreviewImageUrl(url)}
                                          className="block group text-left w-full"
                                        >
                                          <AuthenticatedImage
                                            src={url}
                                            alt={att.original_filename}
                                            className="max-h-56 max-w-full rounded object-contain bg-slate-100 dark:bg-slate-900 hover:opacity-90 transition-opacity"
                                          />
                                          <span className="flex items-center gap-1.5 text-[11px] truncate p-1 text-slate-600 dark:text-slate-300">
                                            <span className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${isPasted ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300' : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'}`}>
                                              {isPasted ? 'Pasted' : 'Attached'}
                                            </span>
                                            {!isPasted && <span className="truncate">{att.original_filename}</span>}
                                          </span>
                                        </button>
                                      ) : (
                                        <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-2 hover:underline text-xs text-blue-600 dark:text-blue-400">
                                          <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-slate-700 dark:bg-slate-700 dark:text-slate-200">Attached</span>
                                          <span className="truncate">{att.original_filename}</span>
                                        </a>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                            {message.original_conversation_id && message.original_conversation_id !== selectedConversation?.id && (
                              <span className="block mt-1 text-[10px] text-slate-400 italic">
                                (merged from #{message.original_conversation_id})
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </Fragment>
                  );
                }

                // Agent: Aligned to RIGHT (WhatsApp style)
                const isCurrentUser = message.sender_id === userId;
                const agentDisplayName = isCurrentUser ? 'You' : (userRole === 'admin' ? 'Agent' : 'Staff');

                return (
                  <Fragment key={message.id}>
                    {unreadSeparator}
                    <div className="flex gap-3 justify-end items-start">
                      <div className="max-w-[75%] flex flex-col items-end">
                        <div className="mb-1 flex items-center gap-2">
                          <time className="text-[11px] text-slate-400 dark:text-slate-500">
                            {formatTimestamp(message.created_at)}
                          </time>
                          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                            {agentDisplayName}
                          </span>
                        </div>
                        <div className="rounded-lg rounded-tr-none bg-blue-600 text-white p-3 shadow-sm text-sm whitespace-pre-wrap">
                          {!(message.attachments && message.attachments.length > 0 && String(message.content || '').startsWith('[Attachment] ')) && (
                            <div>{message.content}</div>
                          )}
                          {message.attachments && message.attachments.length > 0 && (
                            <div className="mt-1 space-y-2">
                              {message.attachments.map((att) => {
                                const mime = att.mime_type || att.content_type || '';
                                const isImg = mime.startsWith('image/') || att.is_image || /\.(png|jpe?g|gif|webp|bmp)$/i.test(att.original_filename);
                                const isPasted = /^pasted-\d+/i.test(att.original_filename || '');
                                const url = withAuthToken(att.download_url || `/api/v1/attachments/${att.id}/download`);
                                return (
                                  <div key={att.id} className="overflow-hidden rounded-md border border-blue-400/30 bg-blue-700/40">
                                    {isImg ? (
                                      <button
                                        type="button"
                                        onClick={() => setPreviewImageUrl(url)}
                                        className="block group text-left w-full"
                                      >
                                        <AuthenticatedImage
                                          src={url}
                                          alt={att.original_filename}
                                          className="max-h-56 max-w-full rounded object-contain bg-black/10 hover:opacity-90 transition-opacity"
                                        />
                                        <span className="flex items-center gap-1.5 text-[11px] truncate p-1 text-blue-100">
                                          <span className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${isPasted ? 'bg-white/25 text-white' : 'bg-blue-900/50 text-blue-100'}`}>
                                            {isPasted ? 'Pasted' : 'Attached'}
                                          </span>
                                          {!isPasted && <span className="truncate">{att.original_filename}</span>}
                                        </span>
                                      </button>
                                    ) : (
                                      <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-2 hover:underline text-xs text-white">
                                        <span className="rounded bg-blue-900/50 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-blue-100">Attached</span>
                                        <span className="truncate">{att.original_filename}</span>
                                      </a>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {message.original_conversation_id && message.original_conversation_id !== selectedConversation?.id && (
                            <span className="block mt-1 text-[10px] text-blue-200 italic">
                              (merged from #{message.original_conversation_id})
                            </span>
                          )}
                        </div>
                      </div>
                      <Avatar
                        name={agentDisplayName}
                        size="sm"
                        className="bg-blue-600 text-white flex-shrink-0"
                      />
                    </div>
                  </Fragment>
                );
                })}
              </>
            )}
              <div ref={messagesEndRef} />
            </div>

            {/* Floating New Message Indicator */}
            {hasUnseenNewMessage && (
              <div className="absolute bottom-28 right-8 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setHasUnseenNewMessage(false);
                    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-full shadow-lg transition-transform hover:scale-105 active:scale-95 animate-bounce"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                  </svg>
                  <span>New message</span>
                </button>
              </div>
            )}

            {/* Requirement 6: 5-Second Undo Toast Banner */}
            {undoMessage && undoMessage.timeLeft > 0 && (
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 rounded-lg shadow-lg border border-slate-700 dark:border-slate-300 mx-4 mb-2 animate-in fade-in slide-in-from-bottom-2 duration-200">
                <div className="flex items-center gap-2.5 text-xs">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span>Message sent to customer. Undo window: <strong>{undoMessage.timeLeft}s</strong></span>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  className="h-6 px-2.5 text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white"
                  onClick={() => handleUndoMessage(undoMessage.id)}
                >
                  Undo
                </Button>
              </div>
            )}

            {/* Composer */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-shrink-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsInternal(false)}
                    className={`rounded-md px-3 py-1 text-xs font-medium ${!isInternal ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-500 dark:text-slate-400'}`}
                  >
                    Reply
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsInternal(true)}
                    className={`rounded-md px-3 py-1 text-xs font-medium ${isInternal ? 'bg-amber-100 text-amber-800 shadow-sm dark:bg-amber-900/40 dark:text-amber-200' : 'text-slate-500 dark:text-slate-400'}`}
                  >
                    Private Note
                  </button>
                </div>
                {isInternal && (
                  <Badge variant="warning" className="text-[10px]">Only visible to agents</Badge>
                )}
                <div className="flex items-center gap-1">
                  <button type="button" onClick={handleGenerateAiSuggestion} className="rounded p-2 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-900/20" disabled={isGeneratingSuggestion || !selectedConversation}>
                    {isGeneratingSuggestion ? 'Generating...' : 'AI'}
                  </button>
                  <div className="relative">
                      <input
                        type="file"
                        ref={fileInputRef}
                        multiple
                        accept="image/*,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip"
                        className="hidden"
                        onChange={handleAttachmentSelect}
                        aria-label="Upload attachment"
                      />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isUploading}
                      className="rounded p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                      aria-label={isUploading ? 'Uploading attachment' : 'Attach file'}
                      title="Attach file"
                    >
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                      </svg>
                    </button>
                  </div>
                  <div className="relative">
                    <button type="button" onClick={() => setShowCannedMenu((v) => !v)} className="rounded p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800" aria-label="Insert canned response" title="Canned responses">
                      <span className="text-xs font-medium">CR</span>
                    </button>
                    {showCannedMenu && (
                      <div className="absolute bottom-full right-0 z-20 mb-1 w-64 rounded border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                        {cannedResponses.slice(0, 6).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setMessageInput((prev) => prev + c.content);
                              setShowCannedMenu(false);
                            }}
                            className="w-full truncate rounded px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            {c.title}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="relative">
                    <button type="button" onClick={() => setShowKnowledgeMenu((v) => !v)} className="rounded p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800" aria-label="Knowledge base">
                      <span className="text-xs font-medium">KB</span>
                    </button>
                    {showKnowledgeMenu && (
                      <div className="absolute bottom-full right-0 z-20 mb-1 w-56 rounded border border-slate-200 bg-white p-2 text-xs text-slate-500 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                        Use KB through AI suggestion or open `/help` to search published articles.
                      </div>
                    )}
                  </div>
                  <div className="relative">
                    <button type="button" onClick={() => setShowEmojiMenu((v) => !v)} className="rounded p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800" aria-label="Insert emoji">
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.828 14.828a4 4 0 01-5.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    </button>
                    {showEmojiMenu && (
                      <div className="absolute bottom-full right-0 z-30 mb-2 w-64 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl dark:border-slate-700 dark:bg-slate-900 animate-in fade-in zoom-in-95 duration-100">
                        <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          <span>Emoji Picker</span>
                          <button
                            type="button"
                            onClick={() => setShowEmojiMenu(false)}
                            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                          >
                            ×
                          </button>
                        </div>
                        <div className="grid grid-cols-8 gap-1">
                          {[
                            '😀', '😃', '😄', '😊', '😍', '🥰', '🤔', '😎',
                            '👍', '👎', '👏', '🙏', '🙌', '🤝', '👋', '✍️',
                            '🎉', '✨', '🔥', '💯', '⭐', '❤️', '💡', '🚀',
                            '✅', '❌', '⚠️', 'ℹ️', '❓', '👀', '📎', '☕'
                          ].map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => {
                                setMessageInput((prev) => prev + emoji);
                              }}
                              className="rounded p-1 text-base hover:bg-slate-100 dark:hover:bg-slate-800 text-center transition-transform hover:scale-125"
                              title={emoji}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {pendingFiles.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {pendingFiles.map((item, idx) => (
                    <div
                      key={`${item.file.name}-${idx}`}
                      className={`inline-flex items-center gap-2 rounded-md border px-2 py-1 text-xs ${
                        item.source === 'pasted'
                          ? 'border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.file.name}
                          className="h-8 w-8 rounded object-cover border border-black/10"
                        />
                      ) : (
                        <span className="text-[10px] font-semibold uppercase">FILE</span>
                      )}
                      <div className="flex flex-col leading-tight">
                        <span className={`w-fit rounded px-1 py-0.5 text-[9px] font-semibold uppercase ${
                          item.source === 'pasted'
                            ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-200'
                            : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                        }`}>
                          {item.source === 'pasted' ? 'Pasted' : 'Attached'}
                        </span>
                        <span className="max-w-[160px] truncate text-[11px]" title={item.file.name}>
                          {item.source === 'pasted' ? 'Screenshot / Image' : item.file.name} ({(item.file.size / 1024).toFixed(0)} KB)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                          setPendingFiles((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="ml-0.5 text-slate-400 hover:text-rose-600"
                        aria-label={`Remove ${item.file.name}`}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <div className="relative">
                    {/* Mention Autocomplete Dropdown for Composer */}
                    {mentionTarget === 'message' && matchingAgents.length > 0 && (
                      <div className="absolute bottom-full left-0 z-30 mb-2 max-h-48 w-64 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          Mention Agent
                        </div>
                        {matchingAgents.map((agent) => (
                          <button
                            key={agent.id}
                            type="button"
                            onClick={() => insertMention(agent)}
                            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Avatar name={agent.full_name} size="sm" />
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-slate-900 dark:text-white">
                                {agent.full_name}
                              </p>
                              <p className="truncate text-[10px] text-slate-400">{agent.email}</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="relative w-full">
                      <textarea
                        value={messageInput}
                        onPaste={handleComposerPaste}
                        onChange={(e) => {
                          handleTextareaChange(e.target.value, 'message', e.target.selectionStart || 0);
                        }}
                        onKeyUp={(e) => {
                          const target = e.target as HTMLTextAreaElement;
                          handleTextareaChange(target.value, 'message', target.selectionStart || 0);
                        }}
                        placeholder={isInternal ? 'Write a private note (only agents can see this, type @ to mention)...' : 'Type a message or paste an image/file...'}
                        rows={isComposerExpanded ? 6 : 2}
                        className={`w-full px-4 py-2.5 pr-8 text-sm border rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none ${
                          isInternal
                            ? 'border-amber-300 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100'
                            : 'border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
                        }`}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSendMessage();
                          }
                        }}
                        disabled={isSending}
                      />
                      <button
                        type="button"
                        onClick={() => setIsComposerExpanded((v) => !v)}
                        className="absolute top-2.5 right-2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded"
                        title={isComposerExpanded ? 'Collapse composer' : 'Expand composer'}
                      >
                        {isComposerExpanded ? (
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        ) : (
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                          </svg>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
                <Button
                  onClick={handleSendMessage}
                  disabled={isSending || isUploading || (!messageInput.trim() && pendingFiles.length === 0)}
                  className={`px-6 py-2.5 h-10 flex-shrink-0 ${isInternal ? 'bg-amber-600 hover:bg-amber-700' : ''}`}
                >
                  {isSending ? 'Sending...' : isInternal ? 'Add Note' : 'Send'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Right Panel Toggle (mobile) */}
        <div className="xl:hidden fixed bottom-4 right-4 z-40">
          <Button
            variant="outline"
            size="icon"
            onClick={() => setRightPanelOpen(!rightPanelOpen)}
            aria-label={rightPanelOpen ? 'Close details panel' : 'Open details panel'}
            className="shadow-lg"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={rightPanelOpen ? 'M15 19l-7-7 7-7' : 'M9 5l7 7-7 7'} />
            </svg>
          </Button>
        </div>
      </main>

      {/* Right Panel: Conversation Details */}
      <aside
        className="flex flex-col transition-all duration-300 bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 overflow-hidden"
        style={{ width: rightPanelOpen ? 330 : 56, minWidth: rightPanelOpen ? 330 : 56, maxWidth: rightPanelOpen ? 330 : 56 }}
        aria-label="Conversation details"
      >
        {!rightPanelOpen ? (
          <div className="flex h-full flex-col items-center py-3">
            <button
              type="button"
              onClick={() => {
                setRightPanelOpen(true);
                setRightDetailsSection(null);
              }}
              aria-label="Expand customer details"
              className="w-full flex flex-col items-center gap-2 px-1 py-2 text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors rounded-lg group"
              title="Click Customer Details header to expand"
            >
              <svg className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              <span className="text-[10px] font-semibold tracking-wider uppercase [writing-mode:vertical-rl] rotate-180 text-slate-500 group-hover:text-blue-600">
                Customer Details
              </span>
            </button>
            <div className="mt-3 flex flex-col items-center gap-2 text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800 pt-3">
              <button
                type="button"
                title="Contact information"
                onClick={() => {
                  setRightPanelOpen(true);
                  setRightDetailsSection('contact');
                }}
                className="rounded p-2 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-blue-600"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
              </button>
              <button
                type="button"
                title="Conversation properties"
                onClick={() => {
                  setRightPanelOpen(true);
                  setRightDetailsSection('properties');
                }}
                className="rounded p-2 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-blue-600"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
              </button>
              <button
                type="button"
                title="Time logs"
                onClick={() => {
                  setRightPanelOpen(true);
                  setRightDetailsSection('time');
                }}
                className="rounded p-2 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-blue-600"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </button>
              <button
                type="button"
                title="Recent timeline"
                onClick={() => {
                  setRightPanelOpen(true);
                  setRightDetailsSection('timeline');
                }}
                className="rounded p-2 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-blue-600"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col h-full">
            {/* Panel Header - Accordion toggle */}
            <div
              className="p-3 border-b border-slate-200 dark:border-slate-800 flex-shrink-0 flex items-center justify-between cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors select-none"
              onClick={() => setRightPanelOpen(false)}
              title="Click Customer Details header to collapse"
            >
              <div className="flex items-center gap-2">
                <svg className="w-4 h-4 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Customer Details</h2>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={(e) => { e.stopPropagation(); setRightPanelOpen(false); }}
                aria-label="Collapse details panel"
                className="text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </Button>
            </div>

          {/* Panel Content */}
          <div className="flex-1 overflow-y-auto p-3 space-y-3" style={{ minHeight: 0 }}>
            {!selectedConversation && (
              <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                Select a conversation to see customer details, tasks and timeline.
              </div>
            )}
            {selectedConversation && (
              <>
                 <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                   <button
                     type="button"
                     className="flex w-full items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                     onClick={() => setShowContactDetails((v) => !v)}
                   >
                     <span>Contact Information</span>
                     <svg className={`h-4 w-4 transition-transform ${showContactDetails ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                     </svg>
                   </button>
                   <div className="mt-3 space-y-2">
                     <div className="flex items-center gap-3">
                       <Avatar name={selectedConversation.customer_name || 'Guest Visitor'} size="lg" role="customer" className="flex-shrink-0" />
                       <div className="min-w-0 flex-1">
                         <p className="truncate text-sm font-medium text-slate-900 dark:text-white">
                           {selectedConversation.customer_name || 'Unknown Customer'}
                         </p>
                         <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                           {selectedConversation.customer_email || ''}
                         </p>
                       </div>
                     </div>
                     {showContactDetails && (
                       <div className="space-y-1.5 border-t border-slate-200 pt-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
                         <div className="flex items-center justify-between gap-2">
                           <span className="text-slate-500 dark:text-slate-400">Customer ID</span>
                           <span className="font-medium text-slate-900 dark:text-slate-100">{selectedConversation.customer_id}</span>
                         </div>
                         <div className="flex items-center justify-between gap-2">
                           <span className="text-slate-500 dark:text-slate-400">Channel</span>
                           <Badge variant="info" className="capitalize">{selectedConversation.channel || 'website'}</Badge>
                         </div>
                         <div className="flex items-center justify-between gap-2">
                           <span className="text-slate-500 dark:text-slate-400">Conversations</span>
                           <span className="font-medium text-slate-900 dark:text-slate-100">{conversations.filter((c) => c.customer_id === selectedConversation.customer_id).length}</span>
                         </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500 dark:text-slate-400">Current status</span>
                            <Badge variant={getStatusBadgeVariant(selectedConversation.status)}>{selectedConversation.status.replace('_', ' ')}</Badge>
                          </div>
                          {userRole !== 'admin' && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => {
                                  setContactName(selectedConversation.customer_name || '');
                                  setContactEmail(selectedConversation.customer_email || '');
                                  setShowContactEdit(true);
                                }}
                              >
                                Edit contact
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => {
                                  router.push('/agent/contacts');
                                }}
                              >
                                All contacts
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                   </div>
                 </div>

                 {/* Linked Conversations */}
                 <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                   <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                     <span>Linked Conversations ({linkedConversations.length})</span>
                     <Button
                       variant="ghost"
                       size="sm"
                       className="h-6 text-[11px] px-2"
                       onClick={() => { setLinkTargetId(''); setShowLinkModal(true); }}
                     >
                       + Link conversation
                     </Button>
                   </div>
                   <div className="mt-2 space-y-2 text-xs">
                     {linkedConversations.length === 0 ? (
                       <p className="text-slate-400 dark:text-slate-500 italic py-1">No linked conversations</p>
                     ) : (
                       linkedConversations.map((link) => (
                         <div
                           key={link.id}
                           className="flex items-center justify-between gap-2 p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                         >
                           <button
                             type="button"
                             onClick={() => handleSelectConversation({ id: link.linked_conversation_id } as ConversationListItem)}
                             className="text-left font-medium text-blue-600 dark:text-blue-400 hover:underline truncate"
                             title={`Go to conversation ${link.chat_id || `#${link.linked_conversation_id}`}`}
                           >
                             {link.chat_id || `#${link.linked_conversation_id}`} • {link.subject || link.customer_name || 'Conversation'}
                             <span className="block text-[10px] text-slate-400 font-normal">
                               Status: {link.status}
                             </span>
                           </button>
                           <Button
                             variant="ghost"
                             size="sm"
                             className="h-5 px-1.5 text-[10px] text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30"
                             onClick={() => handleUnlinkConversation(link.linked_conversation_id)}
                             title="Unlink"
                           >
                             Unlink
                           </Button>
                         </div>
                       ))
                     )}
                   </div>
                 </div>

                 {/* Time Logs */}
                 <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                   <button
                     type="button"
                     className="w-full text-left flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider"
                     onClick={() => setShowTimeLogs((v) => !v)}
                   >
                     <span>Time Logs</span>
                     <svg className={`w-4 h-4 transition-transform ${showTimeLogs ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                     </svg>
                   </button>
                   {showTimeLogs && (
                     <div className="mt-2 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                       <div className="flex items-center justify-between gap-2">
                         <span>Created</span>
                         <span>{formatFullTimestamp(selectedConversation.created_at)}</span>
                       </div>
                       <div className="flex items-center justify-between gap-2">
                         <span>Messages</span>
                         <span>{messages.length}</span>
                       </div>
                       <div className="flex items-center justify-between gap-2">
                         <span>Last updated</span>
                         <span>{formatFullTimestamp(selectedConversation.updated_at)}</span>
                       </div>
                     </div>
                   )}
                 </div>

                 {/* Conversation Properties */}
                 <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                   <button
                     type="button"
                     className="flex w-full items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                     onClick={() => setShowPropertiesDetails((v) => !v)}
                   >
                     <span>Customer Properties</span>
                     <svg className={`h-4 w-4 transition-transform ${showPropertiesDetails ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                     </svg>
                   </button>
                   {showPropertiesDetails && (
                     <div className="mt-2 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                       <div className="flex items-center justify-between gap-2">
                         <span className="text-slate-500 dark:text-slate-400">Status</span>
                         <Badge variant={getStatusBadgeVariant(selectedConversation.status)}>
                           {selectedConversation.status.replace('_', ' ')}
                         </Badge>
                       </div>
                       <div className="flex items-center justify-between gap-2">
                         <span className="text-slate-500 dark:text-slate-400">Priority</span>
                         <Badge variant={getPriorityBadgeVariant(selectedConversation.priority || 'normal')}>
                           {selectedConversation.priority || 'normal'}
                         </Badge>
                       </div>
                       <div className="flex items-center justify-between gap-2">
                         <span className="text-slate-500 dark:text-slate-400">Assigned agent</span>
                         <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                           {selectedConversation.assigned_agent_name || 'Unassigned'}
                         </span>
                       </div>
                       <div className="flex items-center justify-between gap-2">
                         <span className="text-slate-500 dark:text-slate-400">Channel</span>
                         <span className="font-medium capitalize text-slate-900 dark:text-slate-100">
                           {selectedConversation.channel || 'website'}
                         </span>
                       </div>
                       {selectedConversation.tags && selectedConversation.tags.length > 0 && (
                         <div className="flex items-start justify-between gap-2">
                           <span className="text-slate-500 dark:text-slate-400">Tags</span>
                           <div className="flex flex-wrap justify-end gap-1">
                             {selectedConversation.tags.map((tag) => (
                               <button
                                 key={tag}
                                 type="button"
                                 onClick={() => handleTagRemove(tag)}
                                 title={`Remove tag ${tag}`}
                                 className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 hover:bg-red-100 hover:text-red-700 dark:bg-blue-900/40 dark:text-blue-300"
                               >
                                 {tag}
                               </button>
                             ))}
                           </div>
                         </div>
                       )}
                     </div>
                   )}
                 </div>

                 {/* Recent Timeline */}
                 <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                   <button
                     type="button"
                     className="flex w-full items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                     onClick={() => setShowTimeline((v) => !v)}
                   >
                     <span>Recent Timeline</span>
                     <svg className={`h-4 w-4 transition-transform ${showTimeline ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                     </svg>
                   </button>
                   {showTimeline && (
                     <div className="mt-2 space-y-1.5 text-xs">
                       <div className="flex items-start gap-2 text-slate-500 dark:text-slate-400">
                         <div className="mt-1 h-2 w-2 flex-shrink-0 rounded-full bg-blue-500" />
                         <div className="min-w-0">
                           <p>Conversation created</p>
                           <p className="text-[10px] text-slate-400 dark:text-slate-500">
                             {formatFullTimestamp(selectedConversation.created_at)}
                           </p>
                         </div>
                       </div>
                       {(assignmentHistory || []).slice(-5).map((entry, index) => {
                         const e = entry as Record<string, unknown>;
                         const toId = e.to_agent_id ?? e.agent_id;
                         const toName = e.to_agent_name ?? e.agent_name ?? (toId ? agents.find(a => a.id === Number(toId))?.full_name : null) ?? 'Assigned Agent';
                         return (
                           <div key={`assignment-${index}`} className="flex items-start gap-2 text-slate-500 dark:text-slate-400">
                             <div className="mt-1 h-2 w-2 flex-shrink-0 rounded-full bg-indigo-500" />
                             <div className="min-w-0">
                               <p>Assigned to {String(toName)}</p>
                               <p className="text-[10px] text-slate-400 dark:text-slate-500">
                                 {formatFullTimestamp(e.assigned_at as string | undefined)}
                               </p>
                             </div>
                           </div>
                         );
                       })}
                       {messages
                         .filter((m) => m.message_type === 'system_event' || m.sender_type === 'system')
                         .slice(-5)
                         .map((event) => (
                           <div key={`event-${event.id}`} className="flex items-start gap-2 text-slate-500 dark:text-slate-400">
                             <div className="mt-1 h-2 w-2 flex-shrink-0 rounded-full bg-orange-500" />
                             <div className="min-w-0">
                               <p className="break-words">{cleanDemoPrefix(event.content)}</p>
                               <p className="text-[10px] text-slate-400 dark:text-slate-500">
                                 {formatFullTimestamp(event.created_at)}
                               </p>
                             </div>
                           </div>
                         ))}
                       {conversations.filter(
                         (c) => c.customer_id === selectedConversation.customer_id && c.id !== selectedConversation.id,
                       ).length > 0 && (
                         <div className="mt-2 border-t border-slate-200 pt-2 dark:border-slate-700">
                           <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                             Previous conversations
                           </p>
                           {conversations
                             .filter(
                               (c) => c.customer_id === selectedConversation.customer_id && c.id !== selectedConversation.id,
                             )
                             .slice(0, 5)
                             .map((prev) => (
                               <button
                                 key={prev.id}
                                 type="button"
                                 onClick={() => handleSelectConversation(prev)}
                                 className="flex w-full items-center justify-between gap-2 rounded px-1 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                               >
                                 <span className="min-w-0 flex-1 truncate text-slate-600 dark:text-slate-300">
                                   #{prev.id} {prev.subject || 'No Subject'}
                                 </span>
                                 <span className="flex-shrink-0 text-[10px] text-slate-400 dark:text-slate-500">
                                   {formatTimestamp(prev.last_message_at || prev.updated_at)}
                                 </span>
                               </button>
                             ))}
                         </div>
                       )}
                       {selectedConversation.resolved_at && (
                         <div className="flex items-start gap-2 text-emerald-600 dark:text-emerald-400">
                           <div className="mt-1 h-2 w-2 flex-shrink-0 rounded-full bg-emerald-500" />
                           <div className="min-w-0">
                             <p>Conversation resolved</p>
                             <p className="text-[10px] opacity-80">
                               {formatFullTimestamp(selectedConversation.resolved_at)}
                             </p>
                           </div>
                         </div>
                       )}
                       {selectedConversation.closed_at && (
                         <div className="flex items-start gap-2 text-slate-500 dark:text-slate-400">
                           <div className="mt-1 h-2 w-2 flex-shrink-0 rounded-full bg-slate-400" />
                           <div className="min-w-0">
                             <p>Conversation closed</p>
                             <p className="text-[10px] text-slate-400 dark:text-slate-500">
                               {formatFullTimestamp(selectedConversation.closed_at)}
                             </p>
                           </div>
                         </div>
                       )}
                     </div>
                   )}
                 </div>

                 {/* Custom Fields */}
                 {customFields.length > 0 && (
                   <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                     <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">Custom Fields</p>
                     <div className="space-y-2">
                       {customFields.map((cf) => (
                         <div key={cf.custom_field_id} className="flex justify-between text-sm">
                           <span className="text-slate-600 dark:text-slate-400">{cf.field_name}</span>
                           <span className="text-slate-900 dark:text-slate-100 font-medium">{cf.value}</span>
                         </div>
                       ))}
                     </div>
                   </div>
                 )}

                 {/* Attachments */}
                 {attachments.length > 0 && (
                   <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                     <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">Attachments</p>
                     <div className="space-y-2">
                       {attachments.map((att) => {
                         const dlUrl = withAuthToken(att.download_url || `/api/v1/attachments/${att.id}/download`);
                         return (
                         <a
                           key={att.id}
                           href={dlUrl}
                           target="_blank"
                           rel="noopener noreferrer"
                           className="flex items-center gap-2 p-2 bg-white dark:bg-slate-800 rounded border border-slate-200 dark:border-slate-700 hover:border-blue-400 transition-colors"
                         >
                           <svg className="w-5 h-5 text-slate-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                             <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                           </svg>
                           <div className="flex-1 min-w-0">
                             <p className="text-sm font-medium text-blue-600 dark:text-blue-400 truncate">{att.original_filename || att.filename}</p>
                             <p className="text-xs text-slate-500 dark:text-slate-400">
                               {(att.file_size / 1024).toFixed(1)} KB • {att.mime_type}
                             </p>
                           </div>
                         </a>
                         );
                       })}
                     </div>
                   </div>
                  )}

                 {/* Assignment History - would need backend support */}
               </>
             )}
           </div>
         </div>
        )}
       </aside>

      {/* Modals */}
      {showContactEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="w-full max-w-md rounded-xl bg-white shadow-xl dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 p-4 dark:border-slate-800">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Edit Contact</h2>
              <Button variant="ghost" size="sm" onClick={() => setShowContactEdit(false)} aria-label="Close">
                ✕
              </Button>
            </div>
            <div className="space-y-4 p-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300" htmlFor="contact-name">
                  Customer name
                </label>
                <Input
                  id="contact-name"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                  placeholder="Customer name"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300" htmlFor="contact-email">
                  Email
                </label>
                <Input
                  id="contact-email"
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="customer@example.com"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <Button variant="secondary" onClick={() => setShowContactEdit(false)}>
                  Cancel
                </Button>
                <Button onClick={handleSaveContact} disabled={savingContact || !contactName.trim()}>
                  {savingContact ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showAssignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Assign Conversation</h2>
              <Button variant="ghost" size="sm" onClick={() => { setShowAssignModal(false); setAssignAgentId(''); setAssignNote(''); }}>
                ✕
              </Button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Assign to Agent</label>
                <select
                  value={assignAgentId}
                  onChange={(e) => setAssignAgentId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">Unassign (Return to Queue)</option>
                  {agents.map((agent) => {
                    const eff = agent.effective_status || 'offline';
                    const isSelectable = eff === 'available';
                    const statusLabel =
                      eff === 'available'
                        ? 'Online'
                        : eff === 'busy'
                        ? 'Busy (Cannot Assign)'
                        : agent.admin_forced_offline
                        ? 'Force Offline (Admin)'
                        : 'Offline (Cannot Assign)';
                    return (
                      <option key={agent.id} value={String(agent.id)} disabled={!isSelectable}>
                        {agent.full_name} ({agent.email}) — {statusLabel} ({agent.active_conversations ?? 0}/{agent.max_conversations ?? 5} active)
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Note (optional)</label>
                <textarea
                  value={assignNote}
                  onChange={(e) => setAssignNote(e.target.value)}
                  rows={3}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="Add a note for the assigned agent..."
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => { setShowAssignModal(false); setAssignAgentId(''); setAssignNote(''); }}>
                  Cancel
                </Button>
                <Button
                  onClick={handleAssign}
                  disabled={
                    (!assignAgentId && assignAgentId !== '') ||
                    Boolean(assignAgentId && (agents.find((a) => String(a.id) === assignAgentId)?.effective_status || 'offline') !== 'available')
                  }
                >
                  Assign
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showResolveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Resolve Conversation</h2>
              <Button variant="ghost" size="sm" onClick={() => { setShowResolveModal(false); setResolveDetails(''); }}>
                ✕
              </Button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Resolution Details (optional)</label>
                <textarea
                  value={resolveDetails}
                  onChange={(e) => setResolveDetails(e.target.value)}
                  rows={4}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="Describe how this was resolved..."
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => { setShowResolveModal(false); setResolveDetails(''); }}>
                  Cancel
                </Button>
                <Button onClick={handleResolve}>
                  Resolve
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPriorityModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Change Priority</h2>
              <Button variant="ghost" size="sm" onClick={() => setShowPriorityModal(false)}>
                ✕
              </Button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Priority</label>
                <select
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => setShowPriorityModal(false)}>
                  Cancel
                </Button>
                <Button onClick={handlePriorityChange}>
                  Update
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showTagModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Add Tag</h2>
              <Button variant="ghost" size="sm" onClick={handleTagModalClose}>
                ✕
              </Button>
            </div>
            <div className="p-4 space-y-4">
              {availableTags.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">Configured Tags</label>
                  <div className="flex flex-wrap gap-1.5">
                    {availableTags.map((t) => {
                      const already = (selectedConversation?.tags || []).includes(t.name);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={already}
                          onClick={() => setNewTag(t.name)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
                            already
                              ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed dark:border-slate-800 dark:bg-slate-800'
                              : newTag === t.name
                              ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                          }`}
                        >
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Tag Name</label>
                <Input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  placeholder="e.g. billing, vip, urgent"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleTagAdd();
                    }
                  }}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={handleTagModalClose}>
                  Cancel
                </Button>
                <Button onClick={handleTagAdd} disabled={!newTag.trim()}>
                  Add Tag
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showLinkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Link Related Conversation</h2>
              <Button variant="ghost" size="sm" onClick={() => setShowLinkModal(false)}>
                ✕
              </Button>
            </div>
            <div className="p-4 space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Linking connects two conversations so agents can quickly navigate between them. Histories and messages remain separate.
              </p>
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Target Conversation ID or Chat ID
                </label>
                <Input
                  value={linkTargetId}
                  onChange={(e) => setLinkTargetId(e.target.value)}
                  placeholder="e.g. 42 or OC-2026-000001"
                  className="w-full"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleLinkConversation();
                    }
                  }}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => setShowLinkModal(false)}>
                  Cancel
                </Button>
                <Button onClick={handleLinkConversation} disabled={isLinking || !linkTargetId.trim()}>
                  {isLinking ? 'Linking...' : 'Link conversation'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showMergeModal && (() => {
        const trimmed = mergeTargetId.trim();
        const targetConv = conversations.find(
          (c) =>
            String(c.id) === trimmed ||
            (c.chat_id && c.chat_id.toLowerCase() === trimmed.toLowerCase())
        );
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-lg w-full">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Merge Conversation</h2>
                <Button variant="ghost" size="sm" onClick={() => setShowMergeModal(false)}>
                  ✕
                </Button>
              </div>
              <div className="p-4 space-y-4">
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200">
                  <strong>Warning:</strong> All messages, notes, and attachments from this conversation (#{selectedConversation?.id}) will be moved into the target conversation. This conversation will be permanently marked as <strong>Merged</strong> and closed for new replies.
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Target Conversation ID or Chat ID to Merge Into
                  </label>
                  <Input
                    value={mergeTargetId}
                    onChange={(e) => setMergeTargetId(e.target.value)}
                    placeholder="e.g. 101 or OC-2026-000001"
                    className="w-full"
                  />
                </div>

                {/* Source & Target Comparison Details */}
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
                  <div className="font-semibold text-slate-700 dark:text-slate-300">Merge Comparison</div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <div className="font-semibold text-slate-900 dark:text-white mb-1">Source (Will be Closed)</div>
                      <div className="text-slate-600 dark:text-slate-400"><strong>ID:</strong> {selectedConversation?.chat_id || `#${selectedConversation?.id}`}</div>
                      <div className="text-slate-600 dark:text-slate-400 truncate"><strong>Subject:</strong> {selectedConversation?.subject || 'No subject'}</div>
                      <div className="text-slate-600 dark:text-slate-400 truncate"><strong>Customer:</strong> {selectedConversation?.customer_name || 'Customer'} {selectedConversation?.customer_email ? `(${selectedConversation.customer_email})` : ''}</div>
                    </div>
                    <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <div className="font-semibold text-slate-900 dark:text-white mb-1">Target (Will Receive Messages)</div>
                      <div className="text-slate-600 dark:text-slate-400"><strong>ID:</strong> {targetConv?.chat_id || (targetConv?.id ? `#${targetConv.id}` : (trimmed ? `#${trimmed}` : '—'))}</div>
                      <div className="text-slate-600 dark:text-slate-400 truncate"><strong>Subject:</strong> {targetConv?.subject || (trimmed ? 'Target conversation' : '—')}</div>
                      <div className="text-slate-600 dark:text-slate-400 truncate"><strong>Customer:</strong> {targetConv ? `${targetConv.customer_name} (${targetConv.customer_email || 'No email'})` : (trimmed ? 'Verified on merge' : '—')}</div>
                    </div>
                  </div>
                </div>

                {/* Explicit confirmation requirement */}
                <div className="flex items-start gap-2 pt-1 p-2 rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800/40">
                  <input
                    id="confirm-merge-explicit"
                    type="checkbox"
                    checked={confirmMergeExplicit}
                    onChange={(e) => setConfirmMergeExplicit(e.target.checked)}
                    className="mt-0.5 rounded border-red-300 text-red-600 focus:ring-red-500"
                  />
                  <label htmlFor="confirm-merge-explicit" className="text-xs text-red-900 dark:text-red-200 font-medium cursor-pointer">
                    I confirm that I want to merge Source #{selectedConversation?.id} into Target #{mergeTargetId.trim() || '___'}, moving all messages and closing Source #{selectedConversation?.id}.
                  </label>
                </div>

                <div className="flex items-start gap-2 pt-1">
                  <input
                    id="confirm-cross-customer"
                    type="checkbox"
                    checked={confirmCrossCustomer}
                    onChange={(e) => setConfirmCrossCustomer(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <label htmlFor="confirm-cross-customer" className="text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    Confirm cross-customer merge (if target conversation belongs to a different customer account, administrator permission required)
                  </label>
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <Button variant="secondary" onClick={() => setShowMergeModal(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    onClick={handleMergeConversation}
                    disabled={isMerging || !mergeTargetId.trim() || !confirmMergeExplicit}
                    className="bg-red-600 hover:bg-red-700 text-white"
                  >
                    {isMerging ? 'Merging...' : 'Merge conversation'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {showDeleteModal && selectedConversation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-md w-full border border-red-200 dark:border-red-900">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-red-600 dark:text-red-400 flex items-center gap-2">
                <span>⚠️</span> Delete Conversation
              </h2>
              <Button variant="ghost" size="sm" onClick={() => setShowDeleteModal(false)}>✕</Button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-sm text-slate-700 dark:text-slate-300">
                Are you sure you want to permanently delete conversation <strong className="font-mono text-red-600 dark:text-red-400">{selectedConversation.chat_id || `#${selectedConversation.id}`}</strong>?
              </p>
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                <strong>Permanent Deletion:</strong> All messages, private notes, attachments, tasks, and ratings will be deleted. This cannot be undone. An audit log entry will be preserved.
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => setShowDeleteModal(false)} disabled={isDeleting}>Cancel</Button>
                <Button
                  onClick={handleDeleteConversation}
                  disabled={isDeleting}
                  className="bg-red-600 hover:bg-red-700 text-white font-medium"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Export Modal */}
      {showExportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl max-w-lg w-full border border-slate-200 dark:border-slate-800">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <span>📊</span> Export Conversations
              </h2>
              <Button variant="ghost" size="sm" onClick={() => setShowExportModal(false)}>✕</Button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Export Format
                </label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="exportFormat"
                      value="csv"
                      checked={exportFormat === 'csv'}
                      onChange={() => setExportFormat('csv')}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="font-medium text-slate-800 dark:text-slate-200">CSV (.csv)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="exportFormat"
                      value="xlsx"
                      checked={exportFormat === 'xlsx'}
                      onChange={() => setExportFormat('xlsx')}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Excel (.xlsx)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date From
                  </label>
                  <input
                    type="date"
                    value={exportDateFrom}
                    onChange={(e) => setExportDateFrom(e.target.value)}
                    className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 dark:[color-scheme:dark] p-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date To
                  </label>
                  <input
                    type="date"
                    value={exportDateTo}
                    onChange={(e) => setExportDateTo(e.target.value)}
                    className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 dark:[color-scheme:dark] p-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Timezone
                </label>
                <select
                  value={exportTimezone}
                  onChange={(e) => {
                    const val = e.target.value;
                    setExportTimezone(val);
                    setPreferredTimeZone(val);
                  }}
                  className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 p-2 text-xs"
                >
                  {TIMEZONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.value === 'auto'
                        ? `Auto-detect (${getTimeZoneShortLabel(getPreferredTimeZone('auto'))})`
                        : opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  Applies to downloaded CSV/Excel timestamps and your app display preference.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Fields to Include
                </label>
                <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-slate-800/50 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700">
                  {[
                    { id: 'chat_id', label: 'Chat ID' },
                    { id: 'subject', label: 'Subject' },
                    { id: 'status', label: 'Status' },
                    { id: 'priority', label: 'Priority' },
                    { id: 'customer_name', label: 'Customer Name' },
                    { id: 'customer_email', label: 'Customer Email' },
                    { id: 'assigned_agent_name', label: 'Assigned Agent' },
                    { id: 'created_at', label: 'Created At' },
                    { id: 'updated_at', label: 'Updated At' },
                    { id: 'transcript', label: 'Full Transcript' },
                  ].map((field) => (
                    <label key={field.id} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportFields.includes(field.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setExportFields((prev) => [...prev, field.id]);
                          } else {
                            setExportFields((prev) => prev.filter((f) => f !== field.id));
                          }
                        }}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span className="text-slate-700 dark:text-slate-300">{field.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <Button variant="secondary" onClick={() => setShowExportModal(false)} disabled={isExporting}>
                  Cancel
                </Button>
                <Button
                  onClick={handleDownloadExport}
                  disabled={isExporting || exportFields.length === 0}
                  className="bg-blue-600 hover:bg-blue-700 text-white"
                >
                  {isExporting ? 'Generating Report...' : `Export ${exportFormat.toUpperCase()}`}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Full Size Image Preview Modal */}
      {previewImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs"
          onClick={() => setPreviewImageUrl(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
            <AuthenticatedImage
              src={previewImageUrl}
              alt="Attachment Preview"
              className="max-h-[85vh] max-w-full rounded-lg object-contain shadow-2xl"
            />
            <div className="mt-3 flex gap-3">
              <a
                href={previewImageUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 bg-white/20 hover:bg-white/30 text-white rounded text-xs font-medium backdrop-blur transition-colors"
              >
                Open in new tab ↗
              </a>
              <button
                type="button"
                onClick={() => setPreviewImageUrl(null)}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-medium shadow"
              >
                Close (Esc)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import {
  ActionIcon,
  Affix,
  Alert,
  Badge,
  Box,
  Button,
  Divider,
  Group,
  Loader,
  Menu,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  Tooltip,
} from '@mantine/core';
import { BarChart } from '@mantine/charts';
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconHistory,
  IconLayoutSidebarRight,
  IconLayoutSidebarRightCollapse,
  IconMessageChatbot,
  IconPlus,
  IconSend,
  IconThumbDown,
  IconThumbUp,
  IconWindowMaximize,
  IconX,
} from '@tabler/icons-react';
import type {
  AssistantStructuredMessage,
  DeepLinkPayload,
  FollowUpOption,
  PortalContextPayload,
  UILanguage,
} from '@chatbox/shared';
import { apiFetch, streamChatMessage } from '../api';

interface ChatTurn {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  structured?: AssistantStructuredMessage;
  feedback?: 1 | -1 | null;
  streaming?: boolean;
}

interface Props {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  isDocked: boolean;
  setIsDocked: (docked: boolean) => void;
  activeCentre: string;
  setActiveCentre: (code: string) => void;
  allowedCentres: Array<{ code: string; name: string }>;
  hasNationalScope: boolean;
  language: UILanguage;
  setLanguage: (lang: UILanguage) => void;
  currentPage: string;
  selectedRecordId: string | null;
  onNavigateDeepLink: (link: DeepLinkPayload) => void;
}

/**
 * Floating Chat Bubble that opens a persistent chat window and docks/undocks into a right side panel
 * with one click (Approved Decision G4-3 Option C + Step B8).
 */
export function DockableChatAssistant({
  isOpen,
  setIsOpen,
  isDocked,
  setIsDocked,
  activeCentre,
  setActiveCentre,
  allowedCentres,
  hasNationalScope,
  language,
  setLanguage,
  currentPage,
  selectedRecordId,
  onNavigateDeepLink,
}: Props) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [historyList, setHistoryList] = useState<Array<{ id: string; title: string; updated_at: string }>>([]);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [expandedFloating, setExpandedFloating] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadHistoryList = async () => {
    try {
      const res = await apiFetch<{ conversations: Array<{ id: string; title: string; updated_at: string }> }>(
        '/api/conversations'
      );
      setHistoryList(res.conversations);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadHistoryList();
    }
  }, [isOpen]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, isOpen]);

  const loadConversation = async (id: string) => {
    try {
      const res = await apiFetch<{
        conversation: { id: string; title: string };
        messages: Array<{
          id: string;
          sender: 'user' | 'assistant';
          content_text: string;
          structured_payload: AssistantStructuredMessage | null;
          feedback: 1 | -1 | null;
        }>;
      }>(`/api/conversations/${id}`);
      setConversationId(res.conversation.id);
      setTurns(
        res.messages.map((m) => ({
          id: m.id,
          sender: m.sender,
          text: m.content_text,
          structured: m.structured_payload ?? undefined,
          feedback: m.feedback,
        }))
      );
    } catch {
      // ignore
    }
  };

  const startNewChat = () => {
    setConversationId(null);
    setTurns([]);
  };

  const sendMessage = async (rawText: string, explicitIntentOverride?: string | null) => {
    const trimmed = rawText.trim();
    if (!trimmed || busy) return;

    // Client-side defense-in-depth: never hold obvious 15-16 digit card numbers in React input state
    setInput('');
    setBusy(true);

    const tempUserId = `u-${Date.now()}`;
    const tempAsstId = `a-${Date.now()}`;
    const displaySafe = trimmed.replace(/(?<![A-Za-z0-9-])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9:-])/g, '[REDACTED_INPUT]');

    setTurns((prev) => [
      ...prev,
      { id: tempUserId, sender: 'user', text: displaySafe },
      { id: tempAsstId, sender: 'assistant', text: '', streaming: true },
    ]);

    const context: PortalContextPayload = {
      currentPage,
      selectedRecordId,
      activeCentreCode: activeCentre === 'ALL' ? null : activeCentre,
      language,
    };

    try {
      await streamChatMessage({
        message: trimmed,
        conversationId,
        explicitIntentOverride,
        context,
        onToken: (delta) => {
          setTurns((prev) =>
            prev.map((t) => (t.id === tempAsstId ? { ...t, text: t.text + delta } : t))
          );
        },
        onComplete: (finalMsg) => {
          setConversationId(finalMsg.conversationId);
          setTurns((prev) =>
            prev.map((t) =>
              t.id === tempAsstId
                ? {
                    id: finalMsg.messageId,
                    sender: 'assistant',
                    text: finalMsg.text,
                    structured: finalMsg,
                    streaming: false,
                  }
                : t
            )
          );
          // Auto-navigate if the user asked `open_portal_page` and got an allowed deepLink!
          if (
            finalMsg.status === 'answered' &&
            finalMsg.toolUsed === 'open_portal_page' &&
            finalMsg.deepLinks &&
            finalMsg.deepLinks.length > 0
          ) {
            onNavigateDeepLink(finalMsg.deepLinks[0]);
          }
          loadHistoryList();
        },
      });
    } catch (err: any) {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === tempAsstId
            ? { ...t, text: `Error: ${err?.message || 'Request failed'}`, streaming: false }
            : t
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const handleFeedback = async (msgId: string, val: 1 | -1) => {
    setTurns((prev) => prev.map((t) => (t.id === msgId ? { ...t, feedback: val } : t)));
    try {
      await apiFetch(`/api/messages/${msgId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ feedback: val }),
      });
    } catch {
      // ignore
    }
  };

  const handleOptionClick = (opt: FollowUpOption, turnStatus?: AssistantStructuredMessage['status']) => {
    if (turnStatus === 'clarify_ambiguous') {
      // Pass explicitIntentOverride so clicking an ambiguous clarification button resolves cleanly!
      sendMessage(opt.queryText, opt.value);
    } else {
      sendMessage(opt.queryText, null);
    }
  };

  // Closed state: Floating Chat Bubble in bottom-right corner
  if (!isOpen) {
    return (
      <Affix position={{ bottom: 22, right: 22 }} zIndex={300}>
        <Button
          size="md"
          radius="xl"
          color="indigo"
          leftSection={<IconMessageChatbot size={20} />}
          onClick={() => setIsOpen(true)}
          style={{ boxShadow: '0 8px 24px rgba(30, 41, 59, 0.28)' }}
        >
          {language === 'hi' ? 'एडमिन सहायक (चैट)' : 'Admin Assistant'}
        </Button>
      </Affix>
    );
  }

  const centreSelectData = [
    ...(hasNationalScope ? [{ value: 'ALL', label: 'All Centres (National)' }] : []),
    ...allowedCentres.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` })),
  ];

  const renderMarkdownBold = (txt: string) => {
    const lines = txt.split('\n');
    return lines.map((line, li) => {
      const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
      return (
        <Text key={li} size="sm" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5 }} mb={4}>
          {parts.map((part, pi) => {
            if (part.startsWith('**') && part.endsWith('**')) {
              return (
                <Text span fw={700} key={pi}>
                  {part.slice(2, -2)}
                </Text>
              );
            }
            if (part.startsWith('`') && part.endsWith('`')) {
              return (
                <Badge key={pi} variant="light" color="gray" size="sm" radius="sm" mx={2}>
                  {part.slice(1, -1)}
                </Badge>
              );
            }
            return <React.Fragment key={pi}>{part}</React.Fragment>;
          })}
        </Text>
      );
    });
  };

  const chatBody = (
    <Stack gap={0} h="100%" style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <Box p="xs" bg="indigo.9" c="white">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <IconMessageChatbot size={20} />
            <Box>
              <Text fw={700} size="sm">
                {language === 'hi' ? 'एडमिन सहायक' : 'Admin Assistant'}
              </Text>
              <Text size="xs" c="indigo.1">
                Page: {currentPage} {selectedRecordId ? `• ${selectedRecordId}` : ''}
              </Text>
            </Box>
          </Group>

          <Group gap={4} wrap="nowrap">
            <SegmentedControl
              size="xs"
              value={language}
              onChange={(v) => setLanguage(v as UILanguage)}
              data={[
                { label: 'EN', value: 'en' },
                { label: 'हिं', value: 'hi' },
              ]}
            />
            <Tooltip label="New conversation">
              <ActionIcon variant="subtle" color="gray.0" onClick={startNewChat}>
                <IconPlus size={17} />
              </ActionIcon>
            </Tooltip>
            <Menu shadow="md" width={260} position="bottom-end">
              <Menu.Target>
                <Tooltip label="Conversation history (private to you)">
                  <ActionIcon variant="subtle" color="gray.0">
                    <IconHistory size={17} />
                  </ActionIcon>
                </Tooltip>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Your Private Conversations</Menu.Label>
                {historyList.length === 0 ? (
                  <Menu.Item disabled>No saved chats yet</Menu.Item>
                ) : (
                  historyList.slice(0, 12).map((h) => (
                    <Menu.Item key={h.id} onClick={() => loadConversation(h.id)}>
                      <Text size="xs" lineClamp={1}>
                        {h.title}
                      </Text>
                    </Menu.Item>
                  ))
                )}
              </Menu.Dropdown>
            </Menu>

            {!isDocked && (
              <Tooltip label={expandedFloating ? 'Compact floating size' : 'Expand floating window'}>
                <ActionIcon
                  variant="subtle"
                  color="gray.0"
                  onClick={() => setExpandedFloating((e) => !e)}
                >
                  <IconWindowMaximize size={16} />
                </ActionIcon>
              </Tooltip>
            )}

            <Tooltip label={isDocked ? 'Undock to floating window' : 'Dock into right side panel'}>
              <ActionIcon variant="subtle" color="gray.0" onClick={() => setIsDocked(!isDocked)}>
                {isDocked ? <IconLayoutSidebarRightCollapse size={18} /> : <IconLayoutSidebarRight size={18} />}
              </ActionIcon>
            </Tooltip>

            <Tooltip label="Minimize to chat bubble">
              <ActionIcon variant="subtle" color="gray.0" onClick={() => setIsOpen(false)}>
                <IconX size={18} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>

        <Group mt={6} gap="xs" grow>
          <Select
            size="xs"
            value={activeCentre}
            onChange={(v) => v && setActiveCentre(v)}
            data={centreSelectData}
            aria-label="Active Centre Context"
          />
        </Group>
      </Box>

      {/* Messages Area */}
      <ScrollArea style={{ flex: 1 }} p="sm">
        <Stack gap="sm">
          {turns.length === 0 && (
            <Paper withBorder p="sm" bg="gray.0">
              <Text size="sm" fw={600} mb={4}>
                {language === 'hi'
                  ? 'नमस्ते! मैं आपका लोकल एडमिन पोर्टल सहायक हूँ।'
                  : 'Welcome! Ask data or navigation questions in English, Hindi, or Hinglish.'}
              </Text>
              <Text size="xs" c="dimmed" mb="xs">
                Every number is queried deterministically with server-side role & centre checks.
              </Text>
              <Group gap={6}>
                <Button
                  size="compact-xs"
                  variant="light"
                  onClick={() => sendMessage('What was revenue yesterday vs last Saturday?')}
                >
                  Revenue yesterday vs last Saturday
                </Button>
                <Button
                  size="compact-xs"
                  variant="light"
                  onClick={() => sendMessage("Open Saturday's party bookings")}
                >
                  Open Saturday&apos;s party bookings
                </Button>
                <Button
                  size="compact-xs"
                  variant="light"
                  onClick={() => sendMessage('What can you help me with?')}
                >
                  My allowed tools
                </Button>
              </Group>
            </Paper>
          )}

          {turns.map((turn) => (
            <Paper
              key={turn.id}
              p="sm"
              radius="md"
              withBorder={turn.sender === 'assistant'}
              bg={turn.sender === 'user' ? 'indigo.0' : 'white'}
              style={{
                alignSelf: turn.sender === 'user' ? 'flex-end' : 'stretch',
                maxWidth: turn.sender === 'user' ? '88%' : '100%',
              }}
            >
              {turn.streaming && !turn.text && (
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="xs" c="dimmed">
                    Checking permissions & querying local data...
                  </Text>
                </Group>
              )}

              {renderMarkdownBold(turn.text)}

              {/* Structured Table */}
              {turn.structured?.table && turn.structured.table.rows.length > 0 && (
                <Box mt="xs" style={{ overflowX: 'auto' }}>
                  <Text size="xs" fw={700} c="dimmed" mb={4}>
                    {turn.structured.table.title}
                  </Text>
                  <Table striped highlightOnHover withTableBorder withColumnBorders fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        {turn.structured.table.columns.map((col) => (
                          <Table.Th
                            key={col.key}
                            style={{ textAlign: col.align || 'left', whiteSpace: 'nowrap' }}
                          >
                            {col.label}
                          </Table.Th>
                        ))}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {turn.structured.table.rows.slice(0, 15).map((r, ri) => (
                        <Table.Tr key={ri}>
                          {turn.structured!.table!.columns.map((col) => (
                            <Table.Td
                              key={col.key}
                              style={{ textAlign: col.align || 'left', whiteSpace: 'nowrap' }}
                            >
                              {String(r[col.key] ?? '-')}
                            </Table.Td>
                          ))}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Box>
              )}

              {/* Structured Chart */}
              {turn.structured?.chart && turn.structured.chart.data.length > 0 && (
                <Box mt="sm">
                  <Text size="xs" fw={700} c="dimmed" mb={6}>
                    {turn.structured.chart.title}
                  </Text>
                  <BarChart
                    h={190}
                    data={turn.structured.chart.data}
                    dataKey={turn.structured.chart.xKey}
                    series={turn.structured.chart.series}
                    tickLine="y"
                  />
                </Box>
              )}

              {/* Deep-Link Navigation Buttons */}
              {turn.structured?.deepLinks && turn.structured.deepLinks.length > 0 && (
                <Group gap="xs" mt="xs">
                  {turn.structured.deepLinks.map((dl, di) => (
                    <Button
                      key={di}
                      size="xs"
                      variant="light"
                      color="teal"
                      rightSection={<IconArrowUpRight size={14} />}
                      onClick={() => onNavigateDeepLink(dl)}
                    >
                      {dl.label}
                    </Button>
                  ))}
                </Group>
              )}

              {/* Clickable Follow-Up / Ambiguity / Missing-Detail Option Chips */}
              {turn.structured?.options && turn.structured.options.length > 0 && (
                <Group gap={6} mt="xs">
                  {turn.structured.options.map((opt, oi) => (
                    <Button
                      key={oi}
                      size="compact-xs"
                      variant="outline"
                      color="indigo"
                      onClick={() => handleOptionClick(opt, turn.structured?.status)}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </Group>
              )}

              {/* Metadata badge + Thumbs Up/Down feedback */}
              {turn.sender === 'assistant' && !turn.streaming && turn.structured && (
                <>
                  <Divider my={6} />
                  <Group justify="space-between">
                    <Group gap={4}>
                      {turn.structured.intent && (
                        <Badge size="xs" variant="dot" color="indigo">
                          {turn.structured.intent}
                        </Badge>
                      )}
                      {turn.structured.confidence !== undefined && (
                        <Text size="10px" c="dimmed">
                          conf={turn.structured.confidence.toFixed(2)} • Δ={turn.structured.margin?.toFixed(2)} •{' '}
                          {turn.structured.latencyMs}ms
                        </Text>
                      )}
                    </Group>
                    <Group gap={2}>
                      <ActionIcon
                        size="xs"
                        variant={turn.feedback === 1 ? 'filled' : 'subtle'}
                        color="green"
                        aria-label="Thumbs up"
                        onClick={() => handleFeedback(turn.id, 1)}
                      >
                        <IconThumbUp size={13} />
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant={turn.feedback === -1 ? 'filled' : 'subtle'}
                        color="red"
                        aria-label="Thumbs down"
                        onClick={() => handleFeedback(turn.id, -1)}
                      >
                        <IconThumbDown size={13} />
                      </ActionIcon>
                    </Group>
                  </Group>
                </>
              )}
            </Paper>
          ))}
          <div ref={bottomRef} />
        </Stack>
      </ScrollArea>

      {/* Input Area + Permanent Card Warning (G4-3 & Section 11) */}
      <Box p="xs" style={{ borderTop: '1px solid var(--mantine-color-gray-3)' }} bg="gray.0">
        <Alert
          variant="light"
          color="orange"
          p={6}
          mb={6}
          icon={<IconAlertTriangle size={14} />}
          styles={{ message: { fontSize: 11 } }}
        >
          {language === 'hi'
            ? 'कभी भी भुगतान कार्ड नंबर या CVV दर्ज न करें।'
            : 'Never enter payment-card details or CVV. Card digits are automatically blocked & redacted.'}
        </Alert>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <Textarea
            style={{ flex: 1 }}
            autosize
            minRows={1}
            maxRows={3}
            size="xs"
            placeholder={
              language === 'hi'
                ? 'English, हिंदी या Hinglish में सवाल पूछें...'
                : 'Ask in English, Hindi, or Hinglish...'
            }
            value={input}
            onChange={(e) => setInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage(input);
              }
            }}
          />
          <ActionIcon
            size="lg"
            color="indigo"
            variant="filled"
            disabled={!input.trim() || busy}
            onClick={() => sendMessage(input)}
            aria-label="Send message"
          >
            <IconSend size={16} />
          </ActionIcon>
        </Group>
      </Box>
    </Stack>
  );

  // Docked right side panel mode
  if (isDocked) {
    return (
      <Box
        h="100%"
        style={{
          borderLeft: '1px solid var(--mantine-color-gray-3)',
          background: 'white',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {chatBody}
      </Box>
    );
  }

  // Floating persistent chat window mode
  return (
    <Affix position={{ bottom: 16, right: 16 }} zIndex={300}>
      <Paper
        shadow="xl"
        radius="md"
        withBorder
        style={{
          width: expandedFloating ? 640 : 440,
          height: expandedFloating ? '82vh' : 590,
          maxWidth: '95vw',
          maxHeight: '88vh',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {chatBody}
      </Paper>
    </Affix>
  );
}

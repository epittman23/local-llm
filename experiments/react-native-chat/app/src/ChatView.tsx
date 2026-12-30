import * as Crypto from 'expo-crypto';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, FlatList, KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import type { Socket } from 'socket.io-client';
import { connect, defaultModel, openChat, requestReply, type Session, SignedOut } from './backend';
import { apply, ask, branch, EMPTY, isWhole, type Message, readThread, type ServerEvent, type Thread } from './thread';
import { Button, Header, Notice, styles, useColors } from './ui';

/** One message. Memoised, so a streaming reply redraws itself and not the chat above it. */
const Row = memo(function Row({ message: m }: { message: Message }) {
	const c = useColors();
	const mine = m.role === 'user';
	return (
		<View
			style={[
				{ marginHorizontal: 16, marginVertical: 8 },
				mine && { alignSelf: 'flex-end', maxWidth: '85%', padding: 12, borderRadius: 14, backgroundColor: c.surface }
			]}
		>
			{Boolean(m.content) && (
				<Text selectable style={[styles.body, { color: c.text }]}>
					{m.content}
				</Text>
			)}
			{!mine && !m.done && !m.content && <Text style={[styles.body, { color: c.muted }]}>Thinking…</Text>}
			{m.error && <Text style={[styles.body, { color: c.danger }]}>{m.error}</Text>}
		</View>
	);
});

export function ChatView(p: {
	session: Session;
	chat: { id: string; title: string } | null;
	onBack: () => void;
	onSignOut: (why: string) => void;
}) {
	const c = useColors();
	const { session, onSignOut } = p;
	const [thread, setThread] = useState<Thread>(EMPTY);
	const [loaded, setLoaded] = useState(!p.chat);
	const [error, setError] = useState<string | null>(null);
	const [title, setTitle] = useState(p.chat?.title ?? 'New chat');
	const [draft, setDraft] = useState('');
	const [online, setOnline] = useState(false);
	const [asking, setAsking] = useState(false);
	const chatId = useRef(p.chat?.id ?? null);
	const socket = useRef<Socket | null>(null);

	const failed = useCallback(
		(e: unknown) => (e instanceof SignedOut ? onSignOut(e.message) : setError((e as Error).message)),
		[onSignOut]
	);
	/** The load under way, with the events that arrive meanwhile. Only the newest one's answer is used. */
	const loading = useRef<{ events: ServerEvent[] } | null>(null);
	const [syncing, setSyncing] = useState(false);
	const load = useCallback(async (): Promise<Thread | null> => {
		if (!chatId.current) return null;
		const mine = { events: [] as ServerEvent[] };
		loading.current = mine;
		setSyncing(true);
		try {
			const record = await openChat(session, chatId.current);
			if (loading.current !== mine) return null;
			// The copy may be older than an event that came while it travelled, such as the reply's end.
			const fresh = mine.events.filter(isWhole).reduce(apply, readThread(record));
			setThread(fresh);
			setTitle(record.title);
			setLoaded(true);
			setError(null);
			return fresh;
		} catch (e) {
			if (loading.current === mine) failed(e);
			return null;
		} finally {
			if (loading.current === mine) {
				loading.current = null;
				setSyncing(false);
			}
		}
	}, [session, failed]);

	useEffect(() => {
		const s = connect(session);
		socket.current = s;
		// Whatever was missed while away or offline is in the stored chat.
		s.on('connect', () => {
			setOnline(true);
			void load();
		});
		s.on('disconnect', () => setOnline(false));
		s.on('events', (event: ServerEvent) => {
			loading.current?.events.push(event);
			if (event.data?.type === 'chat:title' && event.chat_id === chatId.current) setTitle(String(event.data.data));
			setThread((shown) => apply(shown, event));
		});
		void load();
		// iOS suspends the app in the background, and its socket with it.
		const app = AppState.addEventListener('change', (state) => {
			if (state === 'active' && !s.connected) s.connect();
			else if (state === 'active') void load();
		});
		return () => {
			app.remove();
			s.disconnect();
		};
	}, [session, load]);

	const messages = branch(thread);
	const last = messages.at(-1);
	const writing = last?.role === 'assistant' && !last.done;
	const canSend = Boolean(draft.trim()) && online && loaded && !syncing && !writing && !asking;

	const send = async () => {
		const socketId = socket.current?.id;
		if (!canSend || !socketId) return;
		const text = draft.trim();
		setAsking(true);
		setError(null);
		const ids = { user: Crypto.randomUUID(), reply: Crypto.randomUUID() };
		try {
			const model = [...messages].reverse().find((m) => m.model)?.model ?? (await defaultModel(session));
			const asked = ask(thread, text, model, ids, Math.floor(Date.now() / 1000));
			setThread(asked.thread);
			setDraft('');
			chatId.current = await requestReply(session, { chatId: chatId.current, socketId, user: asked.user, reply: asked.reply });
		} catch (e) {
			// Not saved, as far as is known: a later question must not follow on from it. The answer may
			// have been lost and not the question, so a saved chat is read again to find out.
			const saved = e instanceof SignedOut ? null : await load();
			if (saved?.messages[ids.user]) return;
			if (!saved) setThread(thread);
			setDraft((typed) => (typed ? `${text}\n${typed}` : text));
			failed(e);
		} finally {
			setAsking(false);
		}
	};

	return (
		<KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
			<Header title={title} left={<Button plain label="‹ Chats" name="Back to chats" onPress={p.onBack} />} />
			{!loaded ? (
				error ? (
					<Notice text={error} action={{ label: 'Try again', onPress: () => void load() }} />
				) : (
					<Notice busy text="Opening the chat…" />
				)
			) : messages.length === 0 ? (
				<Notice text={error ?? 'Ask anything to start.'} />
			) : (
				// Inverted, so it opens at the newest message and stays there as a reply grows.
				<FlatList
					inverted
					style={styles.fill}
					data={[...messages].reverse()}
					keyExtractor={(m) => m.id}
					renderItem={({ item }) => <Row message={item} />}
					maintainVisibleContentPosition={{ minIndexForVisible: 1, autoscrollToTopThreshold: 40 }}
					keyboardDismissMode="interactive"
					keyboardShouldPersistTaps="handled"
				/>
			)}
			{loaded && !online && (
				<Text accessibilityLiveRegion="polite" style={{ color: c.muted, paddingHorizontal: 16, paddingBottom: 4 }}>
					Connecting to the server…
				</Text>
			)}
			{loaded && error && messages.length > 0 && (
				<Text accessibilityRole="alert" style={{ color: c.danger, paddingHorizontal: 16, paddingBottom: 4 }}>
					{error}
				</Text>
			)}
			<View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12 }}>
				<TextInput
					accessibilityLabel="Message"
					multiline
					value={draft}
					onChangeText={setDraft}
					placeholder="Message"
					placeholderTextColor={c.muted}
					style={[styles.input, styles.fill, { maxHeight: 140, color: c.text, borderColor: c.muted, backgroundColor: c.surface }]}
				/>
				<Button label="Send" onPress={send} disabled={!canSend} />
			</View>
		</KeyboardAvoidingView>
	);
}

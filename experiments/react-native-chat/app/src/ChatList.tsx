import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text } from 'react-native';
import { type ChatRow, listChats, type Session, SignedOut } from './backend';
import { Button, Header, Notice, styles, useColors } from './ui';

export function ChatList(p: {
	session: Session;
	onOpen: (chat: ChatRow | null) => void;
	onSignOut: (why?: string) => void;
}) {
	const c = useColors();
	const [chats, setChats] = useState<ChatRow[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const next = useRef<number | null>(1);
	const loading = useRef(false);
	const { session, onSignOut } = p;

	const load = useCallback(
		async (page: number) => {
			if (loading.current) return;
			loading.current = true;
			setError(null);
			try {
				const rows = await listChats(session, page);
				next.current = rows.length ? page + 1 : null;
				setChats((shown) => {
					const before = page === 1 ? [] : (shown ?? []);
					const known = new Set(before.map((r) => r.id));
					return [...before, ...rows.filter((r) => !known.has(r.id))];
				});
			} catch (e) {
				if (e instanceof SignedOut) onSignOut(e.message);
				else setError((e as Error).message);
			} finally {
				loading.current = false;
			}
		},
		[session, onSignOut]
	);
	useEffect(() => void load(1), [load]);

	return (
		<>
			<Header
				title="Chats"
				left={<Button plain label="Sign out" onPress={() => onSignOut()} />}
				right={<Button label="New chat" onPress={() => p.onOpen(null)} />}
			/>
			{chats === null ? (
				error ? (
					<Notice text={error} action={{ label: 'Try again', onPress: () => void load(1) }} />
				) : (
					<Notice busy text="Loading your chats…" />
				)
			) : (
				<FlatList
					data={chats}
					keyExtractor={(row) => row.id}
					contentContainerStyle={{ flexGrow: 1 }}
					refreshing={refreshing}
					onRefresh={async () => {
						setRefreshing(true);
						await load(1);
						setRefreshing(false);
					}}
					onEndReachedThreshold={0.5}
					onEndReached={() => next.current && !error && void load(next.current)}
					ListEmptyComponent={<Notice text="No chats yet." />}
					ListFooterComponent={error ? <Notice text={error} action={{ label: 'Try again', onPress: () => void load(next.current ?? 1) }} /> : undefined}
					renderItem={({ item }) => (
						<Pressable
							accessibilityRole="button"
							onPress={() => p.onOpen(item)}
							style={({ pressed }) => ({
								minHeight: 56,
								paddingHorizontal: 16,
								justifyContent: 'center',
								borderBottomWidth: StyleSheet.hairlineWidth,
								borderColor: c.line,
								backgroundColor: pressed ? c.surface : undefined
							})}
						>
							<Text numberOfLines={1} style={[styles.body, { color: c.text }]}>
								{item.title}
							</Text>
						</Pressable>
					)}
				/>
			)}
		</>
	);
}

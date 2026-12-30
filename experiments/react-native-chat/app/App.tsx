import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { type Session, signOut as endSession } from './src/backend';
import { ChatList } from './src/ChatList';
import { ChatView } from './src/ChatView';
import { clearSession, loadSession, saveSession } from './src/session';
import { SignIn } from './src/SignIn';
import { Notice, styles, useColors } from './src/ui';

type Open = { chat: { id: string; title: string } | null } | null;

export default function App() {
	const c = useColors();
	const [session, setSession] = useState<Session | null | undefined>(undefined);
	const [notice, setNotice] = useState<string | null>(null);
	const [open, setOpen] = useState<Open>(null);

	useEffect(() => void loadSession().then(setSession), []);
	/** `why`: the server ended the session itself. */
	const signOut = useCallback((why?: string) => {
		if (session && !why) void endSession(session);
		setNotice(why ?? null);
		setOpen(null);
		setSession(null);
		void clearSession();
	}, [session]);

	return (
		<SafeAreaProvider>
			<StatusBar style="auto" />
			<SafeAreaView style={[styles.fill, { backgroundColor: c.page }]}>
				{session === undefined ? (
					<Notice busy text="Starting…" />
				) : session === null ? (
					<SignIn
						notice={notice}
						onSignedIn={(s) => {
							setSession(s);
							void saveSession(s);
						}}
					/>
				) : open ? (
					<ChatView
						key={open.chat?.id ?? 'new'}
						session={session}
						chat={open.chat}
						onBack={() => setOpen(null)}
						onSignOut={signOut}
					/>
				) : (
					<ChatList session={session} onOpen={(chat) => setOpen({ chat })} onSignOut={signOut} />
				)}
			</SafeAreaView>
		</SafeAreaProvider>
	);
}

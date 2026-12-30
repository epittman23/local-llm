import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { type Session, serverAddress, signIn } from './backend';
import { Button, styles, useColors } from './ui';

export function SignIn({ notice, onSignedIn }: { notice: string | null; onSignedIn: (s: Session) => void }) {
	const c = useColors();
	const [server, setServer] = useState('');
	const [email, setEmail] = useState('');
	const [password, setPassword] = useState('');
	const [error, setError] = useState(notice);
	const [busy, setBusy] = useState(false);

	const submit = async () => {
		const address = serverAddress(server);
		if ('error' in address) return setError(address.error);
		setBusy(true);
		setError(null);
		try {
			onSignedIn(await signIn(address.url, email.trim(), password));
		} catch (e) {
			setError((e as Error).message);
			setBusy(false);
		}
	};
	const input = [styles.input, { color: c.text, borderColor: c.muted, backgroundColor: c.surface }];
	const label = [styles.label, { color: c.text }];
	return (
		<KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
			<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 12 }}>
				<Text accessibilityRole="header" style={{ color: c.text, fontSize: 26, fontWeight: '700' }}>
					Sign in to local-llm
				</Text>
				<Text style={label}>Server address</Text>
				<TextInput
					accessibilityLabel="Server address"
					style={input}
					value={server}
					onChangeText={setServer}
					autoCapitalize="none"
					autoCorrect={false}
					keyboardType="url"
					placeholder="https://laptop.example.ts.net"
					placeholderTextColor={c.muted}
				/>
				<Text style={label}>Email</Text>
				<TextInput
					accessibilityLabel="Email"
					style={input}
					value={email}
					onChangeText={setEmail}
					autoCapitalize="none"
					autoCorrect={false}
					keyboardType="email-address"
					textContentType="username"
				/>
				<Text style={label}>Password</Text>
				<TextInput
					accessibilityLabel="Password"
					style={input}
					value={password}
					onChangeText={setPassword}
					secureTextEntry
					textContentType="password"
					onSubmitEditing={submit}
				/>
				{error && (
					<Text accessibilityRole="alert" style={[styles.body, { color: c.danger }]}>
						{error}
					</Text>
				)}
				<View style={{ marginTop: 8 }}>
					<Button label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || !email || !password} />
				</View>
			</ScrollView>
		</KeyboardAvoidingView>
	);
}

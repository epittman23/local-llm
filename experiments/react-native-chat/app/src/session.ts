import * as SecureStore from 'expo-secure-store';
import type { Session } from './backend';

// The sign-in, kept in the phone's keychain.
const KEY = 'local-llm.session';

export async function loadSession(): Promise<Session | null> {
	try {
		const stored = await SecureStore.getItemAsync(KEY);
		return stored ? JSON.parse(stored) : null;
	} catch {
		return null;
	}
}
export const saveSession = (s: Session) => SecureStore.setItemAsync(KEY, JSON.stringify(s));
export const clearSession = () => SecureStore.deleteItemAsync(KEY);

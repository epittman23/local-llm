import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';

// The web app's colours, near enough to compare the two side by side.
const dark = {
	page: '#121816',
	surface: '#1a221f',
	line: '#3b4642',
	text: '#edf1ee',
	muted: '#b3bdb7',
	brand: '#83c7f2',
	onBrand: '#07151f',
	danger: '#ffa198'
};
const light: typeof dark = {
	page: '#f7f8f3',
	surface: '#ffffff',
	line: '#c9cfca',
	text: '#1b2420',
	muted: '#55615b',
	brand: '#1d5f8a',
	onBrand: '#ffffff',
	danger: '#a5251d'
};
export const useColors = () => (useColorScheme() === 'light' ? light : dark);

export function Button(p: { label: string; onPress: () => void; disabled?: boolean; plain?: boolean; name?: string }) {
	const c = useColors();
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={p.name ?? p.label}
			accessibilityState={{ disabled: p.disabled }}
			disabled={p.disabled}
			onPress={p.onPress}
			style={({ pressed }) => [
				styles.button,
				!p.plain && { backgroundColor: c.brand },
				{ opacity: p.disabled ? 0.5 : pressed ? 0.8 : 1 }
			]}
		>
			<Text style={[styles.label, { color: p.plain ? c.brand : c.onBrand }]}>{p.label}</Text>
		</Pressable>
	);
}

export function Header(p: { title: string; left?: ReactNode; right?: ReactNode }) {
	const c = useColors();
	return (
		<View style={[styles.header, { borderColor: c.line }]}>
			{p.left}
			<Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: c.text }]}>
				{p.title}
			</Text>
			{p.right}
		</View>
	);
}

/** Loading, empty or failed: the whole screen, with one thing to do about it. */
export function Notice(p: { text: string; busy?: boolean; action?: { label: string; onPress: () => void } }) {
	const c = useColors();
	return (
		<View style={styles.notice} accessibilityLiveRegion="polite">
			{p.busy && <ActivityIndicator color={c.muted} />}
			<Text style={[styles.body, { color: c.muted, textAlign: 'center' }]}>{p.text}</Text>
			{p.action && <Button {...p.action} />}
		</View>
	);
}

export const styles = StyleSheet.create({
	fill: { flex: 1 },
	body: { fontSize: 17, lineHeight: 25 },
	button: { minHeight: 44, minWidth: 44, borderRadius: 10, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
	label: { fontSize: 17, fontWeight: '600' },
	header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
	title: { flex: 1, fontSize: 18, fontWeight: '600' },
	notice: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 },
	input: { minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 17 }
});

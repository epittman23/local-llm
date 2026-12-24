import { useEffect } from 'react';
import { ConnectionBanner } from '@/components/layout/ConnectionBanner';
import { UpdateNotice } from '@/components/layout/UpdateNotice';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthProvider } from '@/lib/auth/AuthProvider';
import { I18nProvider } from '@/lib/i18n/I18nProvider';
import { QueryProvider } from '@/lib/query/QueryProvider';
import { SocketProvider } from '@/lib/socket/SocketProvider';
import { installFocusSource } from '@/lib/ui/focusSource';
import { AppRouter } from '@/routes/AppRouter';

/**
 * The persistent React root Astro mounts once (see src/pages/index.astro).
 * Provider order, outside in: i18n and query have no dependency on auth;
 * SocketProvider reads the auth store directly (it re-connects when the
 * token changes, see its own effect), so it nests inside AuthProvider
 * without needing prop drilling.
 */
export default function App() {
	// The focus outline is drawn only for focus that came from Tab (A11Y-1).
	useEffect(installFocusSource, []);
	return (
		<I18nProvider>
			<QueryProvider>
				<AuthProvider>
					<SocketProvider>
						<TooltipProvider>
							<AppRouter />
							<ConnectionBanner />
							<UpdateNotice />
							<Toaster />
						</TooltipProvider>
					</SocketProvider>
				</AuthProvider>
			</QueryProvider>
		</I18nProvider>
	);
}

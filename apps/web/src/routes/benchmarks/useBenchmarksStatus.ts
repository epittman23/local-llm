import { useQuery } from '@tanstack/react-query';
import {
	checkServe,
	getLiveStatus,
	getPrescreenSweeps,
	getRecentSweeps,
	getRetrievalStatus,
	getTestsStatus
} from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';

/** How often the section asks again. The pages poll their own state faster. */
const STATUS_POLL_MS = 10_000;

/**
 * What the machine is doing, for the chip, the line above every page and the
 * Overview. They share the pages' own query keys, so a page's Start or Stop
 * updates them at once. The recorded run is read by identity only (`GET
 * /live/status`): Live's own read summarises every sample, too much for a
 * poll on every page. Its key sits under ['live'], so whatever refreshes Live
 * refreshes it. `GET /tests/status` holds no stream open; Answers shares its
 * ['tests-status'] key.
 */
export function useBenchmarksStatus() {
	const token = useAuthStore((state) => state.token) ?? '';
	const options = { enabled: !!token, refetchInterval: STATUS_POLL_MS, retry: false } as const;
	const check = useQuery({ queryKey: ['serve-check'], queryFn: () => checkServe(token), ...options });
	const live = useQuery({ queryKey: ['live', 'status'], queryFn: () => getLiveStatus(token), ...options });
	const tune = useQuery({ queryKey: ['recent-sweeps'], queryFn: () => getRecentSweeps(token, 20), ...options });
	const prescreen = useQuery({
		queryKey: ['prescreen-sweeps'],
		queryFn: () => getPrescreenSweeps(token, 20),
		...options
	});
	const tests = useQuery({ queryKey: ['tests-status'], queryFn: () => getTestsStatus(token), ...options });
	const retrieval = useQuery({
		queryKey: ['retrieval-status'],
		queryFn: () => getRetrievalStatus(token),
		...options
	});
	const jobs = [tune, prescreen, tests, retrieval];
	const serving = [check, live];
	return {
		check: check.data,
		live: live.data,
		tune: tune.data,
		prescreen: prescreen.data,
		tests: tests.data,
		retrieval: retrieval.data,
		jobsPending: jobs.every((q) => q.isPending),
		jobsFailed: jobs.some((q) => q.isError),
		servingPending: serving.every((q) => q.isPending),
		servingFailed: serving.some((q) => q.isError)
	};
}

export type BenchmarksStatus = ReturnType<typeof useBenchmarksStatus>;

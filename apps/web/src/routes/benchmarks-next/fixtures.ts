/**
 * Invented data for the Benchmarks mockup (docs/plans/benchmarks-rework.md,
 * Phase 3). None of these figures was measured: they only give the pages a
 * realistic shape. Every page shows MockNotice saying so.
 */

export type MockState = 'idle' | 'serving' | 'testing';
export const MOCK_STATES: { value: MockState; label: string }[] = [
	{ value: 'idle', label: 'Idle' },
	{ value: 'serving', label: 'Serving' },
	{ value: 'testing', label: 'Testing' }
];

export const SERVED = {
	profile: 'qwen4',
	version: 3,
	file: 'Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf',
	configId: 'c98ef02c',
	context: 65_536,
	flags: '-ngl 99 --n-cpu-moe 40 -c 65536',
	since: '18 minutes ago'
};

export const PROFILES = ['qwen4', 'qwen38', 'qwen36', 'ling3', 'qwen3c', 'qwen25c'];

export const JOB = {
	tier: 'standard',
	benchmarks: ['HumanEval+', 'MBPP+', 'MATH-500'],
	limitMinutes: 15,
	graded: 38,
	total: 120,
	elapsed: '1 h 12 min',
	left: 'about 3 h 50 min',
	current: { benchmark: 'MBPP+', item: 'Mbpp/412', for: '2 min 41 s' },
	counts: [
		{ outcome: 'pass', n: 29 },
		{ outcome: 'fail_assert', n: 5 },
		{ outcome: 'timeout', n: 2 },
		{ outcome: 'context_limit', n: 1 },
		{ outcome: 'no_code', n: 1 }
	]
};

export type Graded = {
	benchmark: string;
	item: string;
	outcome: string;
	seconds: number;
	tokens: number;
	when: string;
};
export const LATEST: Graded[] = [
	{ benchmark: 'MBPP+', item: 'Mbpp/411', outcome: 'pass', seconds: 94, tokens: 2_310, when: '1 min ago' },
	{ benchmark: 'MBPP+', item: 'Mbpp/410', outcome: 'fail_assert', seconds: 212, tokens: 5_884, when: '4 min ago' },
	{ benchmark: 'MBPP+', item: 'Mbpp/409', outcome: 'pass', seconds: 61, tokens: 1_402, when: '8 min ago' },
	{
		benchmark: 'HumanEval+',
		item: 'HumanEval/163',
		outcome: 'timeout',
		seconds: 900,
		tokens: 21_377,
		when: '9 min ago'
	},
	{ benchmark: 'HumanEval+', item: 'HumanEval/162', outcome: 'pass', seconds: 48, tokens: 1_120, when: '24 min ago' },
	{ benchmark: 'HumanEval+', item: 'HumanEval/161', outcome: 'pass', seconds: 77, tokens: 1_956, when: '25 min ago' }
];

/** Telemetry for the tiles: 24 samples each. */
const wave = (base: number, spread: number, seed: number) =>
	Array.from(
		{ length: 24 },
		(_, i) => Math.round((base + spread * Math.sin(i / 2.3 + seed) + (i % 5) * 0.1) * 10) / 10
	);
export const TELEMETRY = [
	{
		title: 'Generation',
		value: '9.4 tokens/s',
		detail: 'Median over the last 10 min',
		series: wave(9.2, 0.8, 0),
		unit: 'tokens/s',
		tone: 1 as const
	},
	{
		title: 'Prompt processing',
		value: '81 tokens/s',
		detail: 'Median over the last 10 min',
		series: wave(80, 6, 1),
		unit: 'tokens/s',
		tone: 2 as const
	},
	{
		title: 'VRAM',
		value: '3.8 of 6.0 GiB',
		detail: '2.2 GiB spare',
		series: wave(3.8, 0.05, 2),
		unit: 'GiB',
		tone: 3 as const,
		max: 6
	},
	{
		title: 'GPU power',
		value: '71 W',
		detail: 'Capped near 100 W at 1575 MHz',
		series: wave(70, 9, 3),
		unit: 'W',
		tone: 4 as const,
		max: 100
	}
];

export const LOG_LINES = [
	'main: server is listening on http://127.0.0.1:8090 - starting the main loop',
	'srv  update_slots: all slots are idle',
	'slot launch_slot_: id  0 | task 4127 | processing task',
	'slot update_slots: id  0 | task 4127 | prompt done, n_past = 412, n_tokens = 412',
	'slot print_timing: id  0 | task 4127 | prompt eval time =  5094.31 ms /   412 tokens',
	'slot print_timing: id  0 | task 4127 |        eval time = 245718.02 ms /  2310 tokens'
];

/** Overview: the leader per tier and benchmark, against the runner-up. */
export type Leader = {
	tier: string;
	benchmark: string;
	config: string;
	configId: string;
	rate: number;
	ci: [number, number];
	ppm: number;
	change: number | null;
	verdict: 'ahead' | 'tied' | 'underpowered';
	runnerUp: string;
	lastRun: string;
};
export const LEADERS: Leader[] = [
	{
		tier: 'smoke',
		benchmark: 'HumanEval+',
		config: 'qwen4 @ n-cpu-moe 40',
		configId: 'c98ef02c',
		rate: 0.875,
		ci: [0.53, 0.98],
		ppm: 0.41,
		change: 0,
		verdict: 'underpowered',
		runnerUp: 'qwen36',
		lastRun: '2 days ago'
	},
	{
		tier: 'standard',
		benchmark: 'HumanEval+',
		config: 'qwen4 @ n-cpu-moe 40',
		configId: 'c98ef02c',
		rate: 0.84,
		ci: [0.71, 0.92],
		ppm: 0.38,
		change: 0.04,
		verdict: 'tied',
		runnerUp: 'qwen38',
		lastRun: 'running now'
	},
	{
		tier: 'standard',
		benchmark: 'MBPP+',
		config: 'qwen36 @ n-cpu-moe 34',
		configId: '5a1d7e90',
		rate: 0.79,
		ci: [0.68, 0.87],
		ppm: 0.52,
		change: null,
		verdict: 'ahead',
		runnerUp: 'qwen25c',
		lastRun: '6 days ago'
	},
	{
		tier: 'standard',
		benchmark: 'MATH-500',
		config: 'qwen38 @ draft-max 8',
		configId: '1f02bb47',
		rate: 0.66,
		ci: [0.55, 0.75],
		ppm: 0.12,
		change: -0.02,
		verdict: 'tied',
		runnerUp: 'qwen4',
		lastRun: '9 days ago'
	},
	{
		tier: 'standard',
		benchmark: 'DS-1000',
		config: 'qwen25c',
		configId: '77c03e1a',
		rate: 0.41,
		ci: [0.31, 0.52],
		ppm: 0.96,
		change: null,
		verdict: 'ahead',
		runnerUp: 'qwen3c',
		lastRun: '12 days ago'
	},
	{
		tier: 'full',
		benchmark: 'LiveCodeBench',
		config: 'qwen36 @ n-cpu-moe 34',
		configId: '5a1d7e90',
		rate: 0.29,
		ci: [0.22, 0.37],
		ppm: 0.07,
		change: null,
		verdict: 'underpowered',
		runnerUp: 'qwen4',
		lastRun: '3 weeks ago'
	}
];

export type Activity = {
	kind: 'Tests' | 'Tune' | 'Pre-screen';
	what: string;
	result: string;
	tone: 'success' | 'warning' | 'danger' | 'secondary';
	when: string;
	to: string;
};
export const RECENT: Activity[] = [
	{
		kind: 'Tests',
		what: 'qwen4 · standard',
		result: '29 of 38 so far',
		tone: 'secondary',
		when: 'running now',
		to: '/benchmarks-next/run?state=testing'
	},
	{
		kind: 'Tests',
		what: 'qwen4 · smoke',
		result: '7 of 8 passed',
		tone: 'success',
		when: '2 days ago',
		to: '/benchmarks-next/results?tier=smoke'
	},
	{
		kind: 'Tune',
		what: 'ling3 · 3 rounds',
		result: 'No better than the profile',
		tone: 'secondary',
		when: '6 days ago',
		to: '/benchmarks-next/tune?stage=tune'
	},
	{
		kind: 'Tests',
		what: 'qwen36 · standard',
		result: '2 out of time',
		tone: 'warning',
		when: '6 days ago',
		to: '/benchmarks-next/results?tier=standard'
	},
	{
		kind: 'Pre-screen',
		what: 'qwen4 · 40 points',
		result: '3 leaders load at 65,536',
		tone: 'success',
		when: '7 days ago',
		to: '/benchmarks-next/tune'
	},
	{
		kind: 'Tests',
		what: 'qwen38 · full',
		result: 'Stopped after 214 items',
		tone: 'danger',
		when: '9 days ago',
		to: '/benchmarks-next/results?tier=full'
	}
];

/** Tune, stage 1: pre-screen candidates (llama-bench, raw throughput). */
export type Candidate = {
	id: string;
	flags: string;
	gen: number;
	prompt: number;
	loads: boolean | null;
	leader: boolean;
};
export const CANDIDATES: Candidate[] = [
	{ id: 'p-17', flags: '--n-cpu-moe 38 -ub 512 -b 2048', gen: 10.9, prompt: 96.4, loads: true, leader: true },
	{ id: 'p-04', flags: '--n-cpu-moe 40 -ub 1024 -b 2048', gen: 10.6, prompt: 104.1, loads: true, leader: true },
	{ id: 'p-22', flags: '--n-cpu-moe 36 -ub 512 -b 1024', gen: 11.3, prompt: 88.0, loads: false, leader: false },
	{ id: 'p-09', flags: '--n-cpu-moe 40 -ub 512 -b 2048', gen: 10.2, prompt: 95.7, loads: true, leader: true },
	{ id: 'p-31', flags: '--n-cpu-moe 42 -ub 256 -b 1024', gen: 9.4, prompt: 71.2, loads: null, leader: false },
	{ id: 'p-12', flags: '--n-cpu-moe 44 -ub 512 -b 512', gen: 8.8, prompt: 64.9, loads: null, leader: false }
];

/** Tune, stage 2: scored rounds against the profile. */
export type Round = {
	round: number;
	config: string;
	configId: string;
	rate: number;
	ci: [number, number];
	ppm: number;
	verdict: 'better' | 'not different' | 'worse' | 'underpowered';
};
export const ROUNDS: Round[] = [
	{
		round: 0,
		config: 'qwen4 v3 (the profile)',
		configId: 'c98ef02c',
		rate: 0.84,
		ci: [0.71, 0.92],
		ppm: 0.38,
		verdict: 'not different'
	},
	{
		round: 1,
		config: 'p-04: n-cpu-moe 40, ub 1024',
		configId: '3be0914d',
		rate: 0.84,
		ci: [0.71, 0.92],
		ppm: 0.44,
		verdict: 'better'
	},
	{
		round: 1,
		config: 'p-17: n-cpu-moe 38, ub 512',
		configId: 'a07c55e2',
		rate: 0.82,
		ci: [0.69, 0.91],
		ppm: 0.41,
		verdict: 'not different'
	},
	{
		round: 2,
		config: 'p-09: n-cpu-moe 40, ub 512',
		configId: '9d4417fa',
		rate: 0.8,
		ci: [0.66, 0.89],
		ppm: 0.37,
		verdict: 'underpowered'
	}
];
export const SEARCHES = [
	{ id: 'qwen4 · 2026-12-08', stage: 'Tune, round 2 of 3', state: 'running' },
	{ id: 'ling3 · 2026-12-09', stage: 'Tune, 3 rounds', state: 'No better than the profile' },
	{ id: 'qwen38 · 2026-11-20', stage: 'Pre-screen only', state: 'Profile kept' }
];

/** Results: configurations ranked for one tier and benchmark. */
export type Config = {
	id: string;
	label: string;
	model: string;
	rate: number;
	ci: [number, number];
	ppm: number;
	items: number;
	failures: number;
	lastRun: string;
	differs: string;
};
export const CONFIGS: Config[] = [
	{
		id: 'c98ef02c',
		label: 'qwen4 @ n-cpu-moe 40',
		model: 'qwen4',
		rate: 0.84,
		ci: [0.71, 0.92],
		ppm: 0.38,
		items: 50,
		failures: 8,
		lastRun: 'running now',
		differs: 'gpu-cap 1575, cpu-turbo off'
	},
	{
		id: '9f1b6a33',
		label: 'qwen38 @ draft-max 8',
		model: 'qwen38',
		rate: 0.8,
		ci: [0.67, 0.89],
		ppm: 0.21,
		items: 50,
		failures: 10,
		lastRun: '4 days ago',
		differs: 'gpu-cap 1575, cpu-turbo off'
	},
	{
		id: '5a1d7e90',
		label: 'qwen36 @ n-cpu-moe 34',
		model: 'qwen36',
		rate: 0.76,
		ci: [0.62, 0.86],
		ppm: 0.55,
		items: 50,
		failures: 12,
		lastRun: '6 days ago',
		differs: 'gpu-cap 1575, cpu-turbo off'
	},
	{
		id: '0be7c4d1',
		label: 'qwen36 @ n-cpu-moe 34',
		model: 'qwen36',
		rate: 0.74,
		ci: [0.6, 0.84],
		ppm: 0.63,
		items: 50,
		failures: 13,
		lastRun: '5 weeks ago',
		differs: 'uncapped'
	},
	{
		id: '77c03e1a',
		label: 'qwen25c',
		model: 'qwen25c',
		rate: 0.62,
		ci: [0.48, 0.74],
		ppm: 1.31,
		items: 50,
		failures: 19,
		lastRun: '12 days ago',
		differs: 'gpu-cap 1575, cpu-turbo off'
	}
];

export type Answer = { item: string; outcome: string; seconds: number; tokens: number };
export const ANSWERS: Answer[] = [
	{ item: 'HumanEval/163', outcome: 'timeout', seconds: 900, tokens: 21_377 },
	{ item: 'HumanEval/132', outcome: 'context_limit', seconds: 611, tokens: 65_102 },
	{ item: 'HumanEval/129', outcome: 'fail_assert', seconds: 204, tokens: 6_011 },
	{ item: 'HumanEval/91', outcome: 'fail_assert', seconds: 133, tokens: 3_870 },
	{ item: 'HumanEval/38', outcome: 'no_code', seconds: 59, tokens: 1_220 },
	{ item: 'HumanEval/10', outcome: 'pass', seconds: 88, tokens: 2_204 },
	{ item: 'HumanEval/2', outcome: 'pass', seconds: 21, tokens: 412 },
	{ item: 'HumanEval/0', outcome: 'pass', seconds: 35, tokens: 806 }
];

export const PROMPT = `Please provide a self-contained Python script that solves the following problem in a markdown code block:

\`\`\`python
def is_nested(string):
    """Create a function that takes a string as input which contains only square brackets.
    The function should return True if and only if there is a valid subsequence of brackets
    where at least one bracket in the subsequence is nested.

    is_nested('[[]]') ➞ True
    is_nested('[]]]]]]][[[[[]') ➞ False
    """
\`\`\``;

export const THINKING = `The task: find a valid subsequence with at least one nested pair.
A subsequence, not a substring, so brackets can be skipped.
Collect the indices of '[' and of ']'. Walk the opens left to right and the closes right to left,
pairing an open with a close that comes after it. Two such pairs means nesting: [ [ ] ].
Check '[]]]]]]][[[[[]': opens at 0, 8..12; closes at 1..7, 13. Open 0 pairs with close 13,
open 8 needs a close after 8 that is not 13... only 13. So one pair: False. Good.`;

export const RESPONSE = `\`\`\`python
def is_nested(string):
    opens = [i for i, c in enumerate(string) if c == '[']
    closes = [i for i, c in enumerate(string) if c == ']'][::-1]
    pairs, j = 0, 0
    for i in opens:
        if j < len(closes) and i < closes[j]:
            pairs += 1
            j += 1
    return pairs >= 2
\`\`\``;

export const FAILURE = `AssertionError: is_nested('[[]][[') expected True, got False`;

/** Report: the audit and the pairwise verdicts for the selected rows. */
export const AUDIT = [
	{ check: 'Same tier and items', result: 'Yes: standard, the same 50 HumanEval+ items' },
	{ check: 'Same answer budget', result: 'Yes: the full context window, 15 min per item' },
	{ check: 'Same system prompt', result: 'Yes: assistant.txt, sha 4e1c09' },
	{ check: 'Power caps', result: 'Both capped (gpu-cap 1575, cpu-turbo off)' }
];

/** Where each of today's pages goes. */
export const MOVES =
	'Overview is new; Run holds Serve, Live and Tests; Tune holds Pre-screen and Tune; Results holds Compare, Answers and Report.';

export const pct = (v: number) => `${(v * 100).toFixed(1)}`;
export const ciText = (ci: [number, number]) => `${(ci[0] * 100).toFixed(0)}–${(ci[1] * 100).toFixed(0)}`;

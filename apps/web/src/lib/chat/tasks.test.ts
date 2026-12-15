import { afterEach, describe, expect, it } from 'vitest';
import {
	loadPlanCollapsed,
	parsePlan,
	planAtRest,
	planCollapsedByDefault,
	planCountText,
	planShown,
	planSummary,
	planUnfinished,
	savePlanCollapsed
} from './tasks';

describe('parsePlan', () => {
	it('reads a stored task list', () => {
		expect(
			parsePlan([
				{ id: 'a', content: 'Load', status: 'completed' },
				{ id: 'b', content: 'Clean', status: 'in_progress' },
				{ id: 'c', content: 'Plot', status: 'pending' },
				{ id: 'd', content: 'Publish', status: 'cancelled' }
			])
		).toEqual([
			{ id: 'a', content: 'Load', status: 'completed' },
			{ id: 'b', content: 'Clean', status: 'in_progress' },
			{ id: 'c', content: 'Plot', status: 'pending' },
			{ id: 'd', content: 'Publish', status: 'cancelled' }
		]);
	});
	it('gives an empty plan for anything that is not a list', () => {
		expect(parsePlan(null)).toEqual([]);
		expect(parsePlan(undefined)).toEqual([]);
		expect(parsePlan('[{"content":"x"}]')).toEqual([]);
		expect(parsePlan({ tasks: [] })).toEqual([]);
	});
	it('drops steps without text, numbers missing ids and reads unknown states as pending', () => {
		expect(
			parsePlan([
				null,
				{ content: '  ' },
				{ content: ' Trim me ', status: 'DONE' },
				{ id: 7, content: 'Seven', status: 'COMPLETED' }
			])
		).toEqual([
			{ id: '3', content: 'Trim me', status: 'pending' },
			{ id: '7', content: 'Seven', status: 'completed' }
		]);
	});
});

describe('summary and counts', () => {
	const plan = parsePlan([
		{ id: '1', content: 'a', status: 'completed' },
		{ id: '2', content: 'b', status: 'in_progress' },
		{ id: '3', content: 'c', status: 'pending' },
		{ id: '4', content: 'd', status: 'cancelled' }
	]);
	it('counts completed steps as done and names the current one', () => {
		expect(planSummary(plan)).toEqual({ total: 4, done: 1, cancelled: 1, current: plan[1] });
		expect(planCountText(plan)).toBe('1 of 4 done, 1 cancelled');
		expect(planCountText(plan.slice(0, 3))).toBe('1 of 3 done');
	});
	it('is unfinished while a step is pending or under way', () => {
		expect(planUnfinished(plan)).toBe(true);
		expect(planUnfinished([plan[0], plan[3]])).toBe(false);
		expect(planUnfinished([])).toBe(false);
	});
	it('shows whenever there is a plan, finished or not', () => {
		expect(planShown([])).toBe(false);
		expect(planShown([plan[0]])).toBe(true);
	});
});

describe('collapsing', () => {
	afterEach(() => sessionStorage.clear());
	const open = parsePlan([{ content: 'a' }]);
	const finished = parsePlan([{ content: 'a', status: 'completed' }]);
	it('starts collapsed at phone width, and once finished with no reply running', () => {
		expect(planCollapsedByDefault(open, false, true)).toBe(true);
		expect(planCollapsedByDefault(open, false, false)).toBe(false);
		expect(planCollapsedByDefault(finished, true, false)).toBe(false);
		expect(planCollapsedByDefault(finished, false, false)).toBe(true);
	});
	it('keeps the choice per chat', () => {
		expect(loadPlanCollapsed('c1')).toBeNull();
		savePlanCollapsed('c1', true);
		savePlanCollapsed('c2', false);
		expect(loadPlanCollapsed('c1')).toBe(true);
		expect(loadPlanCollapsed('c2')).toBe(false);
	});
});

describe('repeated ids', () => {
	it('gives each step its own id', () => {
		expect(
			parsePlan([
				{ id: 'a', content: 'one' },
				{ id: 'a', content: 'two' }
			]).map((s) => s.id)
		).toEqual(['a', 'a#2']);
	});
});

describe('planAtRest', () => {
	const plan = parsePlan([
		{ id: 'a', content: 'Load', status: 'completed' },
		{ id: 'b', content: 'Clean', status: 'in_progress' },
		{ id: 'c', content: 'Plot', status: 'pending' },
		{ id: 'd', content: 'Publish', status: 'cancelled' }
	]);
	it('reads a step left in progress as to do, and leaves the rest', () => {
		const rest = planAtRest(plan);
		expect(rest.map((s) => s.status)).toEqual(['completed', 'pending', 'pending', 'cancelled']);
		expect(planSummary(rest).current).toBeNull();
		expect(planCountText(rest)).toBe('1 of 4 done, 1 cancelled');
		expect(plan[1].status).toBe('in_progress');
	});
	it('is the same plan when no step is in progress', () => {
		const done = parsePlan([{ id: 'a', content: 'Load', status: 'completed' }]);
		expect(planAtRest(done)).toBe(done);
	});
});

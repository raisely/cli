import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	api: vi.fn(),
}));

vi.mock('../src/actions/api.js', () => ({
	default: mocks.api,
}));

import {
	getCampaignPages,
	hasPageChanged,
	uploadPage,
} from '../src/actions/pages.js';

function makePage(overrides = {}) {
	return {
		uuid: 'page-1',
		campaignUuid: 'campaign-1',
		path: '/about',
		title: 'About Us',
		internalTitle: 'About',
		name: 'legacy',
		status: 'PUBLISHED',
		body: [
			{
				type: 'row',
				blocks: [{ type: 'heading', text: 'Welcome' }],
			},
		],
		provider: 'raisely',
		condition: null,
		image: null,
		metaDescription: 'Learn more about our mission',
		socialTitle: 'About Us',
		socialDescription: 'Share our story',
		protected: false,
		...overrides,
	};
}

describe('getCampaignPages', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('fetches campaign pages with private=1, includeBody=1, and limit=999', async () => {
		const remotePages = [makePage()];
		mocks.api.mockResolvedValueOnce({ data: remotePages });

		const result = await getCampaignPages('campaign-1');

		expect(mocks.api).toHaveBeenCalledTimes(1);
		expect(mocks.api).toHaveBeenCalledWith({
			path: '/campaigns/campaign-1/pages?private=1&includeBody=1&limit=999',
		});
		expect(result).toEqual(remotePages);
	});

	test('returns an empty array when response data is missing', async () => {
		mocks.api.mockResolvedValueOnce({});

		const result = await getCampaignPages('campaign-1');

		expect(result).toEqual([]);
	});
});

describe('hasPageChanged', () => {
	test('returns false when body, metadata fields, and status all match', () => {
		const remote = makePage({
			public: true,
			updatedAt: '2026-01-01T00:00:00.000Z',
		});
		const local = makePage();

		expect(hasPageChanged(remote, local)).toBe(false);
	});

	test('returns false when nested body objects have the same content with different key order', () => {
		const remote = makePage({
			body: [{ a: 1, b: { x: true, y: 'ok' } }],
		});
		const local = makePage({
			body: [{ b: { y: 'ok', x: true }, a: 1 }],
		});

		expect(hasPageChanged(remote, local)).toBe(false);
	});

	test('returns true when remotePage is missing', () => {
		expect(hasPageChanged(undefined, makePage())).toBe(true);
	});

	test('returns true when body differs', () => {
		const remote = makePage();
		const local = makePage({
			body: [
				{
					type: 'row',
					blocks: [{ type: 'heading', text: 'Updated Heading' }],
				},
			],
		});

		expect(hasPageChanged(remote, local)).toBe(true);
	});

	test('returns true when a metadata field differs', () => {
		const remote = makePage();
		const local = makePage({ metaDescription: 'Updated meta description' });

		expect(hasPageChanged(remote, local)).toBe(true);
	});

	test('returns true when status differs', () => {
		const remote = makePage({ status: 'PUBLISHED' });
		const local = makePage({ status: 'DRAFT' });

		expect(hasPageChanged(remote, local)).toBe(true);
	});

	test('ignores fields not present on local page JSON (such as public)', () => {
		const remote = makePage({ public: false });
		const local = makePage();
		delete local.public;

		expect(hasPageChanged(remote, local)).toBe(false);
	});

	test('detects change when public is explicitly set locally and differs from remote', () => {
		const remote = makePage({ public: false });
		const local = makePage({ public: true });

		expect(hasPageChanged(remote, local)).toBe(true);
	});
});

describe('uploadPage', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('sends PATCH with patchable fields', async () => {
		mocks.api.mockResolvedValueOnce({ data: { uuid: 'page-1' } });

		await uploadPage(makePage());

		expect(mocks.api).toHaveBeenCalledTimes(1);
		expect(mocks.api).toHaveBeenCalledWith({
			path: '/pages/page-1?private=1',
			method: 'PATCH',
			json: {
				data: expect.objectContaining({
					title: 'About Us',
					status: 'PUBLISHED',
					path: '/about',
				}),
			},
		});
	});
});

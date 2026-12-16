import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	api: vi.fn(),
}));

vi.mock('../src/actions/api.js', () => ({
	default: mocks.api,
}));

import {
	DEFAULT_DRAFT_NAME,
	createPageDraft,
	deployVersionedPage,
	formatSessionDraftName,
	getCampaignPages,
	getChangedMetadata,
	getOrganisationCampaignVersioning,
	hasPageChanged,
	isBodyBlockedByVersioningError,
	isDraftConflictError,
	isDraftPublishedError,
	isStaleBaseError,
	publishPageDraft,
	savePageDraft,
	updatePageDraft,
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

describe('getOrganisationCampaignVersioning', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('returns true when enabled is true', async () => {
		mocks.api.mockResolvedValueOnce({ data: { enabled: true } });

		const result = await getOrganisationCampaignVersioning('org-1');

		expect(mocks.api).toHaveBeenCalledWith({
			path: '/organisations/org-1/campaign-versioning',
			method: 'GET',
		});
		expect(result).toBe(true);
	});

	test('returns false when enabled is false', async () => {
		mocks.api.mockResolvedValueOnce({ data: { enabled: false } });

		const result = await getOrganisationCampaignVersioning('org-1');

		expect(result).toBe(false);
	});

	test('returns false on 403 or 404', async () => {
		mocks.api
			.mockRejectedValueOnce(
				Object.assign(new Error('Forbidden'), { status: 403 })
			)
			.mockRejectedValueOnce(
				Object.assign(new Error('Not Found'), { status: 404 })
			);

		expect(await getOrganisationCampaignVersioning('org-1')).toBe(false);
		expect(await getOrganisationCampaignVersioning('org-1')).toBe(false);
	});

	test('rethrows unexpected errors such as 500', async () => {
		const serverError = Object.assign(new Error('Server Error'), {
			status: 500,
		});
		mocks.api.mockRejectedValueOnce(serverError);

		await expect(getOrganisationCampaignVersioning('org-1')).rejects.toBe(
			serverError
		);
	});
});

describe('getChangedMetadata', () => {
	test('returns only changed metadata fields including metaTitle, excluding body and status', () => {
		const remote = makePage({
			metaTitle: 'Old Meta Title',
			title: 'About Us',
			status: 'PUBLISHED',
		});
		const local = makePage({
			metaTitle: 'New Meta Title',
			title: 'About Our Team',
			status: 'DRAFT',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'New' }] }],
		});

		expect(getChangedMetadata(remote, local)).toEqual({
			title: 'About Our Team',
			metaTitle: 'New Meta Title',
		});
	});

	test('returns empty object when only body or status changed', () => {
		const remote = makePage();
		const local = makePage({
			status: 'DRAFT',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});

		expect(getChangedMetadata(remote, local)).toEqual({});
	});
});

describe('savePageDraft', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('creates a new draft named "CLI deploy" by default when no matching draft exists', async () => {
		const newBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Updated' }] },
		];
		mocks.api
			.mockResolvedValueOnce({
				data: { live: null, drafts: [], openDraft: null },
			})
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: DEFAULT_DRAFT_NAME },
			});

		const result = await savePageDraft('page-1', {
			body: newBody,
			title: 'About Us',
		});

		expect(result).toEqual({
			action: 'created',
			draftName: 'CLI deploy',
			draftUuid: 'draft-1',
		});
		expect(mocks.api).toHaveBeenNthCalledWith(1, {
			path: '/pages/page-1/drafts',
			method: 'GET',
		});
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: {
				data: {
					name: 'CLI deploy',
					body: newBody,
					title: 'About Us',
				},
			},
		});
	});

	test('reuses existing openDraft and updates in place with lockVersion when body differs', async () => {
		const oldBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Old' }] },
		];
		const newBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'New' }] },
		];
		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 3 },
					],
					openDraft: {
						uuid: 'draft-1',
						name: 'CLI deploy',
						lockVersion: 3,
						body: oldBody,
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 4 },
			});

		const result = await savePageDraft('page-1', {
			body: newBody,
			title: 'About Us',
			draftName: 'cli deploy',
		});

		expect(result).toEqual({
			action: 'updated',
			draftName: 'CLI deploy',
			draftUuid: 'draft-1',
			lockVersion: 4,
		});
		expect(mocks.api).toHaveBeenCalledTimes(2);
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts/draft-1',
			method: 'PATCH',
			json: {
				data: {
					body: newBody,
					title: 'About Us',
					lockVersion: 3,
				},
			},
		});
	});

	test('skips draft PATCH when existing open draft already has identical body', async () => {
		const sameBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Same' }] },
		];
		mocks.api.mockResolvedValueOnce({
			data: {
				drafts: [
					{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 2 },
				],
				openDraft: {
					uuid: 'draft-1',
					name: 'CLI deploy',
					lockVersion: 2,
					body: sameBody,
				},
			},
		});

		const result = await savePageDraft('page-1', {
			body: sameBody,
			title: 'About Us',
		});

		expect(result).toEqual({
			action: 'skipped',
			draftName: 'CLI deploy',
			draftUuid: 'draft-1',
			lockVersion: 2,
		});
		expect(mocks.api).toHaveBeenCalledTimes(1);
	});

	test('fetches edition body when matching draft is not openDraft', async () => {
		const localBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Local' }] },
		];
		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-other', name: 'Other', lockVersion: 1 },
						{
							uuid: 'draft-cli',
							name: 'CLI deploy',
							lockVersion: 5,
						},
					],
					openDraft: {
						uuid: 'draft-other',
						name: 'Other',
						lockVersion: 1,
						body: [],
					},
				},
			})
			.mockResolvedValueOnce({
				data: {
					uuid: 'draft-cli',
					name: 'CLI deploy',
					lockVersion: 5,
					body: localBody,
				},
			});

		const result = await savePageDraft('page-1', {
			body: localBody,
			title: 'About Us',
		});

		expect(result).toEqual({
			action: 'skipped',
			draftName: 'CLI deploy',
			draftUuid: 'draft-cli',
			lockVersion: 5,
		});
		expect(mocks.api).toHaveBeenCalledTimes(2);
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/editions/draft-cli',
			method: 'GET',
		});
	});

	test('retries with suffixed names (v2, v3) on 409 name_taken', async () => {
		const body = [{ type: 'row', blocks: [] }];
		const nameTakenErr = Object.assign(new Error('Name taken'), {
			status: 409,
			code: 'name_taken',
		});
		mocks.api
			.mockResolvedValueOnce({
				data: { drafts: [], openDraft: null },
			})
			.mockRejectedValueOnce(nameTakenErr)
			.mockRejectedValueOnce(nameTakenErr)
			.mockResolvedValueOnce({
				data: { uuid: 'draft-3', name: 'CLI deploy v3' },
			});

		const result = await savePageDraft('page-1', {
			body,
			title: 'About Us',
		});

		expect(result).toEqual({
			action: 'created',
			draftName: 'CLI deploy v3',
			draftUuid: 'draft-3',
		});
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: { data: { name: 'CLI deploy', body, title: 'About Us' } },
		});
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: { data: { name: 'CLI deploy v2', body, title: 'About Us' } },
		});
		expect(mocks.api).toHaveBeenNthCalledWith(4, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: { data: { name: 'CLI deploy v3', body, title: 'About Us' } },
		});
	});
});

describe('deployVersionedPage', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('splits changed metadata and changed body without sending body or status to PATCH /pages/:uuid', async () => {
		const remote = makePage({ title: 'Old Title', status: 'PUBLISHED' });
		const local = makePage({
			title: 'New Title',
			metaTitle: 'SEO Title',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({ data: { uuid: 'page-1' } })
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'Spring release' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			draftName: 'Spring release',
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: true,
			draftAction: 'created',
			draftName: 'Spring release',
			published: false,
			warnings: [],
		});

		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1?private=1',
			method: 'PATCH',
			json: {
				data: {
					title: 'New Title',
					metaTitle: 'SEO Title',
				},
			},
		});
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: {
				data: {
					name: 'Spring release',
					body: local.body,
					title: 'New Title',
				},
			},
		});
	});

	test('does not write draft when metadata PATCH fails', async () => {
		const remote = makePage({ title: 'Old Title' });
		const local = makePage({
			title: 'New Title',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});
		const metadataError = Object.assign(new Error('Invalid path'), {
			status: 400,
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockRejectedValueOnce(metadataError);

		await expect(
			deployVersionedPage({ pageData: local, remotePage: remote })
		).rejects.toBe(metadataError);

		expect(mocks.api).toHaveBeenCalledTimes(2);
		expect(mocks.api).not.toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/pages/page-1/drafts',
				method: 'POST',
			})
		);
	});

	test('rethrows 404 from GET editions/:uuid without falling back to live uploadPage', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});
		const notFoundError = Object.assign(new Error('Edition not found'), {
			status: 404,
			code: 'not found',
		});

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{
							uuid: 'draft-cli',
							name: 'CLI deploy',
							lockVersion: 1,
						},
					],
					openDraft: null,
				},
			})
			.mockRejectedValueOnce(notFoundError);

		await expect(
			deployVersionedPage({ pageData: local, remotePage: remote })
		).rejects.toBe(notFoundError);

		expect(mocks.api).not.toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/pages/page-1?private=1',
				method: 'PATCH',
			})
		);
	});

	test('rethrows 404 from PATCH drafts/:uuid without falling back to live uploadPage', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});
		const notFoundError = Object.assign(new Error('Draft not found'), {
			status: 404,
			code: 'not found',
		});

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{
							uuid: 'draft-cli',
							name: 'CLI deploy',
							lockVersion: 2,
						},
					],
					openDraft: {
						uuid: 'draft-cli',
						name: 'CLI deploy',
						lockVersion: 2,
						body: [{ type: 'row', blocks: [] }],
					},
				},
			})
			.mockRejectedValueOnce(notFoundError);

		await expect(
			deployVersionedPage({ pageData: local, remotePage: remote })
		).rejects.toBe(notFoundError);

		expect(mocks.api).not.toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/pages/page-1?private=1',
				method: 'PATCH',
			})
		);
	});

	test('rethrows 404 from POST drafts without falling back to live uploadPage', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});
		const notFoundError = Object.assign(new Error('Page not found'), {
			status: 404,
			code: 'not found',
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockRejectedValueOnce(notFoundError);

		await expect(
			deployVersionedPage({ pageData: local, remotePage: remote })
		).rejects.toBe(notFoundError);

		expect(mocks.api).not.toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/pages/page-1?private=1',
				method: 'PATCH',
			})
		);
	});

	test('falls back to classic uploadPage when draft routes return 404 (feature flag off)', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});

		mocks.api
			.mockRejectedValueOnce(
				Object.assign(new Error('Page drafts are not available'), {
					status: 404,
					code: 'not found',
				})
			)
			.mockResolvedValueOnce({ data: { uuid: 'page-1' } });

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
		});

		expect(result.mode).toBe('classic-fallback');
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1?private=1',
			method: 'PATCH',
			json: {
				data: expect.objectContaining({
					body: local.body,
					status: 'PUBLISHED',
				}),
			},
		});
	});

	test('warns without sending status or calling unpublish when local status is DRAFT and remote is PUBLISHED', async () => {
		const remote = makePage({ status: 'PUBLISHED', title: 'Old Title' });
		const local = makePage({ status: 'DRAFT', title: 'New Title' });

		mocks.api.mockResolvedValueOnce({ data: { uuid: 'page-1' } });

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
		});

		expect(result.mode).toBe('versioned');
		expect(result.metadataUpdated).toBe(true);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toMatch(
			/unpublishing from the cli is not supported/i
		);
		expect(mocks.api).toHaveBeenCalledTimes(1);
		expect(mocks.api).toHaveBeenCalledWith({
			path: '/pages/page-1?private=1',
			method: 'PATCH',
			json: {
				data: {
					title: 'New Title',
				},
			},
		});
	});

	test('saves draft and notes page remains offline when local status is PUBLISHED and remote is DRAFT', async () => {
		const remote = makePage({ status: 'DRAFT' });
		const local = makePage({
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Ready' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
		});

		expect(result.mode).toBe('versioned');
		expect(result.draftAction).toBe('created');
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toMatch(/remains offline until published/i);
		expect(mocks.api).not.toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/pages/page-1?private=1',
				method: 'PATCH',
			})
		);
	});

	test('updates a stale reusable draft when local body matches live and remotePage.hasDrafts is true', async () => {
		const liveBody = [
			{ type: 'row', blocks: [{ type: 'heading', text: 'Live' }] },
		];
		const staleDraftBody = [
			{ type: 'row', blocks: [{ type: 'heading', text: 'Stale' }] },
		];
		const remote = makePage({ body: liveBody, hasDrafts: true });
		const local = makePage({ body: liveBody });

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 4 },
					],
					openDraft: {
						uuid: 'draft-1',
						name: 'CLI deploy',
						lockVersion: 4,
						body: staleDraftBody,
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 5 },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'updated',
			draftName: 'CLI deploy',
			published: false,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenNthCalledWith(1, {
			path: '/pages/page-1/drafts',
			method: 'GET',
		});
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts/draft-1',
			method: 'PATCH',
			json: {
				data: {
					body: liveBody,
					title: 'About Us',
					lockVersion: 4,
				},
			},
		});
	});

	test('does not create a new draft when local body matches live, remotePage.hasDrafts is true, and only another draft exists', async () => {
		const liveBody = [
			{ type: 'row', blocks: [{ type: 'heading', text: 'Live' }] },
		];
		const remote = makePage({ body: liveBody, hasDrafts: true });
		const local = makePage({ body: liveBody });

		mocks.api.mockResolvedValueOnce({
			data: {
				drafts: [
					{
						uuid: 'draft-other',
						name: 'Spring copy',
						lockVersion: 1,
					},
				],
				openDraft: {
					uuid: 'draft-other',
					name: 'Spring copy',
					lockVersion: 1,
					body: [{ type: 'row', blocks: [] }],
				},
			},
		});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'none',
			draftName: null,
			published: false,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenCalledTimes(1);
	});

	test('reuses the highest suffixed open draft (e.g. CLI deploy v2) when no exact match exists', async () => {
		const newBody = [
			{ type: 'row', blocks: [{ type: 'heading', text: 'v4' }] },
		];
		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-other', name: 'CLI deploy notes', lockVersion: 1 },
						{ uuid: 'draft-v2', name: 'CLI deploy v2', lockVersion: 1 },
						{ uuid: 'draft-v3', name: 'CLI deploy v3', lockVersion: 2 },
					],
					openDraft: {
						uuid: 'draft-v3',
						name: 'CLI deploy v3',
						lockVersion: 2,
						body: [{ type: 'row', blocks: [{ type: 'heading', text: 'v3' }] }],
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'draft-v3', name: 'CLI deploy v3', lockVersion: 3 },
			});

		const result = await savePageDraft('page-1', {
			body: newBody,
			title: 'Home',
			draftName: 'CLI deploy',
		});

		expect(result).toEqual({
			action: 'updated',
			draftName: 'CLI deploy v3',
			draftUuid: 'draft-v3',
			lockVersion: 3,
		});
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts/draft-v3',
			method: 'PATCH',
			json: {
				data: {
					body: newBody,
					title: 'Home',
					lockVersion: 2,
				},
			},
		});
	});

	test('does not fall back to classic uploadPage on 404 when remotePage is missing (nonexistent page UUID)', async () => {
		const local = makePage({ uuid: 'missing-page-uuid' });

		mocks.api.mockRejectedValueOnce(
			Object.assign(new Error('Page not found'), {
				status: 404,
				code: 'not_found',
			})
		);

		await expect(
			deployVersionedPage({
				pageData: local,
				remotePage: undefined,
			})
		).rejects.toMatchObject({ status: 404, message: 'Page not found' });

		expect(mocks.api).toHaveBeenCalledTimes(1);
		expect(mocks.api).toHaveBeenCalledWith({
			path: '/pages/missing-page-uuid/drafts',
			method: 'GET',
		});
	});

	test('creates a draft and publishes it when publish is true', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Live v2' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({
				data: {
					uuid: 'draft-1',
					name: 'CLI deploy',
					lockVersion: 1,
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'created',
			draftName: 'CLI deploy',
			published: true,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 1,
					confirmStale: false,
				},
			},
		});
	});

	test('updates an existing draft and publishes with the updated lockVersion when publish is true', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Updated' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 2 },
					],
					openDraft: {
						uuid: 'draft-1',
						name: 'CLI deploy',
						lockVersion: 2,
						body: [{ type: 'row', blocks: [{ type: 'text', text: 'Old draft' }] }],
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 3 },
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'updated',
			draftName: 'CLI deploy',
			published: true,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 3,
					confirmStale: false,
				},
			},
		});
	});

	test('publishes an existing matching open draft even when its body already matches the local file', async () => {
		const matchingBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Already saved' }] },
		];
		const remote = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Old live' }] }],
			hasDrafts: true,
		});
		const local = makePage({ body: matchingBody });

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-1', name: 'Release', lockVersion: 6 },
					],
					openDraft: {
						uuid: 'draft-1',
						name: 'Release',
						lockVersion: 6,
						body: matchingBody,
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			draftName: 'Release',
			publish: true,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'skipped',
			draftName: 'Release',
			published: true,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenCalledTimes(2);
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 6,
					confirmStale: false,
				},
			},
		});
	});

	test('does not publish an existing open draft when local body already matches live', async () => {
		const liveBody = [
			{ type: 'row', blocks: [{ type: 'text', text: 'Current live' }] },
		];
		const remote = makePage({
			body: liveBody,
			hasDrafts: true,
		});
		const local = makePage({ body: liveBody });

		mocks.api.mockResolvedValueOnce({
			data: {
				drafts: [{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 2 }],
				openDraft: {
					uuid: 'draft-1',
					name: 'CLI deploy',
					lockVersion: 2,
					body: liveBody,
				},
			},
		});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'skipped',
			draftName: 'CLI deploy',
			published: false,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenCalledTimes(1);
	});

	test('publishes a draft on an off-site (DRAFT) page without emitting the offline note', async () => {
		const remote = makePage({ status: 'DRAFT' });
		const local = makePage({
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Launch' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 1 },
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
		});

		expect(result).toEqual({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'created',
			draftName: 'CLI deploy',
			published: true,
			warnings: [],
		});
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 1,
					confirmStale: false,
				},
			},
		});
	});

	test('publishes an off-site (DRAFT) page when local status is PUBLISHED even if body matches remote', async () => {
		const body = [{ type: 'row', blocks: [{ type: 'text', text: 'Same' }] }];
		const remote = makePage({ status: 'DRAFT', body, hasDrafts: false });
		const local = makePage({ status: 'PUBLISHED', body });

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 1 },
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
		});

		expect(result.published).toBe(true);
		expect(result.warnings).toEqual([]);
		expect(mocks.api).toHaveBeenNthCalledWith(3, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 1,
					confirmStale: false,
				},
			},
		});
	});

	test('throws an actionable error on 409 stale_base when confirmStale is false', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});
		const staleError = Object.assign(new Error('Stale base'), {
			status: 409,
			code: 'stale_base',
		});

		mocks.api
			.mockResolvedValueOnce({ data: { drafts: [], openDraft: null } })
			.mockResolvedValueOnce({
				data: { uuid: 'draft-1', name: 'CLI deploy', lockVersion: 1 },
			})
			.mockRejectedValueOnce(staleError);

		await expect(
			deployVersionedPage({
				pageData: local,
				remotePage: remote,
				publish: true,
				confirmStale: false,
			})
		).rejects.toThrow(
			/another version was published after this draft was created.*--publish --confirm-stale/i
		);
	});

	test('sends confirmStale: true and publishes when confirmStale is true', async () => {
		const remote = makePage();
		const local = makePage({
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] }],
		});

		mocks.api
			.mockResolvedValueOnce({
				data: {
					drafts: [
						{ uuid: 'draft-1', name: 'CLI deploy', lockVersion: 2 },
					],
					openDraft: {
						uuid: 'draft-1',
						name: 'CLI deploy',
						lockVersion: 2,
						body: local.body,
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'page-1', status: 'PUBLISHED' },
			});

		const result = await deployVersionedPage({
			pageData: local,
			remotePage: remote,
			publish: true,
			confirmStale: true,
		});

		expect(result.published).toBe(true);
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts/draft-1/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 2,
					confirmStale: true,
				},
			},
		});
	});
});

describe('publishPageDraft & isStaleBaseError', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('publishPageDraft sends lockVersion and confirmStale to POST /pages/:uuid/drafts/:draftUuid/publish', async () => {
		mocks.api.mockResolvedValueOnce({ data: { uuid: 'page-1' } });

		await publishPageDraft('page-1', 'draft-9', {
			lockVersion: 4,
			confirmStale: true,
		});

		expect(mocks.api).toHaveBeenCalledWith({
			path: '/pages/page-1/drafts/draft-9/publish',
			method: 'POST',
			json: {
				data: {
					lockVersion: 4,
					confirmStale: true,
				},
			},
		});
	});

	test('isStaleBaseError identifies 409 stale_base errors', () => {
		expect(isStaleBaseError({ status: 409, code: 'stale_base' })).toBe(
			true
		);
		expect(
			isStaleBaseError({
				status: 409,
				errors: [{ code: 'stale_base' }],
			})
		).toBe(true);
		expect(isStaleBaseError({ status: 409, code: 'conflict' })).toBe(false);
		expect(isStaleBaseError({ status: 400, code: 'stale_base' })).toBe(
			false
		);
	});
});

describe('session draft helpers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('formatSessionDraftName formats date as "CLI session YYYY-MM-DD"', () => {
		const date = new Date('2026-12-13T18:30:00.000Z');
		expect(formatSessionDraftName(date)).toBe('CLI session 2026-12-13');
	});

	test('createPageDraft returns lockVersion and retries on 409 name_taken', async () => {
		const body = [{ type: 'row', blocks: [] }];
		const nameTakenErr = Object.assign(new Error('Name taken'), {
			status: 409,
			code: 'name_taken',
		});
		mocks.api.mockRejectedValueOnce(nameTakenErr).mockResolvedValueOnce({
			data: {
				uuid: 'draft-2',
				name: 'CLI session 2026-12-13 v2',
				lockVersion: 1,
			},
		});

		const result = await createPageDraft('page-1', {
			body,
			title: 'Home',
			draftName: 'CLI session 2026-12-13',
		});

		expect(result).toEqual({
			action: 'created',
			draftName: 'CLI session 2026-12-13 v2',
			draftUuid: 'draft-2',
			lockVersion: 1,
		});
		expect(mocks.api).toHaveBeenNthCalledWith(1, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: {
				data: {
					name: 'CLI session 2026-12-13',
					body,
					title: 'Home',
				},
			},
		});
		expect(mocks.api).toHaveBeenNthCalledWith(2, {
			path: '/pages/page-1/drafts',
			method: 'POST',
			json: {
				data: {
					name: 'CLI session 2026-12-13 v2',
					body,
					title: 'Home',
				},
			},
		});
	});

	test('updatePageDraft sends PATCH with lockVersion and returns updated lockVersion', async () => {
		const body = [{ type: 'row', blocks: [{ type: 'text', text: 'v2' }] }];
		mocks.api.mockResolvedValueOnce({
			data: {
				uuid: 'draft-1',
				name: 'CLI session 2026-12-13',
				lockVersion: 4,
			},
		});

		const result = await updatePageDraft('page-1', 'draft-1', {
			body,
			title: 'Home',
			lockVersion: 3,
		});

		expect(result).toEqual({
			action: 'updated',
			draftUuid: 'draft-1',
			draftName: 'CLI session 2026-12-13',
			lockVersion: 4,
		});
		expect(mocks.api).toHaveBeenCalledWith({
			path: '/pages/page-1/drafts/draft-1',
			method: 'PATCH',
			json: {
				data: {
					body,
					title: 'Home',
					lockVersion: 3,
				},
			},
		});
	});

	test('error classifiers distinguish draft_published, conflict, and body 400 errors', () => {
		expect(
			isDraftPublishedError({ status: 409, code: 'draft_published' })
		).toBe(true);
		expect(isDraftPublishedError({ status: 409, code: 'conflict' })).toBe(
			false
		);

		expect(isDraftConflictError({ status: 409, code: 'conflict' })).toBe(
			true
		);
		expect(
			isDraftConflictError({ status: 409, code: 'draft_published' })
		).toBe(false);

		expect(
			isBodyBlockedByVersioningError({
				status: 400,
				field: 'body',
				subcode: 'versioning_enabled',
			})
		).toBe(true);
		expect(
			isBodyBlockedByVersioningError({
				status: 400,
				errors: [
					{
						field: 'body',
						code: 'invalid value',
						message:
							'Page content is saved to a draft. Use PATCH /pages/{page}/drafts/{draft} to save it.',
					},
				],
			})
		).toBe(true);
		expect(
			isBodyBlockedByVersioningError({
				status: 400,
				field: 'body',
				code: 'invalid value',
				message: 'Invalid Handlebars expression in body',
			})
		).toBe(false);
		expect(
			isBodyBlockedByVersioningError({
				status: 400,
				field: 'path',
				subcode: 'versioning_enabled',
			})
		).toBe(false);
		expect(
			isBodyBlockedByVersioningError({
				status: 500,
				field: 'body',
				subcode: 'versioning_enabled',
			})
		).toBe(false);
	});
});

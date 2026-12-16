import { describe, test } from 'vitest';
import assert from 'node:assert/strict';

import {
	createStartSessionState,
	detectStartVersioningMode,
	handleCampaignChange,
	handleComponentChange,
	registerStartWatchers,
} from '../src/start.js';

function createOraHarness() {
	const loaders = [];
	const oraFn = (message) => ({
		start() {
			const loader = {
				message,
				succeeded: false,
				succeededMessage: null,
				failed: null,
				succeed(successMessage) {
					this.succeeded = true;
					if (successMessage !== undefined) {
						this.succeededMessage = successMessage;
					}
				},
				fail(errorMessage) {
					this.failed = errorMessage;
				},
			};
			loaders.push(loader);
			return loader;
		},
	});
	return { oraFn, loaders };
}

describe('start page uploads', () => {
	function pageFs(contents) {
		return {
			readFileSync() {
				return contents;
			},
		};
	}

	test('saving a page uploads it', async () => {
		const uploaded = [];
		const { oraFn, loaders } = createOraHarness();

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			fsModule: pageFs(
				'{"uuid":"page-1","campaignUuid":"campaign-1","title":"Home"}'
			),
			uploadPageFn: async (pageData) => {
				uploaded.push(pageData);
			},
			oraFn,
		});

		assert.equal(uploaded.length, 1);
		assert.equal(uploaded[0].uuid, 'page-1');
		assert.equal(loaders[0].succeeded, true);
	});

	test('skips a page belonging to a campaign that is not configured', async () => {
		let uploadCalls = 0;
		const { oraFn, loaders } = createOraHarness();

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			fsModule: pageFs(
				'{"uuid":"page-1","campaignUuid":"other-campaign"}'
			),
			uploadPageFn: async () => {
				uploadCalls += 1;
			},
			oraFn,
		});

		assert.equal(uploadCalls, 0);
		assert.equal(loaders[0].succeeded, false);
	});

	test('skips a page with no uuid', async () => {
		let uploadCalls = 0;
		const { oraFn, loaders } = createOraHarness();

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			fsModule: pageFs('{"campaignUuid":"campaign-1"}'),
			uploadPageFn: async () => {
				uploadCalls += 1;
			},
			oraFn,
		});

		assert.equal(uploadCalls, 0);
		assert.equal(loaders[0].succeeded, false);
	});

	test('does not upload a half-written page that is invalid JSON', async () => {
		let uploadCalls = 0;
		const { oraFn, loaders } = createOraHarness();

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			fsModule: pageFs('{"uuid":"page-1",'),
			uploadPageFn: async () => {
				uploadCalls += 1;
			},
			oraFn,
		});

		assert.equal(uploadCalls, 0);
		assert.equal(loaders[0].succeeded, false);
	});
});

describe('start per-save validation', () => {
	test('bad SCSS save fails inline and skips upload', async () => {
		let uploadCalls = 0;
		const { oraFn, loaders } = createOraHarness();

		await handleCampaignChange(
			'/repo/campaigns/acme/stylesheets/main.scss',
			{
				campaignsDir: '/repo/campaigns',
				token: 'token-123',
				validateCampaignSassFn: async ({ campaign, token }) => {
					assert.equal(campaign, 'acme');
					assert.equal(token, 'token-123');
					return { ok: false, error: 'SassError: expected "}"' };
				},
				uploadStylesFn: async () => {
					uploadCalls += 1;
				},
				oraFn,
			}
		);

		assert.equal(uploadCalls, 0);
		assert.equal(loaders.length, 1);
		assert.equal(loaders[0].failed, 'SassError: expected "}"');
		assert.equal(loaders[0].succeeded, false);
	});

	test('bad component save fails inline and skips upload', async () => {
		let updateFileCalls = 0;
		const { oraFn, loaders } = createOraHarness();
		const componentFs = {
			readFileSync(filePath) {
				if (filePath === '/repo/components/Hero/Hero.js') {
					return 'export default () => <div />;';
				}
				if (filePath === '/repo/components/Hero/Hero.json') {
					return '{"uuid":"component-1","fields":[]}';
				}
				throw new Error(`Unexpected file read: ${filePath}`);
			},
		};

		await handleComponentChange('/repo/components/Hero/Hero.js', {
			componentsDir: '/repo/components',
			config: { token: 'token-123' },
			fsModule: componentFs,
			validateComponentFn: async ({ name }) => {
				assert.equal(name, 'Hero');
				return { ok: false, error: 'Unexpected token (1:25)' };
			},
			updateComponentFileFn: async () => {
				updateFileCalls += 1;
			},
			updateComponentConfigFn: async () => {
				throw new Error('Config update should not run for JS save');
			},
			oraFn,
		});

		assert.equal(updateFileCalls, 0);
		assert.equal(loaders.length, 1);
		assert.equal(loaders[0].failed, 'Unexpected token (1:25)');
		assert.equal(loaders[0].succeeded, false);
	});

	test('next valid save uploads after a failed validation', async () => {
		let validationCalls = 0;
		let updateFileCalls = 0;
		const { oraFn, loaders } = createOraHarness();
		const componentFs = {
			readFileSync(filePath) {
				if (filePath === '/repo/components/Hero/Hero.js') {
					return 'export default () => <div />;';
				}
				if (filePath === '/repo/components/Hero/Hero.json') {
					return '{"uuid":"component-1","fields":[]}';
				}
				throw new Error(`Unexpected file read: ${filePath}`);
			},
		};

		const invoke = () =>
			handleComponentChange('/repo/components/Hero/Hero.js', {
				componentsDir: '/repo/components',
				config: { token: 'token-123' },
				fsModule: componentFs,
				validateComponentFn: async () => {
					validationCalls += 1;
					if (validationCalls === 1) {
						return { ok: false, error: 'Unexpected token (1:25)' };
					}
					return { ok: true };
				},
				updateComponentFileFn: async () => {
					updateFileCalls += 1;
				},
				updateComponentConfigFn: async () => {
					throw new Error('Config update should not run for JS save');
				},
				oraFn,
			});

		await invoke();
		await invoke();

		assert.equal(validationCalls, 2);
		assert.equal(updateFileCalls, 1);
		assert.equal(loaders[0].failed, 'Unexpected token (1:25)');
		assert.equal(loaders[1].succeeded, true);
	});

	test('watcher callback stays active after failed validation', async () => {
		const callbacks = new Map();
		const watchFn = (target, _options, callback) => {
			callbacks.set(target, callback);
			return { close() {} };
		};
		const { oraFn, loaders } = createOraHarness();
		let validationCalls = 0;
		let uploadCalls = 0;

		registerStartWatchers(
			{
				campaignsDir: '/repo/campaigns',
				componentsDir: '/repo/components',
				config: { token: 'token-123' },
				watchFn,
			},
			{
				oraFn,
				validateCampaignSassFn: async () => {
					validationCalls += 1;
					if (validationCalls === 1) {
						return { ok: false, error: 'SassError: expected "}"' };
					}
					return { ok: true };
				},
				uploadStylesFn: async () => {
					uploadCalls += 1;
				},
				validateComponentFn: async () => ({ ok: true }),
				updateComponentFileFn: async () => {},
				updateComponentConfigFn: async () => {},
				fsModule: {
					readFileSync() {
						return '{}';
					},
				},
			}
		);

		const campaignCallback = callbacks.get('/repo/campaigns');
		assert.equal(typeof campaignCallback, 'function');

		await campaignCallback(
			'update',
			'/repo/campaigns/acme/stylesheets/main.scss'
		);
		await campaignCallback(
			'update',
			'/repo/campaigns/acme/stylesheets/main.scss'
		);

		assert.equal(validationCalls, 2);
		assert.equal(uploadCalls, 1);
		assert.equal(loaders[0].failed, 'SassError: expected "}"');
		assert.equal(loaders[1].succeeded, true);
	});
});

describe('start campaign versioning mode', () => {
	function makePage(overrides = {}) {
		return {
			uuid: 'page-1',
			campaignUuid: 'campaign-1',
			title: 'Home',
			path: '/',
			metaDescription: 'Original description',
			status: 'PUBLISHED',
			body: [
				{
					type: 'row',
					blocks: [{ type: 'heading', text: 'Initial' }],
				},
			],
			...overrides,
		};
	}

	test('detectStartVersioningMode logs draft mode when versioning is ON', async () => {
		const logs = [];
		const enabled = await detectStartVersioningMode(
			{ organisationUuid: 'org-1', campaigns: ['campaign-1'] },
			{
				getOrganisationCampaignVersioningFn: async (orgUuid) => {
					assert.equal(orgUuid, 'org-1');
					return true;
				},
				logFn: (message, color) => logs.push({ message, color }),
			}
		);

		assert.equal(enabled, true);
		assert.equal(logs.length, 1);
		assert.match(logs[0].message, /saved to a session draft/i);
		assert.match(logs[0].message, /not published live/i);
	});

	test('detectStartVersioningMode logs live overwrite mode when versioning is OFF', async () => {
		const logs = [];
		const enabled = await detectStartVersioningMode(
			{ organisationUuid: 'org-1', campaigns: ['campaign-1'] },
			{
				getOrganisationCampaignVersioningFn: async () => false,
				logFn: (message, color) => logs.push({ message, color }),
			}
		);

		assert.equal(enabled, false);
		assert.equal(logs.length, 1);
		assert.match(logs[0].message, /overwrite the live page immediately/i);
	});

	test('detectStartVersioningMode resolves organisationUuid from campaign when missing in config', async () => {
		const logs = [];
		const enabled = await detectStartVersioningMode(
			{ campaigns: ['campaign-1'] },
			{
				getCampaignFn: async ({ uuid }) => {
					assert.equal(uuid, 'campaign-1');
					return {
						data: { uuid, organisationUuid: 'org-from-campaign' },
					};
				},
				getOrganisationCampaignVersioningFn: async (orgUuid) => {
					assert.equal(orgUuid, 'org-from-campaign');
					return true;
				},
				logFn: (message) => logs.push(message),
			}
		);

		assert.equal(enabled, true);
		assert.equal(logs.length, 1);
	});

	test('saving the same page 5 times creates 1 draft and updates it 4 times with latest lockVersion', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		const createdCalls = [];
		const updatedCalls = [];
		let liveUploadCalls = 0;
		let metadataCalls = 0;
		let remoteFetchCalls = 0;

		let currentJson = '';
		const fsModule = {
			readFileSync() {
				return currentJson;
			},
		};

		for (let i = 1; i <= 5; i++) {
			currentJson = JSON.stringify(
				makePage({
					body: [
						{
							type: 'row',
							blocks: [{ type: 'heading', text: `Edit ${i}` }],
						},
					],
				})
			);

			await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule,
				getCampaignPagesFn: async () => {
					remoteFetchCalls += 1;
					return [remotePage];
				},
				uploadPageFn: async () => {
					liveUploadCalls += 1;
				},
				uploadPageMetadataFn: async () => {
					metadataCalls += 1;
				},
				createPageDraftFn: async (pageUuid, payload) => {
					createdCalls.push({ pageUuid, payload });
					return {
						action: 'created',
						draftUuid: 'draft-1',
						draftName: payload.draftName,
						lockVersion: 1,
					};
				},
				updatePageDraftFn: async (pageUuid, draftUuid, payload) => {
					updatedCalls.push({ pageUuid, draftUuid, payload });
					return {
						action: 'updated',
						draftUuid,
						draftName: 'CLI session 2026-12-13',
						lockVersion: payload.lockVersion + 1,
					};
				},
				oraFn,
				logFn: () => {},
			});
		}

		assert.equal(remoteFetchCalls, 1);
		assert.equal(liveUploadCalls, 0);
		assert.equal(metadataCalls, 0);
		assert.equal(createdCalls.length, 1);
		assert.equal(createdCalls[0].pageUuid, 'page-1');
		assert.equal(
			createdCalls[0].payload.draftName,
			'CLI session 2026-12-13'
		);
		assert.equal(updatedCalls.length, 4);
		assert.deepEqual(
			updatedCalls.map((call) => call.draftUuid),
			['draft-1', 'draft-1', 'draft-1', 'draft-1']
		);
		assert.deepEqual(
			updatedCalls.map((call) => call.payload.lockVersion),
			[1, 2, 3, 4]
		);
		assert.deepEqual(sessionState.draftsByPage.get('page-1'), {
			draftUuid: 'draft-1',
			lockVersion: 5,
			name: 'CLI session 2026-12-13',
		});
		assert.equal(
			loaders.every((loader) => loader.succeeded),
			true
		);
	});

	test('saves only changed metadata without body or status and never auto-publishes', async () => {
		const remotePage = makePage({
			title: 'Home',
			metaDescription: 'Original description',
			status: 'PUBLISHED',
		});
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		const metadataUpdates = [];

		let currentPage = makePage({
			title: 'Updated Home',
			metaDescription: 'New description',
			status: 'DRAFT',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'v1' }] }],
		});

		const invoke = () =>
			handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(currentPage);
					},
				},
				getCampaignPagesFn: async () => [remotePage],
				uploadPageMetadataFn: async (uuid, metadata) => {
					metadataUpdates.push({ uuid, metadata });
				},
				createPageDraftFn: async (_pageUuid, payload) => ({
					action: 'created',
					draftUuid: 'draft-1',
					draftName: payload.draftName,
					lockVersion: 1,
				}),
				updatePageDraftFn: async (_pageUuid, draftUuid, payload) => ({
					action: 'updated',
					draftUuid,
					draftName: 'CLI session 2026-12-13',
					lockVersion: payload.lockVersion + 1,
				}),
				oraFn,
				logFn: () => {},
			});

		// First save: metadata + body + status changed -> only metadata sent to PATCH /pages/:uuid
		await invoke();
		assert.equal(metadataUpdates.length, 1);
		assert.deepEqual(metadataUpdates[0], {
			uuid: 'page-1',
			metadata: {
				title: 'Updated Home',
				metaDescription: 'New description',
			},
		});
		assert.equal('body' in metadataUpdates[0].metadata, false);
		assert.equal('status' in metadataUpdates[0].metadata, false);

		// Second save: only body changed -> metadata PATCH skipped
		currentPage = {
			...currentPage,
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'v2' }] }],
		};
		await invoke();
		assert.equal(metadataUpdates.length, 1);

		// Third save: metaTitle changed -> only metaTitle sent
		currentPage = {
			...currentPage,
			metaTitle: 'SEO Home',
		};
		await invoke();
		assert.equal(metadataUpdates.length, 2);
		assert.deepEqual(metadataUpdates[1], {
			uuid: 'page-1',
			metadata: { metaTitle: 'SEO Home' },
		});
		assert.equal(
			loaders.every((loader) => loader.succeeded),
			true
		);
	});

	test('recovers automatically when session draft was published externally (409 draft_published)', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		sessionState.draftsByPage.set('page-1', {
			draftUuid: 'draft-old',
			lockVersion: 3,
			name: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		const logs = [];
		const createdCalls = [];
		const updatedCalls = [];

		const invoke = () =>
			handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(
							makePage({
								body: [
									{
										type: 'row',
										blocks: [
											{
												type: 'heading',
												text: `Edit ${updatedCalls.length + 1}`,
											},
										],
									},
								],
							})
						);
					},
				},
				getCampaignPagesFn: async () => [remotePage],
				createPageDraftFn: async (pageUuid, payload) => {
					createdCalls.push({ pageUuid, payload });
					return {
						action: 'created',
						draftUuid: 'draft-fresh',
						draftName: 'CLI session 2026-12-13 v2',
						lockVersion: 1,
					};
				},
				updatePageDraftFn: async (pageUuid, draftUuid, payload) => {
					updatedCalls.push({ pageUuid, draftUuid, payload });
					if (draftUuid === 'draft-old') {
						throw Object.assign(new Error('Draft published'), {
							status: 409,
							code: 'draft_published',
						});
					}
					return {
						action: 'updated',
						draftUuid,
						draftName: 'CLI session 2026-12-13 v2',
						lockVersion: payload.lockVersion + 1,
					};
				},
				oraFn,
				logFn: (msg) => logs.push(msg),
			});

		await invoke();

		assert.equal(createdCalls.length, 1);
		assert.deepEqual(sessionState.draftsByPage.get('page-1'), {
			draftUuid: 'draft-fresh',
			lockVersion: 1,
			name: 'CLI session 2026-12-13 v2',
		});
		assert.equal(loaders[0].succeeded, true);
		assert.equal(logs.length, 1);
		assert.match(logs[0], /published externally/i);
		assert.match(logs[0], /CLI session 2026-12-13 v2/);

		// Subsequent save uses the fresh draft
		await invoke();
		assert.equal(updatedCalls[1].draftUuid, 'draft-fresh');
		assert.equal(updatedCalls[1].payload.lockVersion, 1);
		assert.equal(sessionState.draftsByPage.get('page-1').lockVersion, 2);
	});

	test('recovers automatically when session draft was deleted externally (404)', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		sessionState.draftsByPage.set('page-1', {
			draftUuid: 'draft-deleted',
			lockVersion: 2,
			name: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		const logs = [];
		const createdCalls = [];

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: true,
			sessionState,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage());
				},
			},
			getCampaignPagesFn: async () => [remotePage],
			createPageDraftFn: async (pageUuid, payload) => {
				createdCalls.push({ pageUuid, payload });
				return {
					action: 'created',
					draftUuid: 'draft-new',
					draftName: 'CLI session 2026-12-13',
					lockVersion: 1,
				};
			},
			updatePageDraftFn: async () => {
				throw Object.assign(new Error('Draft deleted'), {
					status: 404,
					code: 'draft_deleted',
				});
			},
			oraFn,
			logFn: (msg) => logs.push(msg),
		});

		assert.equal(createdCalls.length, 1);
		assert.deepEqual(sessionState.draftsByPage.get('page-1'), {
			draftUuid: 'draft-new',
			lockVersion: 1,
			name: 'CLI session 2026-12-13',
		});
		assert.equal(loaders[0].succeeded, true);
		assert.equal(logs.length, 1);
		assert.match(logs[0], /deleted externally/i);
	});

	test('fails with actionable message on 409 conflict without overwriting the draft', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		sessionState.draftsByPage.set('page-1', {
			draftUuid: 'draft-1',
			lockVersion: 2,
			name: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		let createCalls = 0;
		let liveUploadCalls = 0;
		let metadataCalls = 0;

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: true,
			sessionState,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage({ title: 'Changed Title' }));
				},
			},
			getCampaignPagesFn: async () => [remotePage],
			uploadPageFn: async () => {
				liveUploadCalls += 1;
			},
			uploadPageMetadataFn: async () => {
				metadataCalls += 1;
			},
			createPageDraftFn: async () => {
				createCalls += 1;
			},
			updatePageDraftFn: async () => {
				throw Object.assign(new Error('Lock version conflict'), {
					status: 409,
					code: 'conflict',
				});
			},
			oraFn,
			logFn: () => {},
		});

		assert.equal(createCalls, 0);
		assert.equal(liveUploadCalls, 0);
		assert.equal(metadataCalls, 0);
		assert.equal(loaders[0].succeeded, false);
		assert.match(loaders[0].failed, /modified by another editor/i);
		assert.match(loaders[0].failed, /409 conflict/i);
		assert.deepEqual(sessionState.draftsByPage.get('page-1'), {
			draftUuid: 'draft-1',
			lockVersion: 2,
			name: 'CLI session 2026-12-13',
		});
	});

	test('reports mode change and never writes live when versioning is turned off mid-session (first save 404)', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		let liveUploadCalls = 0;
		let metadataCalls = 0;

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: true,
			sessionState,
			fsModule: {
				readFileSync() {
					return JSON.stringify(
						makePage({
							title: 'Changed Title',
							body: [
								{
									type: 'row',
									blocks: [{ type: 'heading', text: 'Edited' }],
								},
							],
						})
					);
				},
			},
			getCampaignPagesFn: async () => [remotePage],
			uploadPageFn: async () => {
				liveUploadCalls += 1;
			},
			uploadPageMetadataFn: async () => {
				metadataCalls += 1;
			},
			createPageDraftFn: async () => {
				throw Object.assign(new Error('Not found'), {
					status: 404,
					code: 'not found',
				});
			},
			oraFn,
			logFn: () => {},
		});

		assert.equal(liveUploadCalls, 0);
		assert.equal(metadataCalls, 0);
		assert.equal(loaders[0].succeeded, false);
		assert.match(loaders[0].failed, /campaign versioning.*turned off/i);
		assert.match(loaders[0].failed, /restart `raisely start`/i);
	});

	test('reports mode change and never writes live when versioning is turned off mid-session after a prior draft save', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		sessionState.draftsByPage.set('page-1', {
			draftUuid: 'draft-1',
			lockVersion: 2,
			name: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		let liveUploadCalls = 0;
		let metadataCalls = 0;

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: true,
			sessionState,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage({ title: 'Changed Title' }));
				},
			},
			getCampaignPagesFn: async () => [remotePage],
			uploadPageFn: async () => {
				liveUploadCalls += 1;
			},
			uploadPageMetadataFn: async () => {
				metadataCalls += 1;
			},
			updatePageDraftFn: async () => {
				throw Object.assign(new Error('Not found'), {
					status: 404,
					code: 'not found',
				});
			},
			createPageDraftFn: async () => {
				throw Object.assign(new Error('Not found'), {
					status: 404,
					code: 'not found',
				});
			},
			oraFn,
			logFn: () => {},
		});

		assert.equal(liveUploadCalls, 0);
		assert.equal(metadataCalls, 0);
		assert.equal(loaders[0].succeeded, false);
		assert.match(loaders[0].failed, /campaign versioning.*turned off/i);
		assert.match(loaders[0].failed, /restart `raisely start`/i);
	});

	test('reports mode change clearly in classic mode when PATCH /pages/:uuid returns 400 on body', async () => {
		const { oraFn, loaders } = createOraHarness();
		let errorFnCalls = 0;

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: false,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage());
				},
			},
			uploadPageFn: async () => {
				throw Object.assign(
					new Error(
						'Page content is saved to a draft. Use PATCH /pages/{page}/drafts/{draft} to save it.'
					),
					{
						status: 400,
						field: 'body',
						code: 'invalid value',
					}
				);
			},
			errorFn: () => {
				errorFnCalls += 1;
			},
			oraFn,
		});

		assert.equal(errorFnCalls, 0);
		assert.equal(loaders[0].succeeded, false);
		assert.match(loaders[0].failed, /campaign versioning.*turned on/i);
		assert.match(loaders[0].failed, /restart `raisely start`/i);
	});

	test('classic mode delegates genuine body validation 400 errors to errorFn', async () => {
		const { oraFn } = createOraHarness();
		const capturedErrors = [];

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: false,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage());
				},
			},
			uploadPageFn: async () => {
				throw Object.assign(
					new Error('Invalid Handlebars expression in body'),
					{
						status: 400,
						field: 'body',
						code: 'invalid value',
					}
				);
			},
			errorFn: (e, loader) => {
				capturedErrors.push(e);
				loader.fail(e.message);
			},
			oraFn,
		});

		assert.equal(capturedErrors.length, 1);
		assert.match(
			capturedErrors[0].message,
			/Invalid Handlebars expression/
		);
	});

	test('classic mode delegates non-body 400 errors to errorFn as before', async () => {
		const { oraFn } = createOraHarness();
		const capturedErrors = [];

		await handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
			campaignsDir: '/repo/campaigns',
			config: { campaigns: ['campaign-1'] },
			versioningEnabled: false,
			fsModule: {
				readFileSync() {
					return JSON.stringify(makePage());
				},
			},
			uploadPageFn: async () => {
				throw Object.assign(new Error('Invalid path'), {
					status: 400,
					field: 'path',
				});
			},
			errorFn: (e, loader) => {
				capturedErrors.push(e);
				loader.fail(e.message);
			},
			oraFn,
		});

		assert.equal(capturedErrors.length, 1);
		assert.equal(capturedErrors[0].field, 'path');
	});

	test('serializes concurrent saves for the same page so only 1 draft is created', async () => {
		const remotePage = makePage();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn } = createOraHarness();
		let createCalls = 0;
		const updateVersions = [];

		const invoke = (label) =>
			handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(
							makePage({
								body: [
									{
										type: 'row',
										blocks: [{ type: 'text', text: label }],
									},
								],
							})
						);
					},
				},
				getCampaignPagesFn: async () => [remotePage],
				createPageDraftFn: async (_pageUuid, payload) => {
					createCalls += 1;
					await new Promise((resolve) => setTimeout(resolve, 15));
					return {
						action: 'created',
						draftUuid: 'draft-1',
						draftName: payload.draftName,
						lockVersion: 1,
					};
				},
				updatePageDraftFn: async (_pageUuid, draftUuid, payload) => {
					updateVersions.push(payload.lockVersion);
					return {
						action: 'updated',
						draftUuid,
						draftName: 'CLI session 2026-12-13',
						lockVersion: payload.lockVersion + 1,
					};
				},
				oraFn,
				logFn: () => {},
			});

		await Promise.all([
			invoke('save-1'),
			invoke('save-2'),
			invoke('save-3'),
		]);

		assert.equal(createCalls, 1);
		assert.deepEqual(updateVersions, [1, 2]);
		assert.equal(sessionState.draftsByPage.get('page-1').lockVersion, 3);
	});

	test('deduplicates concurrent remote snapshot loads across pages so metadata updates are not clobbered', async () => {
		const remotePage1 = makePage({
			uuid: 'page-1',
			title: 'Original Home',
			path: '/',
		});
		const remotePage2 = makePage({
			uuid: 'page-2',
			title: 'Original About',
			path: '/about',
		});
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn } = createOraHarness();
		let getCampaignPagesCalls = 0;
		const metadataCalls = [];

		const getCampaignPagesFn = async () => {
			getCampaignPagesCalls += 1;
			await new Promise((resolve) => setTimeout(resolve, 15));
			return [remotePage1, remotePage2];
		};

		const uploadPageMetadataFn = async (pageUuid, payload) => {
			metadataCalls.push({ pageUuid, payload });
			return { data: { uuid: pageUuid, ...payload } };
		};

		const createPageDraftFn = async (pageUuid, payload) => ({
			action: 'created',
			draftUuid: `draft-${pageUuid}`,
			draftName: payload.draftName,
			lockVersion: 1,
		});

		const updatePageDraftFn = async (_pageUuid, draftUuid, payload) => ({
			action: 'updated',
			draftUuid,
			draftName: 'CLI session 2026-12-13',
			lockVersion: payload.lockVersion + 1,
		});

		const savePage = (filename, pageData) =>
			handleCampaignChange(filename, {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(pageData);
					},
				},
				getCampaignPagesFn,
				uploadPageMetadataFn,
				createPageDraftFn,
				updatePageDraftFn,
				oraFn,
				logFn: () => {},
			});

		await Promise.all([
			savePage(
				'/repo/campaigns/acme/pages/home.json',
				makePage({
					uuid: 'page-1',
					title: 'Updated Home',
					path: '/',
				})
			),
			savePage(
				'/repo/campaigns/acme/pages/about.json',
				makePage({
					uuid: 'page-2',
					title: 'Updated About',
					path: '/about',
				})
			),
		]);

		assert.equal(getCampaignPagesCalls, 1);
		assert.equal(metadataCalls.length, 2);
		assert.equal(
			sessionState.remotePagesByCampaign.get('campaign-1').get('page-1')
				.title,
			'Updated Home'
		);
		assert.equal(
			sessionState.remotePagesByCampaign.get('campaign-1').get('page-2')
				.title,
			'Updated About'
		);

		// Saving page-1 again with the same updated title should not resend metadata
		await savePage(
			'/repo/campaigns/acme/pages/home.json',
			makePage({
				uuid: 'page-1',
				title: 'Updated Home',
				path: '/',
			})
		);
		assert.equal(metadataCalls.length, 2);

		// Reverting page-1 back to its original remote title must send the metadata PATCH
		await savePage(
			'/repo/campaigns/acme/pages/home.json',
			makePage({
				uuid: 'page-1',
				title: 'Original Home',
				path: '/',
			})
		);
		assert.equal(metadataCalls.length, 3);
		assert.deepEqual(metadataCalls[2], {
			pageUuid: 'page-1',
			payload: { title: 'Original Home' },
		});
	});

	test('retries remote snapshot load after a failed initial campaign pages fetch', async () => {
		const remotePage = makePage({ uuid: 'page-1', title: 'Home' });
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn } = createOraHarness();
		let fetchAttempts = 0;
		const capturedErrors = [];

		const invoke = () =>
			handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(
							makePage({
								uuid: 'page-1',
								title: 'Home',
								body: [
									{
										type: 'row',
										blocks: [{ type: 'heading', text: 'Edited' }],
									},
								],
							})
						);
					},
				},
				getCampaignPagesFn: async () => {
					fetchAttempts += 1;
					if (fetchAttempts === 1) {
						throw new Error('Temporary network error');
					}
					return [remotePage];
				},
				createPageDraftFn: async (_pageUuid, payload) => ({
					action: 'created',
					draftUuid: 'draft-1',
					draftName: payload.draftName,
					lockVersion: 1,
				}),
				errorFn: (err, loader) => {
					capturedErrors.push(err);
					loader.fail(err.message);
				},
				oraFn,
				logFn: () => {},
			});

		await invoke();
		assert.equal(capturedErrors.length, 1);
		assert.equal(
			sessionState.remotePagesByCampaign.has('campaign-1'),
			false
		);
		assert.equal(
			sessionState.remotePagesLoadingByCampaign.has('campaign-1'),
			false
		);

		await invoke();
		assert.equal(fetchAttempts, 2);
		assert.equal(
			sessionState.draftsByPage.get('page-1').draftUuid,
			'draft-1'
		);
	});

	test('registerStartWatchers threads versioningEnabled and sessionState across saves', async () => {
		const callbacks = new Map();
		const watchFn = (target, _options, callback) => {
			callbacks.set(target, callback);
			return { close() {} };
		};
		const { oraFn, loaders } = createOraHarness();
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		let createCalls = 0;
		let updateCalls = 0;

		let saveIndex = 0;

		registerStartWatchers(
			{
				campaignsDir: '/repo/campaigns',
				componentsDir: '/repo/components',
				config: { token: 'token-123', campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				watchFn,
			},
			{
				oraFn,
				logFn: () => {},
				fsModule: {
					readFileSync() {
						saveIndex += 1;
						return JSON.stringify(
							makePage({
								body: [
									{
										type: 'row',
										blocks: [
											{
												type: 'heading',
												text: `Edit ${saveIndex}`,
											},
										],
									},
								],
							})
						);
					},
				},
				getCampaignPagesFn: async () => [makePage()],
				createPageDraftFn: async (_pageUuid, payload) => {
					createCalls += 1;
					return {
						action: 'created',
						draftUuid: 'draft-1',
						draftName: payload.draftName,
						lockVersion: 1,
					};
				},
				updatePageDraftFn: async (_pageUuid, draftUuid, payload) => {
					updateCalls += 1;
					return {
						action: 'updated',
						draftUuid,
						draftName: 'CLI session 2026-12-13',
						lockVersion: payload.lockVersion + 1,
					};
				},
			}
		);

		const campaignCallback = callbacks.get('/repo/campaigns');
		await campaignCallback(
			'update',
			'/repo/campaigns/acme/pages/home.json'
		);
		await campaignCallback(
			'update',
			'/repo/campaigns/acme/pages/home.json'
		);

		assert.equal(createCalls, 1);
		assert.equal(updateCalls, 1);
		assert.equal(loaders[0].succeeded, true);
		assert.equal(loaders[1].succeeded, true);
	});

	test('skips draft writes when only metadata changes or body is unchanged', async () => {
		const remotePage = makePage({
			title: 'Home',
			metaDescription: 'Old desc',
		});
		const sessionState = createStartSessionState({
			draftName: 'CLI session 2026-12-13',
		});
		const { oraFn, loaders } = createOraHarness();
		let createCalls = 0;
		let updateCalls = 0;
		let metadataCalls = 0;
		let currentPage = { ...remotePage, metaDescription: 'New desc' };

		const invoke = () =>
			handleCampaignChange('/repo/campaigns/acme/pages/home.json', {
				campaignsDir: '/repo/campaigns',
				config: { campaigns: ['campaign-1'] },
				versioningEnabled: true,
				sessionState,
				fsModule: {
					readFileSync() {
						return JSON.stringify(currentPage);
					},
				},
				getCampaignPagesFn: async () => [remotePage],
				uploadPageMetadataFn: async () => {
					metadataCalls += 1;
				},
				createPageDraftFn: async () => {
					createCalls += 1;
					return {
						action: 'created',
						draftUuid: 'draft-1',
						draftName: 'CLI session 2026-12-13',
						lockVersion: 1,
					};
				},
				updatePageDraftFn: async (_pageUuid, draftUuid, payload) => {
					updateCalls += 1;
					return {
						action: 'updated',
						draftUuid,
						draftName: 'CLI session 2026-12-13',
						lockVersion: payload.lockVersion + 1,
					};
				},
				oraFn,
				logFn: () => {},
			});

		// 1. Metadata-only edit before any draft exists: no draft created
		await invoke();
		assert.equal(createCalls, 0);
		assert.equal(updateCalls, 0);
		assert.equal(metadataCalls, 1);

		// 2. Body edit: creates 1 draft
		currentPage = {
			...currentPage,
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'v2' }] }],
		};
		await invoke();
		assert.equal(createCalls, 1);
		assert.equal(updateCalls, 0);

		// 3. Metadata-only edit after draft exists: no draft PATCH
		currentPage = {
			...currentPage,
			metaTitle: 'Updated SEO',
		};
		await invoke();
		assert.equal(createCalls, 1);
		assert.equal(updateCalls, 0);
		assert.equal(metadataCalls, 2);

		// 4. Re-save with no changes: no draft PATCH and no metadata PATCH
		await invoke();
		assert.equal(createCalls, 1);
		assert.equal(updateCalls, 0);
		assert.equal(metadataCalls, 2);
		assert.equal(
			loaders.every((loader) => loader.succeeded),
			true
		);
	});
});

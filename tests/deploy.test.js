import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
	const fs = {
		existsSync: vi.fn(),
		readdirSync: vi.fn(),
		readFileSync: vi.fn(),
		statSync: vi.fn(),
	};

	const ora = vi.fn((label) => {
		const loader = {
			label,
			start: vi.fn(),
			succeed: vi.fn(),
			fail: vi.fn(),
			warn: vi.fn(),
		};
		loader.start.mockReturnValue(loader);
		return loader;
	});

	return {
		detectLayout: vi.fn(),
		shouldRefuseLayoutForCommand: vi.fn(),
		getLegacyLayoutRefusalMessage: vi.fn(),
		loadConfig: vi.fn(),
		getToken: vi.fn(),
		getCampaign: vi.fn(),
		uploadStyles: vi.fn(),
		updateComponentConfig: vi.fn(),
		updateComponentFile: vi.fn(),
		uploadPage: vi.fn(),
		deployVersionedPage: vi.fn(),
		getCampaignPages: vi.fn(),
		getOrganisationCampaignVersioning: vi.fn(),
		getPageDrafts: vi.fn(),
		validateCampaignSass: vi.fn(),
		validateComponent: vi.fn(),
		inquirerPrompt: vi.fn(),
		glob: vi.fn(),
		welcome: vi.fn(),
		log: vi.fn(),
		br: vi.fn(),
		informUpdate: vi.fn(),
		ora,
		fs,
	};
});

vi.mock('inquirer', () => ({
	default: {
		prompt: mocks.inquirerPrompt,
	},
}));

vi.mock('ora', () => ({
	default: mocks.ora,
}));

vi.mock('glob-promise', () => ({
	default: mocks.glob,
}));

vi.mock('fs', () => ({
	default: mocks.fs,
	...mocks.fs,
}));

vi.mock('../src/helpers.js', () => ({
	welcome: mocks.welcome,
	log: mocks.log,
	br: mocks.br,
	informUpdate: mocks.informUpdate,
}));

vi.mock('../src/actions/layout.js', () => ({
	detectLayout: mocks.detectLayout,
	shouldRefuseLayoutForCommand: mocks.shouldRefuseLayoutForCommand,
	getLegacyLayoutRefusalMessage: mocks.getLegacyLayoutRefusalMessage,
}));

vi.mock('../src/config.js', () => ({
	loadConfig: mocks.loadConfig,
}));

vi.mock('../src/actions/auth.js', () => ({
	getToken: mocks.getToken,
}));

vi.mock('../src/actions/campaigns.js', () => ({
	getCampaign: mocks.getCampaign,
	uploadStyles: mocks.uploadStyles,
}));

vi.mock('../src/actions/components.js', () => ({
	updateComponentConfig: mocks.updateComponentConfig,
	updateComponentFile: mocks.updateComponentFile,
}));

vi.mock('../src/actions/pages.js', async () => {
	const actual = await vi.importActual('../src/actions/pages.js');
	return {
		...actual,
		uploadPage: mocks.uploadPage,
		deployVersionedPage: mocks.deployVersionedPage,
		getCampaignPages: mocks.getCampaignPages,
		getOrganisationCampaignVersioning:
			mocks.getOrganisationCampaignVersioning,
		getPageDrafts: mocks.getPageDrafts,
	};
});

vi.mock('../src/actions/validate.js', () => ({
	validateCampaignSass: mocks.validateCampaignSass,
	validateComponent: mocks.validateComponent,
}));

import deploy from '../src/deploy.js';

function createDirent(name) {
	return {
		name,
		isDirectory() {
			return true;
		},
	};
}

function setDefaultMocks() {
	mocks.detectLayout.mockReturnValue('v2');
	mocks.shouldRefuseLayoutForCommand.mockReturnValue(false);
	mocks.getLegacyLayoutRefusalMessage.mockReturnValue('layout message');
	mocks.loadConfig.mockResolvedValue({
		campaigns: ['campaign-uuid'],
		cli: true,
	});
	mocks.getToken.mockResolvedValue('token-123');
	mocks.getCampaign.mockResolvedValue({
		data: { uuid: 'campaign-uuid', path: 'my-campaign' },
	});
	mocks.uploadStyles.mockResolvedValue(undefined);
	mocks.updateComponentConfig.mockResolvedValue(undefined);
	mocks.updateComponentFile.mockResolvedValue(undefined);
	mocks.uploadPage.mockResolvedValue(undefined);
	mocks.deployVersionedPage.mockResolvedValue({
		mode: 'versioned',
		metadataUpdated: false,
		draftAction: 'created',
		draftName: 'CLI deploy',
		warnings: [],
	});
	mocks.getCampaignPages.mockResolvedValue([]);
	mocks.getOrganisationCampaignVersioning.mockResolvedValue(false);
	mocks.getPageDrafts.mockResolvedValue({ drafts: [], openDraft: null });
	mocks.validateCampaignSass.mockResolvedValue({ ok: true });
	mocks.validateComponent.mockResolvedValue({ ok: true });
	mocks.inquirerPrompt.mockResolvedValue({ confirm: true });
	mocks.glob.mockResolvedValue([]);
	mocks.informUpdate.mockResolvedValue(undefined);
	mocks.fs.existsSync.mockReturnValue(true);
	mocks.fs.readFileSync.mockReturnValue('');
	mocks.fs.readdirSync.mockImplementation((target, options) => {
		if (options && options.withFileTypes) return [];
		if (target === '/repo/components') return [];
		return [];
	});
	mocks.fs.statSync.mockReturnValue({ isDirectory: () => true });
}

describe('deploy command', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(process, 'cwd').mockReturnValue('/repo');
		process.exitCode = undefined;
		setDefaultMocks();
	});

	test('validation failure prints all errors and blocks uploads', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [createDirent('hero')];
			if (target === '/repo/components') return [];
			return [];
		});
		mocks.validateCampaignSass.mockResolvedValue({
			ok: false,
			error: 'SassError: Expected "}"',
		});
		mocks.validateComponent.mockResolvedValue({
			ok: false,
			error: 'Unexpected token (4:9)',
		});

		await deploy({});

		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith(
			'Campaign my-campaign: SassError: Expected "}"',
			'red'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			'Component hero: Unexpected token (4:9)',
			'red'
		);
	});

	test('--no-validate skips the gate and continues deploy', async () => {
		await deploy({ validate: false });

		expect(mocks.validateCampaignSass).not.toHaveBeenCalled();
		expect(mocks.validateComponent).not.toHaveBeenCalled();
		expect(mocks.uploadStyles).toHaveBeenCalledTimes(1);
	});

	test('network failure during validation blocks deploy with exit code 1', async () => {
		mocks.validateCampaignSass.mockResolvedValue({
			ok: false,
			error: 'socket hang up',
		});

		await deploy({});

		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith(
			'Campaign my-campaign: socket hang up',
			'red'
		);
	});

	test('campaign lookup failure fails validation gracefully', async () => {
		mocks.getCampaign.mockRejectedValue(new Error('gateway timeout'));

		await deploy({});

		expect(process.exitCode).toBe(1);
		expect(mocks.validateCampaignSass).not.toHaveBeenCalled();
		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(mocks.log).toHaveBeenCalledWith(
			'Campaign lookup failed: gateway timeout',
			'red'
		);
	});

	test('malformed validator result fails deploy gracefully', async () => {
		mocks.validateCampaignSass.mockResolvedValue(undefined);

		await deploy({});

		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith(
			'Campaign my-campaign: SASS validator returned an invalid response.',
			'red'
		);
	});

	test('cli=true still runs validation gate before uploads', async () => {
		await deploy({});

		expect(mocks.validateCampaignSass).toHaveBeenCalledTimes(1);
		expect(mocks.validateComponent).not.toHaveBeenCalled();
		expect(mocks.uploadStyles).toHaveBeenCalledTimes(1);
	});

	test('--force still runs validation and blocks on failure', async () => {
		mocks.loadConfig.mockResolvedValue({
			campaigns: ['campaign-uuid'],
			cli: false,
		});
		mocks.validateCampaignSass.mockResolvedValue({
			ok: false,
			error: 'SassError: invalid selector',
		});

		await deploy({ force: true });

		expect(mocks.validateCampaignSass).toHaveBeenCalledTimes(1);
		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
	});

	test('missing components directory does not crash deploy', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);

		await deploy({});

		expect(mocks.uploadStyles).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	test('skips non-directory entries (e.g. .DS_Store) in the components directory', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [];
			if (target === '/repo/components') return ['.DS_Store', 'hero'];
			return [];
		});
		mocks.fs.statSync.mockImplementation((target) => ({
			isDirectory: () => !String(target).endsWith('.DS_Store'),
		}));
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('hero.json')) return '{}';
			return '';
		});

		await deploy({});

		expect(mocks.fs.readFileSync).not.toHaveBeenCalledWith(
			expect.stringContaining('.DS_Store'),
			expect.anything()
		);
		expect(mocks.updateComponentConfig).not.toHaveBeenCalled();
		expect(mocks.updateComponentFile).toHaveBeenCalledTimes(1);
		expect(mocks.updateComponentFile).toHaveBeenCalledWith(
			{
				file: '',
				config: {},
			},
			{ skipUnchanged: true }
		);
		expect(process.exitCode).toBeUndefined();
	});

	test('reports skipped unchanged components without calling updateComponentConfig', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [];
			if (target === '/repo/components') return ['hero', 'footer'];
			return [];
		});
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('.json')) return '{}';
			return 'export default () => null;';
		});
		mocks.updateComponentFile
			.mockResolvedValueOnce({ skipped: true })
			.mockResolvedValueOnce({ data: { uuid: 'footer-uuid' } });

		await deploy({});

		expect(mocks.updateComponentConfig).not.toHaveBeenCalled();
		expect(mocks.updateComponentFile).toHaveBeenCalledTimes(2);
		const componentsLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading components'
		)?.value;
		expect(componentsLoader.succeed).toHaveBeenCalledWith(
			'Uploaded 1 component(s) (1 unchanged skipped)'
		);
		expect(process.exitCode).toBeUndefined();
	});

	test('skips pages without campaignUuid', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue(['campaigns/other/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({ uuid: 'page-1', body: [] });
			}
			return '';
		});

		await deploy({});

		expect(mocks.uploadPage).not.toHaveBeenCalled();
	});

	test('skips pages whose campaignUuid is not configured', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue(['campaigns/other/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-1',
					campaignUuid: 'some-other-campaign',
					body: [],
				});
			}
			return '';
		});

		await deploy({});

		expect(mocks.uploadPage).not.toHaveBeenCalled();
	});

	test('uploads pages whose campaignUuid is configured', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-1',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			return '';
		});

		await deploy({});

		expect(mocks.uploadPage).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).toHaveBeenCalledWith(
			expect.objectContaining({
				uuid: 'page-1',
				campaignUuid: 'campaign-uuid',
			})
		);
	});

	test('fetches campaign remote pages once and skips all unchanged pages', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/home.json',
			'campaigns/my-campaign/pages/about.json',
		]);

		const homePage = {
			uuid: 'page-home',
			campaignUuid: 'campaign-uuid',
			path: '/',
			title: 'Home',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [] }],
		};
		const aboutPage = {
			uuid: 'page-about',
			campaignUuid: 'campaign-uuid',
			path: '/about',
			title: 'About',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Hi' }] }],
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify(homePage);
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify(aboutPage);
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{ ...homePage, public: true },
			{ ...aboutPage, public: true },
		]);

		await deploy({});

		expect(mocks.getCampaignPages).toHaveBeenCalledTimes(1);
		expect(mocks.getCampaignPages).toHaveBeenCalledWith('campaign-uuid');
		expect(mocks.uploadPage).not.toHaveBeenCalled();

		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Pages up to date (0 uploaded, 2 unchanged skipped)'
		);
	});

	test('uploads pages with changed body, metadata, or status and skips unchanged pages', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/unchanged.json',
			'campaigns/my-campaign/pages/body-changed.json',
			'campaigns/my-campaign/pages/meta-changed.json',
			'campaigns/my-campaign/pages/status-changed.json',
		]);

		const base = (uuid, overrides = {}) => ({
			uuid,
			campaignUuid: 'campaign-uuid',
			path: `/${uuid}`,
			title: `Title ${uuid}`,
			metaDescription: 'Original meta',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ type: 'text', text: 'Same' }] }],
			...overrides,
		});

		const remotePages = [
			base('unchanged'),
			base('body-changed'),
			base('meta-changed'),
			base('status-changed'),
		];

		const localFiles = {
			'unchanged.json': base('unchanged'),
			'body-changed.json': base('body-changed', {
				body: [
					{ type: 'row', blocks: [{ type: 'text', text: 'Edited' }] },
				],
			}),
			'meta-changed.json': base('meta-changed', {
				metaDescription: 'Updated meta',
			}),
			'status-changed.json': base('status-changed', {
				status: 'DRAFT',
			}),
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			for (const [fileName, page] of Object.entries(localFiles)) {
				if (String(target).endsWith(fileName)) {
					return JSON.stringify(page);
				}
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue(remotePages);

		await deploy({});

		expect(mocks.getCampaignPages).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).toHaveBeenCalledTimes(3);
		const uploadedUuids = mocks.uploadPage.mock.calls.map(
			([page]) => page.uuid
		);
		expect(uploadedUuids).toEqual([
			'body-changed',
			'meta-changed',
			'status-changed',
		]);

		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Uploaded 3 page(s) (1 unchanged skipped)'
		);
	});

	test('--all-pages uploads every local page even when unchanged', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/home.json',
			'campaigns/my-campaign/pages/about.json',
		]);

		const homePage = {
			uuid: 'page-home',
			campaignUuid: 'campaign-uuid',
			path: '/',
			title: 'Home',
			status: 'PUBLISHED',
			body: [],
		};
		const aboutPage = {
			uuid: 'page-about',
			campaignUuid: 'campaign-uuid',
			path: '/about',
			title: 'About',
			status: 'PUBLISHED',
			body: [],
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify(homePage);
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify(aboutPage);
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([homePage, aboutPage]);

		await deploy({ allPages: true });

		expect(mocks.getCampaignPages).not.toHaveBeenCalled();
		expect(mocks.uploadPage).toHaveBeenCalledTimes(2);

		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Uploaded 2 page(s) (0 unchanged skipped)'
		);
	});

	test('fails gracefully when fetching remote pages fails', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-1',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			return '';
		});
		mocks.getCampaignPages.mockRejectedValue(new Error('API timeout'));

		await deploy({});

		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith('API timeout', 'red');
	});

	test('interactive confirmation explains both campaign versioning modes before deploying', async () => {
		mocks.loadConfig.mockResolvedValue({
			campaigns: ['campaign-uuid'],
			cli: false,
		});
		mocks.inquirerPrompt.mockResolvedValue({ confirm: false });

		await deploy({});

		expect(mocks.inquirerPrompt).toHaveBeenCalledTimes(1);
		const [questions] = mocks.inquirerPrompt.mock.calls[0];
		expect(questions[0].type).toBe('confirm');
		expect(questions[0].message).toMatch(/campaign versioning on/i);
		expect(questions[0].message).toMatch(/save to a draft.*--publish/i);
		expect(questions[0].message).toMatch(/overwrite live immediately/i);
		expect(questions[0].message).toMatch(/no version history/i);
		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(mocks.log).toHaveBeenCalledWith('Deploy aborted', 'red');
	});

	test('component upload failure sets exitCode 1 and prints error summary without All done!', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [];
			if (target === '/repo/components') return ['hero', 'footer'];
			return [];
		});
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('.json')) return '{}';
			return 'export default () => null;';
		});
		mocks.updateComponentFile
			.mockRejectedValueOnce(new Error('Component hero failed'))
			.mockResolvedValueOnce({ data: { uuid: 'footer-uuid' } });

		await deploy({});

		expect(process.exitCode).toBe(1);
		expect(mocks.informUpdate).not.toHaveBeenCalled();
		expect(mocks.log).not.toHaveBeenCalledWith('All done!', 'green');
		expect(mocks.log).toHaveBeenCalledWith(
			'Deploy failed: 1 component failed to upload.',
			'red'
		);
	});

	test('page upload failure sets exitCode 1 and prints error summary without All done!', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/home.json',
			'campaigns/my-campaign/pages/about.json',
		]);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify({
					uuid: 'page-about',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			return '';
		});
		mocks.uploadPage
			.mockRejectedValueOnce(new Error('Home page failed'))
			.mockRejectedValueOnce(new Error('About page failed'));

		await deploy({});

		expect(process.exitCode).toBe(1);
		expect(mocks.informUpdate).not.toHaveBeenCalled();
		expect(mocks.log).not.toHaveBeenCalledWith('All done!', 'green');
		expect(mocks.log).toHaveBeenCalledWith(
			'Deploy failed: 2 pages failed to upload.',
			'red'
		);
	});

	test('component and page upload failures report both counts and set exitCode 1', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [];
			if (target === '/repo/components') return ['hero', 'footer'];
			return [];
		});
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			if (String(target).endsWith('.json')) return '{}';
			return 'export default () => null;';
		});
		mocks.updateComponentFile
			.mockRejectedValueOnce(new Error('Hero failed'))
			.mockRejectedValueOnce(new Error('Footer failed'));
		mocks.uploadPage.mockRejectedValueOnce(new Error('Home failed'));

		await deploy({});

		expect(process.exitCode).toBe(1);
		expect(mocks.informUpdate).not.toHaveBeenCalled();
		expect(mocks.log).not.toHaveBeenCalledWith('All done!', 'green');
		expect(mocks.log).toHaveBeenCalledWith(
			'Deploy failed: 2 components and 1 page failed to upload.',
			'red'
		);
	});

	test('full success prints All done! and leaves exitCode unset (0)', async () => {
		mocks.fs.readdirSync.mockImplementation((target, options) => {
			if (options && options.withFileTypes) return [];
			if (target === '/repo/components') return ['hero'];
			return [];
		});
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			if (String(target).endsWith('.json')) return '{}';
			return 'export default () => null;';
		});

		await deploy({});

		expect(mocks.uploadStyles).toHaveBeenCalledTimes(1);
		expect(mocks.updateComponentFile).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).toHaveBeenCalledTimes(1);
		expect(mocks.informUpdate).toHaveBeenCalledTimes(1);
		expect(mocks.log).toHaveBeenCalledWith('All done!', 'green');
		expect(process.exitCode).toBeUndefined();
	});

	test('checks campaign versioning once per organisation across multiple campaigns and pages', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.loadConfig.mockResolvedValue({
			campaigns: ['campaign-1', 'campaign-2'],
			cli: true,
		});
		mocks.getCampaign.mockImplementation(async ({ uuid }) => ({
			data: {
				uuid,
				path: uuid,
				organisationUuid: 'org-shared',
			},
		}));
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue([
			'campaigns/campaign-1/pages/home.json',
			'campaigns/campaign-2/pages/about.json',
		]);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-1',
					title: 'Home',
					body: [{ type: 'row', blocks: [] }],
				});
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify({
					uuid: 'page-about',
					campaignUuid: 'campaign-2',
					title: 'About',
					body: [{ type: 'row', blocks: [] }],
				});
			}
			return '';
		});

		await deploy({ draftName: 'Release 1' });

		expect(mocks.getOrganisationCampaignVersioning).toHaveBeenCalledTimes(
			1
		);
		expect(mocks.getOrganisationCampaignVersioning).toHaveBeenCalledWith(
			'org-shared'
		);
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(mocks.deployVersionedPage).toHaveBeenCalledTimes(2);
		expect(mocks.deployVersionedPage).toHaveBeenCalledWith(
			expect.objectContaining({
				draftName: 'Release 1',
			})
		);
	});

	test('versioned deploy summary names draft, reports saved/skipped counts, prints warnings, and reminds live pages were not updated', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/home.json',
			'campaigns/my-campaign/pages/about.json',
			'campaigns/my-campaign/pages/contact.json',
		]);

		const unchangedRemote = {
			uuid: 'page-contact',
			campaignUuid: 'campaign-uuid',
			title: 'Contact',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [] }],
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					title: 'Home',
					status: 'DRAFT',
					body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
				});
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify({
					uuid: 'page-about',
					campaignUuid: 'campaign-uuid',
					title: 'About',
					status: 'PUBLISHED',
					body: [{ type: 'row', blocks: [{ text: 'Same draft' }] }],
				});
			}
			if (String(target).endsWith('contact.json')) {
				return JSON.stringify(unchangedRemote);
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-home',
				campaignUuid: 'campaign-uuid',
				title: 'Home',
				status: 'PUBLISHED',
				body: [],
			},
			{
				uuid: 'page-about',
				campaignUuid: 'campaign-uuid',
				title: 'About',
				status: 'PUBLISHED',
				body: [],
			},
			unchangedRemote,
		]);
		mocks.deployVersionedPage
			.mockResolvedValueOnce({
				mode: 'versioned',
				metadataUpdated: false,
				draftAction: 'created',
				draftName: 'CLI deploy',
				warnings: [
					'Warning: Page "Home" has local status DRAFT while remote is PUBLISHED. Unpublishing from the CLI is not supported with campaign versioning on; unpublish it in the Raisely editor instead.',
				],
			})
			.mockResolvedValueOnce({
				mode: 'versioned',
				metadataUpdated: false,
				draftAction: 'skipped',
				draftName: 'CLI deploy',
				warnings: [],
			});

		await deploy({});

		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Saved 1 page(s) to draft "CLI deploy" (2 skipped)'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/Unpublishing from the CLI is not supported/i
			),
			'yellow'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(/Live pages were not updated.*--publish/i),
			'yellow'
		);
	});

	test('classic mode prints a notice when --draft-name is passed', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(false);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			return '';
		});

		await deploy({ draftName: 'Spring launch' });

		expect(mocks.uploadPage).toHaveBeenCalledTimes(1);
		expect(mocks.deployVersionedPage).not.toHaveBeenCalled();
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/--draft-name "Spring launch" is ignored.*go live directly/i
			),
			'yellow'
		);
	});

	test('falls back to classic mode when draft endpoints return 404 (classic-fallback)', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [{ type: 'row', blocks: [] }],
				});
			}
			return '';
		});
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'classic-fallback',
			metadataUpdated: false,
			draftAction: 'none',
			draftName: null,
			warnings: [],
		});

		await deploy({ draftName: 'My Draft' });

		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Uploaded 1 page(s) (0 unchanged skipped)'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(/--draft-name "My Draft" is ignored/i),
			'yellow'
		);
	});

	test('probes draft routes once per versioned org and falls back all org pages to classic on 404', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.getPageDrafts.mockRejectedValueOnce(
			Object.assign(new Error('Page drafts are not available'), {
				status: 404,
				code: 'not found',
			})
		);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/meta-only.json',
			'campaigns/my-campaign/pages/body-changed.json',
		]);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('meta-only.json')) {
				return JSON.stringify({
					uuid: 'page-meta',
					campaignUuid: 'campaign-uuid',
					title: 'Updated Title',
					body: [],
				});
			}
			if (String(target).endsWith('body-changed.json')) {
				return JSON.stringify({
					uuid: 'page-body',
					campaignUuid: 'campaign-uuid',
					title: 'Body Page',
					body: [{ type: 'row', blocks: [{ text: 'New' }] }],
				});
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-meta',
				campaignUuid: 'campaign-uuid',
				title: 'Old Title',
				body: [],
			},
			{
				uuid: 'page-body',
				campaignUuid: 'campaign-uuid',
				title: 'Body Page',
				body: [],
			},
		]);

		await deploy({ draftName: 'Feature Flag Off' });

		expect(mocks.getPageDrafts).toHaveBeenCalledTimes(1);
		expect(mocks.deployVersionedPage).not.toHaveBeenCalled();
		expect(mocks.uploadPage).toHaveBeenCalledTimes(2);
		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Uploaded 2 page(s) (0 unchanged skipped)'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/--draft-name "Feature Flag Off" is ignored/i
			),
			'yellow'
		);
	});

	test('--all-pages with versioning on still fetches remote pages so status warnings fire and metadata diffs accurately', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);

		const remoteHome = {
			uuid: 'page-home',
			campaignUuid: 'campaign-uuid',
			path: '/',
			title: 'Home',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [] }],
		};
		const localHome = {
			...remoteHome,
			status: 'DRAFT',
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify(localHome);
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([remoteHome]);
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'none',
			draftName: null,
			warnings: [
				'Warning: Page "/" has local status DRAFT while remote is PUBLISHED. Unpublishing from the CLI is not supported with campaign versioning on; unpublish it in the Raisely editor instead.',
			],
		});

		await deploy({ allPages: true });

		expect(mocks.getCampaignPages).toHaveBeenCalledTimes(1);
		expect(mocks.getCampaignPages).toHaveBeenCalledWith('campaign-uuid');
		expect(mocks.deployVersionedPage).toHaveBeenCalledWith(
			expect.objectContaining({
				pageData: localHome,
				remotePage: remoteHome,
			})
		);
		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'No page changes saved (1 status warning(s), 0 saved to draft "CLI deploy", 0 skipped)'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/Unpublishing from the CLI is not supported/i
			),
			'yellow'
		);
	});

	test('checks pages with open drafts even when local body matches live, while skipping pages with hasDrafts false', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/stale-draft.json',
			'campaigns/my-campaign/pages/clean.json',
		]);

		const stalePage = {
			uuid: 'page-stale',
			campaignUuid: 'campaign-uuid',
			path: '/stale',
			title: 'Stale',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ text: 'Live' }] }],
		};
		const cleanPage = {
			uuid: 'page-clean',
			campaignUuid: 'campaign-uuid',
			path: '/clean',
			title: 'Clean',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ text: 'Live' }] }],
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('stale-draft.json')) {
				return JSON.stringify(stalePage);
			}
			if (String(target).endsWith('clean.json')) {
				return JSON.stringify(cleanPage);
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{ ...stalePage, hasDrafts: true },
			{ ...cleanPage, hasDrafts: false },
		]);
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'updated',
			draftName: 'CLI deploy',
			warnings: [],
		});

		await deploy({});

		expect(mocks.deployVersionedPage).toHaveBeenCalledTimes(1);
		expect(mocks.deployVersionedPage).toHaveBeenCalledWith(
			expect.objectContaining({
				pageData: stalePage,
				remotePage: expect.objectContaining({
					uuid: 'page-stale',
					hasDrafts: true,
				}),
			})
		);
		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Saved 1 page(s) to draft "CLI deploy" (1 skipped)'
		);
	});

	test('includes classic-skipped pages in the versioned deploy summary skip count when another org falls back on draft-route 404', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.loadConfig.mockResolvedValue({
			campaigns: ['campaign-a-uuid', 'campaign-b-uuid'],
			cli: true,
		});
		mocks.getCampaign.mockImplementation(async ({ uuid }) => {
			if (uuid === 'campaign-a-uuid') {
				return {
					data: {
						uuid: 'campaign-a-uuid',
						path: 'campaign-a',
						organisationUuid: 'org-a',
					},
				};
			}
			return {
				data: {
					uuid: 'campaign-b-uuid',
					path: 'campaign-b',
					organisationUuid: 'org-b',
				},
			};
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue([
			'campaigns/campaign-a/pages/home.json',
			'campaigns/campaign-b/pages/about.json',
		]);

		const pageA = {
			uuid: 'page-a',
			campaignUuid: 'campaign-a-uuid',
			path: '/',
			title: 'Home',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
		};
		const pageB = {
			uuid: 'page-b',
			campaignUuid: 'campaign-b-uuid',
			path: '/about',
			title: 'About',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [{ text: 'Unchanged' }] }],
		};

		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify(pageA);
			}
			if (String(target).endsWith('about.json')) {
				return JSON.stringify(pageB);
			}
			return '';
		});
		mocks.getCampaignPages.mockImplementation(async (campaignUuid) => {
			if (campaignUuid === 'campaign-a-uuid') {
				return [
					{
						...pageA,
						body: [{ type: 'row', blocks: [{ text: 'Old' }] }],
					},
				];
			}
			return [{ ...pageB, hasDrafts: true }];
		});
		mocks.getPageDrafts.mockImplementation(async (pageUuid) => {
			if (pageUuid === 'page-b') {
				const err = new Error('not found');
				err.status = 404;
				throw err;
			}
			return { drafts: [], openDraft: null };
		});
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'created',
			draftName: 'CLI deploy',
			warnings: [],
		});

		await deploy({});

		expect(mocks.deployVersionedPage).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Saved 1 page(s) to draft "CLI deploy" (1 skipped)'
		);
	});

	test('does not probe draft routes on a missing remote page or fall back to classic mode', async () => {
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue([
			'campaigns/my-campaign/pages/missing.json',
		]);
		const missingPage = {
			uuid: 'missing-page-uuid',
			campaignUuid: 'campaign-uuid',
			path: '/missing',
			title: 'Missing',
			status: 'PUBLISHED',
			body: [{ type: 'row', blocks: [] }],
		};
		mocks.fs.readFileSync.mockReturnValue(JSON.stringify(missingPage));
		mocks.getCampaignPages.mockResolvedValue([]);
		mocks.deployVersionedPage.mockRejectedValueOnce(
			Object.assign(new Error('Page not found'), { status: 404 })
		);

		await deploy({});

		expect(mocks.getPageDrafts).not.toHaveBeenCalled();
		expect(mocks.deployVersionedPage).toHaveBeenCalledTimes(1);
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
	});

	test('rejects --confirm-stale without --publish with a clear error and exit code 1', async () => {
		await deploy({ confirmStale: true });

		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(/--confirm-stale.*--publish/i),
			'red'
		);
		expect(mocks.loadConfig).not.toHaveBeenCalled();
		expect(mocks.uploadStyles).not.toHaveBeenCalled();
		expect(mocks.uploadPage).not.toHaveBeenCalled();
		expect(mocks.deployVersionedPage).not.toHaveBeenCalled();
	});

	test('--publish with campaign versioning on publishes drafts and omits the not-live reminder', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					title: 'Home',
					body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
				});
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-home',
				campaignUuid: 'campaign-uuid',
				title: 'Home',
				body: [],
			},
		]);
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'created',
			draftName: 'CLI deploy',
			published: true,
			warnings: [],
		});

		await deploy({ publish: true });

		expect(mocks.deployVersionedPage).toHaveBeenCalledWith(
			expect.objectContaining({
				publish: true,
				confirmStale: false,
			})
		);
		const pageLoader = mocks.ora.mock.results.find(
			(r) => r.value?.label === 'Uploading pages'
		)?.value;
		expect(pageLoader.succeed).toHaveBeenCalledWith(
			'Published 1 page(s) (0 skipped)'
		);
		expect(mocks.log).not.toHaveBeenCalledWith(
			expect.stringMatching(/Live pages were not updated/i),
			'yellow'
		);
		expect(process.exitCode).toBeUndefined();
	});

	test('--publish --confirm-stale passes confirmStale: true to deployVersionedPage', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					title: 'Home',
					body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
				});
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-home',
				campaignUuid: 'campaign-uuid',
				title: 'Home',
				body: [],
			},
		]);
		mocks.deployVersionedPage.mockResolvedValueOnce({
			mode: 'versioned',
			metadataUpdated: false,
			draftAction: 'updated',
			draftName: 'CLI deploy',
			published: true,
			warnings: [],
		});

		await deploy({ publish: true, confirmStale: true });

		expect(mocks.deployVersionedPage).toHaveBeenCalledWith(
			expect.objectContaining({
				publish: true,
				confirmStale: true,
			})
		);
		expect(process.exitCode).toBeUndefined();
	});

	test('--publish exits with code 1 and logs actionable error on 409 stale_base failure', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					title: 'Home',
					body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
				});
			}
			return '';
		});
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-home',
				campaignUuid: 'campaign-uuid',
				title: 'Home',
				body: [],
			},
		]);
		const staleError = Object.assign(
			new Error(
				'Failed to publish page "Home" (draft "CLI deploy"): another version was published after this draft was created. Re-run with --publish --confirm-stale to publish anyway.'
			),
			{ status: 409, code: 'stale_base' }
		);
		mocks.deployVersionedPage.mockRejectedValueOnce(staleError);

		await deploy({ publish: true });

		expect(process.exitCode).toBe(1);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/another version was published.*--publish --confirm-stale/i
			),
			'red'
		);
		expect(mocks.log).toHaveBeenCalledWith(
			'Deploy failed: 1 page failed to upload.',
			'red'
		);
		expect(mocks.log).not.toHaveBeenCalledWith('All done!', 'green');
	});

	test('classic mode prints a notice when --publish is passed and continues classic upload', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(false);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [],
				});
			}
			return '';
		});

		await deploy({ publish: true });

		expect(mocks.uploadPage).toHaveBeenCalledTimes(1);
		expect(mocks.deployVersionedPage).not.toHaveBeenCalled();
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/--publish is not needed.*go live immediately/i
			),
			'yellow'
		);
		expect(process.exitCode).toBeUndefined();
	});

	test('prints --publish classic-mode notice when draft routes return 404 (feature flag off)', async () => {
		mocks.fs.existsSync.mockImplementation(
			(target) => target !== '/repo/components'
		);
		mocks.getCampaign.mockResolvedValue({
			data: {
				uuid: 'campaign-uuid',
				path: 'my-campaign',
				organisationUuid: 'org-1',
			},
		});
		mocks.getOrganisationCampaignVersioning.mockResolvedValue(true);
		mocks.getCampaignPages.mockResolvedValue([
			{
				uuid: 'page-home',
				campaignUuid: 'campaign-uuid',
				path: '/',
				title: 'Home',
				status: 'PUBLISHED',
				body: [{ type: 'row', blocks: [{ text: 'Old' }] }],
			},
		]);
		mocks.getPageDrafts.mockRejectedValueOnce(
			Object.assign(new Error('Page drafts are not available'), {
				status: 404,
				code: 'not found',
			})
		);
		mocks.glob.mockResolvedValue(['campaigns/my-campaign/pages/home.json']);
		mocks.fs.readFileSync.mockImplementation((target) => {
			if (String(target).endsWith('home.json')) {
				return JSON.stringify({
					uuid: 'page-home',
					campaignUuid: 'campaign-uuid',
					body: [{ type: 'row', blocks: [{ text: 'Updated' }] }],
				});
			}
			return '';
		});

		await deploy({ publish: true });

		expect(mocks.uploadPage).toHaveBeenCalledTimes(1);
		expect(mocks.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/--publish is not needed.*go live immediately/i
			),
			'yellow'
		);
		expect(process.exitCode).toBeUndefined();
	});
});

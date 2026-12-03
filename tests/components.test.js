import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	api: vi.fn(),
	loadConfig: vi.fn(),
}));

vi.mock('../src/actions/api.js', () => ({
	default: mocks.api,
}));

vi.mock('../src/config.js', () => ({
	loadConfig: mocks.loadConfig,
}));

import {
	createComponent,
	hasComponentChanged,
	updateComponentFile,
} from '../src/actions/components.js';

const USERS_ME_404 =
	'https://api.raisely.com/v3/users/me (404) failed with message: user with uuid 5be64da0-xxxx... was not found';

describe('createComponent', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.loadConfig.mockResolvedValue({});
	});

	test('throws a clear error when organisation cannot be resolved', async () => {
		mocks.api.mockImplementation(async ({ path }) => {
			if (path === '/users/me') {
				throw USERS_ME_404;
			}
			if (path === '/authenticate') {
				return { data: {} };
			}
		});

		await expect(createComponent({ name: 'my-widget' })).rejects.toMatch(
			/could not resolve your Raisely organisation/i
		);
		await expect(createComponent({ name: 'my-widget' })).rejects.toMatch(
			/raisely logout/
		);
		await expect(createComponent({ name: 'my-widget' })).rejects.toMatch(
			/raisely login/
		);
		await expect(createComponent({ name: 'my-widget' })).rejects.toMatch(
			/raisely init/
		);
		await expect(createComponent({ name: 'my-widget' })).rejects.not.toBe(
			USERS_ME_404
		);
		expect(
			mocks.api.mock.calls.some(([opts]) => opts.path === '/users/me')
		).toBe(false);
	});

	test('uses organisationUuid from config without calling /users/me', async () => {
		mocks.loadConfig.mockResolvedValue({
			organisationUuid: 'org-from-config',
		});

		mocks.api.mockImplementation(async ({ path, method, json }) => {
			if (path === '/users/me') {
				throw new Error('/users/me should not be called');
			}
			if (path === '/components?private=1' && method === 'POST') {
				return { data: { uuid: 'component-1' } };
			}
			throw new Error(`Unexpected api call: ${method} ${path}`);
		});

		await createComponent({ name: 'my-widget' });

		expect(mocks.api).toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/components?private=1',
				method: 'POST',
				json: {
					data: {
						name: 'my-widget',
						organisationUuid: 'org-from-config',
					},
				},
			})
		);
		expect(
			mocks.api.mock.calls.some(([opts]) => opts.path === '/users/me')
		).toBe(false);
	});

	test('falls back to organisationUuid from /authenticate when config has none', async () => {
		mocks.loadConfig.mockResolvedValue({});

		mocks.api.mockImplementation(async ({ path, method }) => {
			if (path === '/users/me') {
				throw new Error('/users/me should not be called');
			}
			if (path === '/authenticate') {
				return { organisationUuid: 'org-from-auth' };
			}
			if (path === '/components?private=1' && method === 'POST') {
				return { data: { uuid: 'component-1' } };
			}
			throw new Error(`Unexpected api call: ${method} ${path}`);
		});

		await createComponent({ name: 'my-widget' });

		expect(mocks.api).toHaveBeenCalledWith(
			expect.objectContaining({ path: '/authenticate' })
		);
		expect(mocks.api).toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/components?private=1',
				method: 'POST',
				json: {
					data: {
						name: 'my-widget',
						organisationUuid: 'org-from-auth',
					},
				},
			})
		);
	});

	test('ignores the OAuth metadata under data when reading /authenticate', async () => {
		mocks.loadConfig.mockResolvedValue({});

		mocks.api.mockImplementation(async ({ path, method }) => {
			if (path === '/authenticate') {
				return {
					userUuid: 'user-1',
					organisationUuid: 'org-from-auth',
					data: {
						type: 'oauth',
						scopes: ['campaigns'],
						appUuid: 'app-1',
						authorizationUuid: 'authorization-1',
					},
				};
			}
			if (path === '/components?private=1' && method === 'POST') {
				return { data: { uuid: 'component-1' } };
			}
			throw new Error(`Unexpected api call: ${method} ${path}`);
		});

		await createComponent({ name: 'my-widget' });

		expect(mocks.api).toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/components?private=1',
				method: 'POST',
				json: {
					data: {
						name: 'my-widget',
						organisationUuid: 'org-from-auth',
					},
				},
			})
		);
	});

	test('throws a clear error when /authenticate fails', async () => {
		const authenticateError =
			'https://api.raisely.com/v3/authenticate (401) failed with message: Unauthorized';

		mocks.api.mockImplementation(async ({ path }) => {
			if (path === '/authenticate') {
				throw authenticateError;
			}
		});

		await expect(createComponent({ name: 'my-widget' })).rejects.toMatch(
			/could not resolve your Raisely organisation/i
		);
		await expect(createComponent({ name: 'my-widget' })).rejects.not.toBe(
			authenticateError
		);
	});
});

describe('hasComponentChanged', () => {
	test('returns false when both latestHtml and editable fields match', () => {
		const remote = {
			latestHtml: 'export default () => null;',
			latestSchema: {
				data: {
					editable: [{ id: 'title', type: 'text' }],
				},
			},
		};

		expect(
			hasComponentChanged(remote, {
				file: 'export default () => null;',
				config: { fields: [{ id: 'title', type: 'text' }] },
			})
		).toBe(false);
	});

	test('returns true when latestHtml differs', () => {
		const remote = {
			latestHtml: 'export default () => "old";',
			latestSchema: {
				data: {
					editable: [{ id: 'title', type: 'text' }],
				},
			},
		};

		expect(
			hasComponentChanged(remote, {
				file: 'export default () => "new";',
				config: { fields: [{ id: 'title', type: 'text' }] },
			})
		).toBe(true);
	});

	test('returns true when editable fields differ', () => {
		const remote = {
			latestHtml: 'export default () => null;',
			latestSchema: {
				data: {
					editable: [{ id: 'title', type: 'text' }],
				},
			},
		};

		expect(
			hasComponentChanged(remote, {
				file: 'export default () => null;',
				config: {
					fields: [
						{ id: 'title', type: 'text' },
						{ id: 'subtitle', type: 'text' },
					],
				},
			})
		).toBe(true);
	});
});

describe('updateComponentFile', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	test('skips PATCH when skipUnchanged is true and remote matches local', async () => {
		mocks.api.mockResolvedValueOnce({
			data: {
				uuid: 'comp-1',
				latestVersion: 3,
				latestHtml: 'export default () => null;',
				latestSchema: {
					data: {
						editable: [{ id: 'title', type: 'text' }],
					},
				},
			},
		});

		const result = await updateComponentFile(
			{
				file: 'export default () => null;',
				config: {
					uuid: 'comp-1',
					fields: [{ id: 'title', type: 'text' }],
				},
			},
			{ skipUnchanged: true }
		);

		expect(result).toEqual({ skipped: true });
		expect(mocks.api).toHaveBeenCalledTimes(1);
		expect(mocks.api).toHaveBeenCalledWith(
			expect.objectContaining({
				path: '/components/comp-1',
			})
		);
	});

	test('sends a single PATCH with latestHtml and editable fields when changed', async () => {
		mocks.api
			.mockResolvedValueOnce({
				data: {
					uuid: 'comp-1',
					latestVersion: 3,
					latestHtml: 'export default () => "old";',
					latestSchema: {
						data: {
							editable: [{ id: 'title', type: 'text' }],
						},
					},
				},
			})
			.mockResolvedValueOnce({
				data: { uuid: 'comp-1', latestVersion: 4 },
			});

		await updateComponentFile(
			{
				file: 'export default () => "new";',
				config: {
					uuid: 'comp-1',
					fields: [{ id: 'title', type: 'rich-text' }],
				},
			},
			{ skipUnchanged: true }
		);

		expect(mocks.api).toHaveBeenCalledTimes(2);
		expect(mocks.api).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				path: '/components/comp-1?private=1',
				method: 'PATCH',
				json: {
					data: {
						latestHtml: 'export default () => "new";',
						latestSchema: {
							data: {
								editable: [{ id: 'title', type: 'rich-text' }],
							},
						},
						latestVersion: 4,
					},
				},
			})
		);
	});
});

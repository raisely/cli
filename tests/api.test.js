import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	fetch: vi.fn(),
	loadConfig: vi.fn(),
	getCredentials: vi.fn(),
	refreshCredentialsForCurrentContext: vi.fn(),
	sleep: vi.fn(),
}));

vi.mock('node-fetch', () => ({
	default: mocks.fetch,
}));

vi.mock('../src/config.js', () => ({
	loadConfig: mocks.loadConfig,
}));

vi.mock('../src/credentials.js', () => ({
	getCredentials: mocks.getCredentials,
	refreshCredentialsForCurrentContext:
		mocks.refreshCredentialsForCurrentContext,
	NotAuthenticatedError: class NotAuthenticatedError extends Error {},
}));

vi.mock('../src/actions/sleep.js', () => ({
	sleep: mocks.sleep,
}));

import api, { ApiError } from '../src/actions/api.js';

function makeResponse({
	status,
	statusText = '',
	contentType = 'application/json; charset=utf-8',
	body,
}) {
	return {
		status,
		statusText,
		headers: {
			get(name) {
				return name.toLowerCase() === 'content-type'
					? contentType
					: null;
			},
		},
		json: vi.fn().mockResolvedValue(body),
		text: vi
			.fn()
			.mockResolvedValue(typeof body === 'string' ? body : String(body)),
	};
}

describe('api client structured errors', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.loadConfig.mockResolvedValue({
			apiUrl: 'https://api.raisely.com',
		});
		mocks.getCredentials.mockResolvedValue({
			token: 'test-token',
			source: 'config',
		});
		mocks.sleep.mockResolvedValue(undefined);
	});

	test('exposes status, code, subcode, field, errors, body, and readable message on 4xx JSON errors', async () => {
		const responseBody = {
			detail: 'Page content is saved to a draft.',
			errors: [
				{
					code: 'invalid value',
					subcode: 'versioning_enabled',
					field: 'body',
					message: 'Page content is saved to a draft.',
				},
			],
		};
		mocks.fetch.mockResolvedValueOnce(
			makeResponse({
				status: 400,
				statusText: 'Bad Request',
				body: responseBody,
			})
		);

		let caught;
		try {
			await api({
				path: '/pages/page-1?private=1',
				method: 'PATCH',
				json: { data: { body: [] } },
			});
		} catch (error) {
			caught = error;
		}

		expect(caught).toBeInstanceOf(Error);
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught.status).toBe(400);
		expect(caught.code).toBe('invalid value');
		expect(caught.subcode).toBe('versioning_enabled');
		expect(caught.field).toBe('body');
		expect(caught.errors).toEqual(responseBody.errors);
		expect(caught.body).toEqual(responseBody);
		expect(caught.message).toBe(
			'https://api.raisely.com/v3/pages/page-1?private=1 (400) failed with message: Page content is saved to a draft.'
		);
	});

	test('exposes 409 name_taken error properties', async () => {
		const responseBody = {
			code: 'name_taken',
			detail: 'Another version of this page already has this name.',
			errors: [
				{
					code: 'name_taken',
					message:
						'Another version of this page already has this name.',
				},
			],
		};
		mocks.fetch.mockResolvedValueOnce(
			makeResponse({
				status: 409,
				statusText: 'Conflict',
				body: responseBody,
			})
		);

		await expect(
			api({
				path: '/pages/page-1/drafts',
				method: 'POST',
				json: { data: { name: 'CLI deploy', body: [] } },
			})
		).rejects.toMatchObject({
			status: 409,
			code: 'name_taken',
			errors: responseBody.errors,
			body: responseBody,
			message: expect.stringContaining('(409) failed with message:'),
		});
	});

	test('preserves structured ApiError on 500 responses without retrying', async () => {
		const responseBody = {
			code: 'internal_error',
			detail: 'Unexpected server error',
		};
		mocks.fetch.mockResolvedValueOnce(
			makeResponse({
				status: 500,
				statusText: 'Internal Server Error',
				body: responseBody,
			})
		);

		await expect(api({ path: '/pages/page-1' })).rejects.toMatchObject({
			status: 500,
			code: 'internal_error',
			body: responseBody,
			message: expect.stringContaining(
				'(500) failed with message: Unexpected server error'
			),
		});
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
	});

	test('preserves structured ApiError after exhausting retries on 503 responses', async () => {
		const errorSpy = vi
			.spyOn(console, 'error')
			.mockImplementation(() => {});
		const responseBody = {
			code: 'service_unavailable',
			detail: 'Service temporarily unavailable',
		};
		mocks.fetch.mockResolvedValue(
			makeResponse({
				status: 503,
				statusText: 'Service Unavailable',
				body: responseBody,
			})
		);

		await expect(api({ path: '/pages/page-1' })).rejects.toMatchObject({
			status: 503,
			code: 'service_unavailable',
			body: responseBody,
			message: expect.stringContaining(
				'(503) failed with message: Service temporarily unavailable'
			),
		});
		expect(mocks.fetch).toHaveBeenCalledTimes(3);
		errorSpy.mockRestore();
	});

	test('preserves status, text body, and readable message on non-JSON errors', async () => {
		mocks.fetch.mockResolvedValueOnce(
			makeResponse({
				status: 404,
				statusText: 'Not Found',
				contentType: 'text/plain',
				body: 'Not Found',
			})
		);

		await expect(
			api({ path: '/organisations/org-1/campaign-versioning' })
		).rejects.toMatchObject({
			status: 404,
			body: 'Not Found',
			message:
				'https://api.raisely.com/v3/organisations/org-1/campaign-versioning (404) failed with message: Not Found',
		});
	});
});

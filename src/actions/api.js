import fetch from 'node-fetch';
import https from 'https';
import _ from 'lodash';
import { loadConfig } from '../config.js';
import {
	getCredentials,
	refreshCredentialsForCurrentContext,
	NotAuthenticatedError,
} from '../credentials.js';
import { sleep } from './sleep.js';

const devHttpsAgent = new https.Agent({
	rejectUnauthorized: false,
});

export class ApiError extends Error {
	constructor(message, { status, code, subcode, field, errors, body } = {}) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		if (code !== undefined) this.code = code;
		if (subcode !== undefined) this.subcode = subcode;
		if (field !== undefined) this.field = field;
		if (errors !== undefined) this.errors = errors;
		if (body !== undefined) this.body = body;
	}
}

function getResponseContentType(response) {
	const rawResponseContentType = response.headers.get('Content-Type');
	if (!rawResponseContentType) return '';
	const [contentType] = rawResponseContentType.split(';');
	return contentType;
}

export default async function api(options) {
	const config = await loadConfig({ allowEmpty: true });
	const isJson =
		!options.path.includes('.js') && !options.path.includes('.css');

	const fetchUrl = `${config.apiUrl}/v3${options.path}`;
	const retryConfig = { retry: 3, pause: 5000 };
	const skipAuth = options.skipAuth === true;

	while (retryConfig.retry > 0) {
		try {
			for (let attempt = 0; attempt < 2; attempt++) {
				let bearer = null;
				let tokenSource = 'config';

				if (!skipAuth) {
					const creds = await getCredentials({ allowPrompt: true });
					bearer = creds.token;
					tokenSource = creds.source;
				}

				const response = await fetch(fetchUrl, {
					method: options.method || 'GET',
					headers: {
						...(isJson && !options.formData
							? {
									'Content-Type': 'application/json',
								}
							: {}),
						...(bearer
							? { Authorization: `Bearer ${bearer}` }
							: {}),
						...options.headers,
						'x-raisely-client': 'cli',
					},
					body:
						options.method !== 'GET'
							? (options.rawBody ??
								options.formData ??
								(options.json
									? JSON.stringify(options.json)
									: undefined))
							: undefined,
					agent: config.apiUrl ? devHttpsAgent : undefined,
				});

				if (
					response.status === 401 &&
					!skipAuth &&
					tokenSource === 'keyring' &&
					attempt === 0
				) {
					await response.text();
					await refreshCredentialsForCurrentContext();
					continue;
				}

				const contentType = getResponseContentType(response);
				const responseIsJSON = contentType === 'application/json';

				const parseFormat = responseIsJSON ? 'json' : 'text';
				const formatted = await response[parseFormat]();

				if (response.status < 400) return formatted;

				const firstError =
					responseIsJSON && Array.isArray(formatted?.errors)
						? formatted.errors[0]
						: undefined;
				const detail =
					(responseIsJSON &&
						(formatted?.detail ||
							firstError?.message ||
							firstError?.detail ||
							formatted?.message)) ||
					response.statusText;
				const message = `${fetchUrl} (${response.status}) failed with message: ${detail}`;

				const errDetails = {
					status: response.status,
					body: formatted,
				};

				if (
					responseIsJSON &&
					formatted &&
					typeof formatted === 'object'
				) {
					const code = firstError?.code ?? formatted.code;
					const subcode =
						firstError?.subcode ??
						_.get(formatted, 'errors[0].subcode') ??
						formatted.subcode;
					const field = firstError?.field ?? formatted.field;
					const errors = Array.isArray(formatted.errors)
						? formatted.errors
						: undefined;

					if (code !== undefined) errDetails.code = code;
					if (subcode !== undefined) errDetails.subcode = subcode;
					if (field !== undefined) errDetails.field = field;
					if (errors !== undefined) errDetails.errors = errors;
				}

				throw new ApiError(message, errDetails);
			}
		} catch (e) {
			if (e instanceof NotAuthenticatedError) {
				throw e.message;
			}

			retryConfig.retry--;

			if (e.subcode && e.subcode.startsWith('MFA required')) {
				throw e;
			}

			if (e.status <= 500 && e.status !== 408) {
				throw e;
			}

			if (retryConfig.retry === 0) {
				throw e instanceof ApiError ? e : e.message;
			}

			console.error('');
			console.error(`An error occured, retrying... `);
			console.error(`${e.message}`);
			await sleep(retryConfig.pause);
		}
	}
}

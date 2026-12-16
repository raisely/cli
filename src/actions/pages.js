import path from 'path';
import fs from 'fs';

import _ from 'lodash';
import Handlebars from 'handlebars';
import glob from 'glob-promise';

import api from './api.js';

const v3Handlebars = Handlebars.create();

export function compilePageBody(page) {
	const schema = {
		title: page.title,
		body: page.body,
	};
	return v3Handlebars.precompile(JSON.stringify(schema, null, null));
}

/**
 * Build a map of page uuid (or name for preview) -> precompiled template string.
 * @param {{ campaignUuid?: string }} [opts] If campaignUuid is set, only pages belonging to that campaign are compiled.
 */
export async function compileAllLocalPages({ campaignUuid } = {}) {
	const campaignsDir = path.join(process.cwd(), 'campaigns');
	if (!fs.existsSync(campaignsDir)) {
		return {};
	}

	const files = await glob('campaigns/*/pages/**/*.json', {
		cwd: process.cwd(),
		nodir: true,
	});

	const map = {};
	for (const file of files) {
		const fullPath = path.join(process.cwd(), file);
		const raw = fs.readFileSync(fullPath, 'utf8');
		let page;
		try {
			page = JSON.parse(raw);
		} catch (e) {
			console.error(`Invalid JSON in ${fullPath}:`, e.message);
			continue;
		}

		if (
			campaignUuid &&
			page.campaignUuid &&
			page.campaignUuid !== campaignUuid
		) {
			continue;
		}

		if (!page.body || page.title === undefined) {
			console.warn(
				`Skipping ${fullPath}: expected title and body for compilation`
			);
			continue;
		}

		const key = page.uuid || page.name;
		if (!key) {
			console.warn(`Skipping ${fullPath}: missing uuid and name`);
			continue;
		}

		map[key] = compilePageBody(page);
	}

	return map;
}

/**
 * Serialize a map for safe embedding inside a <script> tag.
 */
export function scriptSafeJsonForPageOverrides(map) {
	return JSON.stringify(map).replace(/</g, '\\u003c');
}

/**
 * Build the inline script that patches window.pageSchemas with local compilations.
 */
export function buildPageOverrideScript(compiledMap) {
	if (!compiledMap || !Object.keys(compiledMap).length) {
		return '';
	}

	const json = scriptSafeJsonForPageOverrides(compiledMap);
	return `
<script>
(function(){
	var lp = ${json};
	if (window.pageSchemas) {
		window.pageSchemas.forEach(function (p) {
			var k = p.uuid || p.name;
			if (k && Object.prototype.hasOwnProperty.call(lp, k)) {
				p.compiled = lp[k];
			}
		});
	}
})();
</script>`;
}

export const DEFAULT_DRAFT_NAME = 'CLI deploy';
const DRAFT_NAME_MAX_LENGTH = 50;
const MAX_DRAFT_NAME_ATTEMPTS = 20;

export const METADATA_FIELDS = [
	'title',
	'internalTitle',
	'name',
	'path',
	'provider',
	'condition',
	'image',
	'metaTitle',
	'metaDescription',
	'socialTitle',
	'socialDescription',
	'protected',
	'public',
];

export const PATCHABLE_FIELDS = ['body', ...METADATA_FIELDS, 'status'];

function normalizeDraftName(name) {
	return String(name ?? '')
		.trim()
		.toLowerCase();
}

function buildSuffixedDraftName(baseName, versionNumber) {
	const suffix = ` v${versionNumber}`;
	const maxBaseLength = Math.max(1, DRAFT_NAME_MAX_LENGTH - suffix.length);
	const trimmedBase = String(baseName ?? DEFAULT_DRAFT_NAME)
		.trim()
		.slice(0, maxBaseLength)
		.trimEnd();
	return `${trimmedBase}${suffix}`;
}

function getErrorCode(error) {
	return (
		error?.code ??
		error?.errors?.[0]?.code ??
		error?.body?.errors?.[0]?.code
	);
}

function isNameTakenError(error) {
	if (error?.status !== 409) return false;
	return getErrorCode(error) === 'name_taken';
}

export function isDraftPublishedError(error) {
	if (error?.status !== 409) return false;
	return getErrorCode(error) === 'draft_published';
}

export function isStaleBaseError(error) {
	if (error?.status !== 409) return false;
	return getErrorCode(error) === 'stale_base';
}

export function isDraftConflictError(error) {
	if (error?.status !== 409) return false;
	const code = getErrorCode(error);
	return code === 'conflict' || !code;
}

export function isDraftRoutesUnavailableError(error) {
	if (error?.status !== 404) return false;
	return getErrorCode(error) !== 'draft_deleted';
}

const BODY_VERSIONING_MESSAGE_PATTERN = /saved to a draft|\/drafts\//i;

function isVersioningBodyErrorEntry(entry) {
	if (!entry || entry.field !== 'body') return false;
	if (entry.subcode === 'versioning_enabled') return true;
	return (
		typeof entry.message === 'string' &&
		BODY_VERSIONING_MESSAGE_PATTERN.test(entry.message)
	);
}

export function isBodyBlockedByVersioningError(error) {
	if (error?.status !== 400) return false;
	if (isVersioningBodyErrorEntry(error)) return true;
	if (
		Array.isArray(error?.errors) &&
		error.errors.some(isVersioningBodyErrorEntry)
	) {
		return true;
	}
	if (isVersioningBodyErrorEntry(error?.body)) return true;
	if (
		Array.isArray(error?.body?.errors) &&
		error.body.errors.some(isVersioningBodyErrorEntry)
	) {
		return true;
	}
	return false;
}

/**
 * Check whether campaign versioning is enabled for an organisation.
 * Falls back to false on 403/404.
 * @param {string} organisationUuid
 * @returns {Promise<boolean>}
 */
export async function getOrganisationCampaignVersioning(organisationUuid) {
	if (!organisationUuid) {
		return false;
	}
	try {
		const response = await api({
			path: `/organisations/${organisationUuid}/campaign-versioning`,
			method: 'GET',
		});
		return response?.data?.enabled === true;
	} catch (error) {
		if (error?.status === 403 || error?.status === 404) {
			return false;
		}
		throw error;
	}
}

/**
 * Fetch all remote pages (including body) for a campaign.
 * @param {string} campaignUuid
 * @returns {Promise<Array<object>>}
 */
export async function getCampaignPages(campaignUuid) {
	const response = await api({
		path: `/campaigns/${campaignUuid}/pages?private=1&includeBody=1&limit=999`,
	});
	return Array.isArray(response?.data) ? response.data : [];
}

/**
 * Compare a local page JSON against its remote counterpart across
 * body, page metadata fields, and status.
 * @param {object | undefined} remotePage
 * @param {object} localPage
 * @returns {boolean}
 */
export function hasPageChanged(remotePage, localPage) {
	if (!remotePage) {
		return true;
	}
	for (const field of PATCHABLE_FIELDS) {
		if (localPage[field] === undefined) {
			continue;
		}
		if (!_.isEqual(remotePage[field], localPage[field])) {
			return true;
		}
	}
	return false;
}

/**
 * Return an object containing only changed metadata fields (never body or status).
 * @param {object | undefined} remotePage
 * @param {object} localPage
 * @returns {object}
 */
export function getChangedMetadata(remotePage, localPage) {
	const changed = {};
	for (const field of METADATA_FIELDS) {
		if (localPage[field] === undefined) {
			continue;
		}
		if (!remotePage || !_.isEqual(remotePage[field], localPage[field])) {
			changed[field] = localPage[field];
		}
	}
	return changed;
}

/**
 * PATCH /v3/pages/:uuid with only changed metadata fields (no body or status).
 * @param {string} uuid
 * @param {object} metadata
 */
export async function uploadPageMetadata(uuid, metadata) {
	if (!uuid) {
		throw new Error('Page JSON must include uuid to deploy');
	}
	return await api({
		path: `/pages/${uuid}?private=1`,
		method: 'PATCH',
		json: { data: metadata },
	});
}

/**
 * Fetch open drafts (and openDraft with body when available) for a page.
 * @param {string} pageUuid
 * @returns {Promise<{ drafts: Array<object>, openDraft: object | null }>}
 */
export async function getPageDrafts(pageUuid) {
	const response = await api({
		path: `/pages/${pageUuid}/drafts`,
		method: 'GET',
	});
	const data = response?.data;
	if (Array.isArray(data)) {
		return { drafts: data, openDraft: null };
	}
	return {
		drafts: Array.isArray(data?.drafts) ? data.drafts : [],
		openDraft: data?.openDraft ?? null,
	};
}

/**
 * Fetch a single page edition (including body and lockVersion).
 * @param {string} pageUuid
 * @param {string} editionUuid
 * @returns {Promise<object | undefined>}
 */
export async function getPageEdition(pageUuid, editionUuid) {
	const response = await api({
		path: `/pages/${pageUuid}/editions/${editionUuid}`,
		method: 'GET',
	});
	return response?.data;
}

/**
 * Build a default session draft name such as "CLI session 2026-12-13".
 * @param {Date} [date]
 * @returns {string}
 */
export function formatSessionDraftName(date = new Date()) {
	const isoDate = date.toISOString().slice(0, 10);
	return `CLI session ${isoDate}`;
}

/**
 * Create a new page draft via POST /v3/pages/:uuid/drafts, retrying with a
 * suffixed name (or server-suggested name) on 409 name_taken.
 * @param {string} pageUuid
 * @param {{ body: any, title?: string, draftName?: string }} options
 */
export async function createPageDraft(
	pageUuid,
	{ body, title, draftName = DEFAULT_DRAFT_NAME }
) {
	const resolvedName =
		typeof draftName === 'string' && draftName.trim()
			? draftName.trim()
			: DEFAULT_DRAFT_NAME;

	const triedNames = new Set();
	let candidateName = resolvedName;
	let suffixVersion = 2;

	for (let attempt = 0; attempt < MAX_DRAFT_NAME_ATTEMPTS; attempt++) {
		triedNames.add(normalizeDraftName(candidateName));
		try {
			const postData = {
				name: candidateName,
				body,
				...(title !== undefined ? { title } : {}),
			};
			const created = await api({
				path: `/pages/${pageUuid}/drafts`,
				method: 'POST',
				json: { data: postData },
			});
			return {
				action: 'created',
				draftName: created?.data?.name || candidateName,
				draftUuid: created?.data?.uuid,
				lockVersion: created?.data?.lockVersion,
			};
		} catch (error) {
			if (
				!isNameTakenError(error) ||
				attempt === MAX_DRAFT_NAME_ATTEMPTS - 1
			) {
				throw error;
			}

			const suggested =
				error?.body?.suggestedName ||
				error?.body?.more?.suggestedName ||
				error?.body?.data?.suggestedName;
			if (
				typeof suggested === 'string' &&
				suggested.trim() &&
				!triedNames.has(normalizeDraftName(suggested))
			) {
				candidateName = suggested.trim();
			} else {
				while (
					triedNames.has(
						normalizeDraftName(
							buildSuffixedDraftName(resolvedName, suffixVersion)
						)
					)
				) {
					suffixVersion += 1;
				}
				candidateName = buildSuffixedDraftName(
					resolvedName,
					suffixVersion
				);
				suffixVersion += 1;
			}
		}
	}
}

/**
 * Update an existing page draft via PATCH /v3/pages/:uuid/drafts/:draftUuid.
 * @param {string} pageUuid
 * @param {string} draftUuid
 * @param {{ body: any, title?: string, lockVersion?: number }} options
 */
export async function updatePageDraft(
	pageUuid,
	draftUuid,
	{ body, title, lockVersion }
) {
	const patchData = {
		body,
		...(title !== undefined ? { title } : {}),
		lockVersion,
	};

	const updated = await api({
		path: `/pages/${pageUuid}/drafts/${draftUuid}`,
		method: 'PATCH',
		json: { data: patchData },
	});

	return {
		action: 'updated',
		draftUuid: updated?.data?.uuid || draftUuid,
		draftName: updated?.data?.name,
		lockVersion: updated?.data?.lockVersion,
	};
}

/**
 * Publish an existing page draft via POST /v3/pages/:uuid/drafts/:draftUuid/publish.
 * @param {string} pageUuid
 * @param {string} draftUuid
 * @param {{ lockVersion: number, confirmStale?: boolean }} options
 */
export async function publishPageDraft(
	pageUuid,
	draftUuid,
	{ lockVersion, confirmStale = false } = {}
) {
	const postData = {
		lockVersion,
		confirmStale: Boolean(confirmStale),
	};

	return await api({
		path: `/pages/${pageUuid}/drafts/${draftUuid}/publish`,
		method: 'POST',
		json: { data: postData },
	});
}

function formatStaleBaseErrorMessage(pageLabel, draftName) {
	return `Failed to publish page "${pageLabel}" (draft "${draftName}"): another version was published after this draft was created. Re-run with --publish --confirm-stale to publish anyway.`;
}

/**
 * Save local page body to a reusable draft (creating or updating in place).
 * Skips the PATCH when the existing draft already has an identical body.
 * Retries with a suffixed name on 409 name_taken when creating a draft.
 * @param {string} pageUuid
 * @param {{ body: any, title?: string, draftName?: string }} options
 */
function findMatchingDraft(drafts, resolvedName) {
	const targetKey = normalizeDraftName(resolvedName);
	const exactMatch = drafts.find(
		(draft) => normalizeDraftName(draft?.name) === targetKey
	);
	if (exactMatch) {
		return exactMatch;
	}

	let bestSuffixed = null;
	let bestVersion = 1;
	for (const draft of drafts) {
		const normalized = normalizeDraftName(draft?.name);
		const match = normalized.match(/\sv(\d+)$/);
		if (!match) continue;
		const versionNumber = Number.parseInt(match[1], 10);
		if (!Number.isInteger(versionNumber) || versionNumber < 2) continue;
		if (
			normalized ===
				normalizeDraftName(
					buildSuffixedDraftName(resolvedName, versionNumber)
				) &&
			versionNumber > bestVersion
		) {
			bestVersion = versionNumber;
			bestSuffixed = draft;
		}
	}

	return bestSuffixed;
}

export async function savePageDraft(
	pageUuid,
	{
		body,
		title,
		draftName = DEFAULT_DRAFT_NAME,
		preloadedDrafts,
		updateOnly = false,
	}
) {
	const resolvedName =
		typeof draftName === 'string' && draftName.trim()
			? draftName.trim()
			: DEFAULT_DRAFT_NAME;

	const { drafts, openDraft } =
		preloadedDrafts ?? (await getPageDrafts(pageUuid));
	const existingDraft = findMatchingDraft(drafts, resolvedName);

	if (existingDraft) {
		let existingBody = existingDraft.body;
		let lockVersion = existingDraft.lockVersion;

		if (existingBody === undefined) {
			if (
				openDraft &&
				openDraft.uuid === existingDraft.uuid &&
				openDraft.body !== undefined
			) {
				existingBody = openDraft.body;
				if (openDraft.lockVersion !== undefined) {
					lockVersion = openDraft.lockVersion;
				}
			} else {
				const edition = await getPageEdition(
					pageUuid,
					existingDraft.uuid
				);
				existingBody = edition?.body;
				if (edition?.lockVersion !== undefined) {
					lockVersion = edition.lockVersion;
				}
			}
		}

		if (_.isEqual(existingBody, body)) {
			return {
				action: 'skipped',
				draftName: existingDraft.name || resolvedName,
				draftUuid: existingDraft.uuid,
				lockVersion,
			};
		}

		const updated = await updatePageDraft(pageUuid, existingDraft.uuid, {
			body,
			title,
			lockVersion,
		});

		return {
			action: 'updated',
			draftName: existingDraft.name || resolvedName,
			draftUuid: existingDraft.uuid,
			lockVersion: updated.lockVersion ?? lockVersion,
		};
	}

	if (updateOnly) {
		return {
			action: 'none',
			draftName: null,
			draftUuid: null,
			lockVersion: null,
		};
	}

	const created = await createPageDraft(pageUuid, {
		body,
		title,
		draftName: resolvedName,
	});
	return {
		action: created.action,
		draftName: created.draftName,
		draftUuid: created.draftUuid,
		lockVersion: created.lockVersion,
	};
}

/**
 * Deploy a page when campaign versioning is enabled:
 * - Saves body changes to a reusable draft (never live unless publish is true).
 * - When publish is true, publishes the created, updated, or matching open draft.
 * - Saves changed metadata fields via PATCH /pages/:uuid without body or status.
 * - Never sends status or calls unpublish; emits warnings for status mismatches.
 * - Falls back to classic uploadPage if draft endpoints return 404 (feature flag off).
 * @param {{ pageData: object, remotePage?: object, draftName?: string, preloadedDrafts?: object, publish?: boolean, confirmStale?: boolean }} options
 */
export async function deployVersionedPage({
	pageData,
	remotePage,
	draftName = DEFAULT_DRAFT_NAME,
	preloadedDrafts,
	publish = false,
	confirmStale = false,
}) {
	if (!pageData?.uuid) {
		throw new Error('Page JSON must include uuid to deploy');
	}

	const changedMetadata = getChangedMetadata(remotePage, pageData);
	const bodyChanged =
		pageData.body !== undefined &&
		(!remotePage || !_.isEqual(remotePage.body, pageData.body));
	const pageLabel = pageData.path || pageData.title || pageData.uuid;
	const localStatus =
		typeof pageData.status === 'string'
			? pageData.status.toUpperCase()
			: undefined;
	const remoteStatus =
		typeof remotePage?.status === 'string'
			? remotePage.status.toUpperCase()
			: undefined;
	const shouldPublishOffsitePage =
		publish &&
		localStatus === 'PUBLISHED' &&
		remoteStatus === 'DRAFT' &&
		pageData.body !== undefined;
	const shouldSyncExistingDraft =
		!bodyChanged &&
		!shouldPublishOffsitePage &&
		pageData.body !== undefined &&
		(remotePage?.hasDrafts === true || Boolean(preloadedDrafts));
	const needsDraftCheck =
		bodyChanged || shouldPublishOffsitePage || shouldSyncExistingDraft;

	const warnings = [];

	if (localStatus === 'DRAFT' && remoteStatus === 'PUBLISHED') {
		warnings.push(
			`Warning: Page "${pageLabel}" has local status DRAFT while remote is PUBLISHED. Unpublishing from the CLI is not supported with campaign versioning on; unpublish it in the Raisely editor instead.`
		);
	}

	let draftsResult = preloadedDrafts;
	if (needsDraftCheck && !draftsResult) {
		try {
			draftsResult = await getPageDrafts(pageData.uuid);
		} catch (error) {
			if (isDraftRoutesUnavailableError(error) && remotePage) {
				if (hasPageChanged(remotePage, pageData)) {
					await uploadPage(pageData);
				}
				return {
					mode: 'classic-fallback',
					metadataUpdated: false,
					draftAction: 'none',
					draftName: null,
					published: false,
					warnings: [],
				};
			}
			throw error;
		}
	}

	const metadataUpdated = Object.keys(changedMetadata).length > 0;
	if (metadataUpdated) {
		await uploadPageMetadata(pageData.uuid, changedMetadata);
	}

	let draftAction = 'none';
	let usedDraftName = null;
	let published = false;

	if (needsDraftCheck) {
		const draftResult = await savePageDraft(pageData.uuid, {
			body: pageData.body,
			title: pageData.title ?? remotePage?.title,
			draftName,
			preloadedDrafts: draftsResult,
			updateOnly: !bodyChanged && !shouldPublishOffsitePage,
		});
		draftAction = draftResult.action;
		usedDraftName = draftResult.draftName;

		if (
			publish &&
			(bodyChanged || shouldPublishOffsitePage) &&
			draftResult.draftUuid
		) {
			try {
				await publishPageDraft(pageData.uuid, draftResult.draftUuid, {
					lockVersion: draftResult.lockVersion,
					confirmStale,
				});
				published = true;
			} catch (error) {
				if (isStaleBaseError(error) && !confirmStale) {
					const staleError = new Error(
						formatStaleBaseErrorMessage(
							pageLabel,
							usedDraftName || draftName
						)
					);
					staleError.status = 409;
					staleError.code = 'stale_base';
					staleError.cause = error;
					throw staleError;
				}
				throw error;
			}
		}
	}

	if (!published && localStatus === 'PUBLISHED' && remoteStatus === 'DRAFT') {
		warnings.push(
			`Note: Page "${pageLabel}" has local status PUBLISHED while remote is DRAFT. Changes are saved to a draft; the page remains offline until published in the Raisely editor or with --publish.`
		);
	}

	return {
		mode: 'versioned',
		metadataUpdated,
		draftAction,
		draftName: usedDraftName,
		published,
		warnings,
	};
}

/**
 * PATCH /v3/pages/:uuid with updated page fields from local JSON.
 */
export async function uploadPage(pageData) {
	const { uuid, campaignUuid: _c, ...rest } = pageData;
	if (!uuid) {
		throw new Error('Page JSON must include uuid to deploy');
	}

	const data = {};
	for (const field of PATCHABLE_FIELDS) {
		if (rest[field] !== undefined) {
			data[field] = rest[field];
		}
	}

	return await api({
		path: `/pages/${uuid}?private=1`,
		method: 'PATCH',
		json: { data },
	});
}

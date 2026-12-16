import { program } from 'commander';
import chalk from 'chalk';
import _ from 'lodash';
import ora from 'ora';
import fs from 'fs';
import path from 'path';

import {
	welcome,
	log,
	br,
	error,
	informUpdate,
	informLocalDev,
} from './helpers.js';
import watch from 'node-watch';
import {
	detectLayout,
	shouldRefuseLayoutForCommand,
	getLegacyLayoutRefusalMessage,
} from './actions/layout.js';

import { getCampaign, uploadStyles } from './actions/campaigns.js';
import {
	createPageDraft,
	formatSessionDraftName,
	getCampaignPages,
	getChangedMetadata,
	getOrganisationCampaignVersioning,
	isBodyBlockedByVersioningError,
	isDraftConflictError,
	isDraftPublishedError,
	updatePageDraft,
	uploadPage,
	uploadPageMetadata,
} from './actions/pages.js';
import {
	updateComponentFile,
	updateComponentConfig,
} from './actions/components.js';
import { validateCampaignSass, validateComponent } from './actions/validate.js';
import { getToken } from './actions/auth.js';
import { loadConfig } from './config.js';

function startLoader(message, oraImpl = ora) {
	return oraImpl(message).start();
}

export function createStartSessionState({
	draftName = formatSessionDraftName(),
} = {}) {
	return {
		draftName,
		draftsByPage: new Map(),
		lastBodyByPage: new Map(),
		remotePagesByCampaign: new Map(),
		remotePagesLoadingByCampaign: new Map(),
		pendingByPage: new Map(),
	};
}

export async function resolveStartOrganisationUuid(
	config,
	{ getCampaignFn = getCampaign } = {}
) {
	if (config?.organisationUuid) {
		return config.organisationUuid;
	}
	const firstCampaignUuid = config?.campaigns?.[0];
	if (!firstCampaignUuid) {
		return null;
	}
	const campaign = await getCampaignFn({ uuid: firstCampaignUuid });
	return campaign?.data?.organisationUuid || null;
}

export async function detectStartVersioningMode(
	config,
	{
		getCampaignFn = getCampaign,
		getOrganisationCampaignVersioningFn = getOrganisationCampaignVersioning,
		logFn = log,
	} = {}
) {
	const organisationUuid = await resolveStartOrganisationUuid(config, {
		getCampaignFn,
	});
	const versioningEnabled = organisationUuid
		? await getOrganisationCampaignVersioningFn(organisationUuid)
		: false;

	if (versioningEnabled) {
		logFn(
			'Campaign versioning is ON: page edits are saved to a session draft and are not published live.',
			'yellow'
		);
	} else {
		logFn(
			'Campaign versioning is OFF: page edits overwrite the live page immediately.',
			'yellow'
		);
	}

	return versioningEnabled;
}

async function enqueuePageSave(sessionState, pageUuid, task) {
	const previous =
		sessionState.pendingByPage.get(pageUuid) || Promise.resolve();
	const current = previous.then(task, task);
	sessionState.pendingByPage.set(pageUuid, current);
	try {
		return await current;
	} finally {
		if (sessionState.pendingByPage.get(pageUuid) === current) {
			sessionState.pendingByPage.delete(pageUuid);
		}
	}
}

async function getRemotePageSnapshot(
	pageData,
	sessionState,
	getCampaignPagesFn
) {
	const campaignUuid = pageData.campaignUuid;
	let byUuid = sessionState.remotePagesByCampaign.get(campaignUuid);
	if (!byUuid) {
		if (!sessionState.remotePagesLoadingByCampaign) {
			sessionState.remotePagesLoadingByCampaign = new Map();
		}
		let inFlight =
			sessionState.remotePagesLoadingByCampaign.get(campaignUuid);
		if (!inFlight) {
			inFlight = Promise.resolve()
				.then(() => getCampaignPagesFn(campaignUuid))
				.then((remotePages) => {
					const loadedByUuid = new Map();
					for (const remotePage of remotePages) {
						if (remotePage?.uuid) {
							loadedByUuid.set(remotePage.uuid, remotePage);
						}
					}
					sessionState.remotePagesByCampaign.set(
						campaignUuid,
						loadedByUuid
					);
					return loadedByUuid;
				})
				.finally(() => {
					if (
						sessionState.remotePagesLoadingByCampaign.get(
							campaignUuid
						) === inFlight
					) {
						sessionState.remotePagesLoadingByCampaign.delete(
							campaignUuid
						);
					}
				});
			sessionState.remotePagesLoadingByCampaign.set(
				campaignUuid,
				inFlight
			);
		}
		byUuid = await inFlight;
	}
	return byUuid.get(pageData.uuid);
}

async function uploadVersionedPage(
	pageData,
	relative,
	loader,
	{
		sessionState,
		getCampaignPagesFn,
		uploadPageMetadataFn,
		createPageDraftFn,
		updatePageDraftFn,
		logFn,
		errorFn,
	}
) {
	await enqueuePageSave(sessionState, pageData.uuid, async () => {
		let remotePage;
		try {
			remotePage = await getRemotePageSnapshot(
				pageData,
				sessionState,
				getCampaignPagesFn
			);
		} catch (e) {
			errorFn(e, loader);
			return;
		}

		const changedMetadata = getChangedMetadata(remotePage, pageData);
		const title = pageData.title ?? remotePage?.title;
		const existingSessionDraft = sessionState.draftsByPage.get(
			pageData.uuid
		);
		if (!sessionState.lastBodyByPage) {
			sessionState.lastBodyByPage = new Map();
		}
		const previousBody = existingSessionDraft
			? sessionState.lastBodyByPage.get(pageData.uuid)
			: remotePage?.body;
		const bodyChanged =
			pageData.body !== undefined &&
			(previousBody === undefined ||
				!_.isEqual(previousBody, pageData.body));
		let recoveryReason = null;
		let draftSaved = false;

		if (bodyChanged) {
			let shouldCreateDraft = !existingSessionDraft;

			if (existingSessionDraft) {
				try {
					const updated = await updatePageDraftFn(
						pageData.uuid,
						existingSessionDraft.draftUuid,
						{
							body: pageData.body,
							title,
							lockVersion: existingSessionDraft.lockVersion,
						}
					);
					sessionState.draftsByPage.set(pageData.uuid, {
						draftUuid:
							updated?.draftUuid ||
							existingSessionDraft.draftUuid,
						lockVersion:
							updated?.lockVersion ??
							(typeof existingSessionDraft.lockVersion ===
							'number'
								? existingSessionDraft.lockVersion + 1
								: existingSessionDraft.lockVersion),
						name: updated?.draftName || existingSessionDraft.name,
					});
					sessionState.lastBodyByPage.set(
						pageData.uuid,
						_.cloneDeep(pageData.body)
					);
					draftSaved = true;
				} catch (err) {
					if (isDraftPublishedError(err)) {
						sessionState.draftsByPage.delete(pageData.uuid);
						sessionState.lastBodyByPage.delete(pageData.uuid);
						recoveryReason = 'published';
						shouldCreateDraft = true;
					} else if (err?.status === 404) {
						sessionState.draftsByPage.delete(pageData.uuid);
						sessionState.lastBodyByPage.delete(pageData.uuid);
						recoveryReason = 'deleted';
						shouldCreateDraft = true;
					} else if (isDraftConflictError(err)) {
						loader.fail(
							`Draft "${existingSessionDraft.name}" was modified by another editor (409 conflict). Local changes were not saved to avoid overwriting their edits.`
						);
						return;
					} else {
						errorFn(err, loader);
						return;
					}
				}
			}

			if (shouldCreateDraft) {
				try {
					const created = await createPageDraftFn(pageData.uuid, {
						body: pageData.body,
						title,
						draftName: sessionState.draftName,
					});
					sessionState.draftsByPage.set(pageData.uuid, {
						draftUuid: created?.draftUuid,
						lockVersion: created?.lockVersion ?? 1,
						name: created?.draftName || sessionState.draftName,
					});
					sessionState.lastBodyByPage.set(
						pageData.uuid,
						_.cloneDeep(pageData.body)
					);
					draftSaved = true;
				} catch (err) {
					if (err?.status === 404) {
						loader.fail(
							'Campaign versioning appears to have been turned off. Page edits were not saved live; restart `raisely start` to switch to classic mode.'
						);
						return;
					}
					errorFn(err, loader);
					return;
				}
			}
		}

		const hasChangedMetadata = Object.keys(changedMetadata).length > 0;
		if (hasChangedMetadata) {
			try {
				await uploadPageMetadataFn(pageData.uuid, changedMetadata);
				const byUuid = sessionState.remotePagesByCampaign.get(
					pageData.campaignUuid
				);
				if (byUuid) {
					byUuid.set(pageData.uuid, {
						...(remotePage || { uuid: pageData.uuid }),
						...changedMetadata,
					});
				}
			} catch (err) {
				errorFn(err, loader);
				return;
			}
		}

		const currentDraft = sessionState.draftsByPage.get(pageData.uuid);
		if (recoveryReason && currentDraft) {
			const previousName = existingSessionDraft?.name;
			const recoveryMessage =
				recoveryReason === 'published'
					? `Session draft "${previousName}" was published externally; created new draft "${currentDraft.name}".`
					: `Session draft "${previousName}" was deleted externally; created new draft "${currentDraft.name}".`;
			logFn(recoveryMessage, 'yellow');
		}

		if (draftSaved && currentDraft) {
			loader.succeed(`Saved ${relative} to draft "${currentDraft.name}"`);
		} else if (hasChangedMetadata) {
			loader.succeed(`Saved metadata for ${relative}`);
		} else {
			loader.succeed(`No changes in ${relative}`);
		}
	});
}

/**
 * Upload a single page JSON, applying the same guards as `raisely deploy`:
 * the page must have a uuid and belong to a configured campaign.
 */
async function uploadChangedPage(
	filenameRaw,
	relative,
	{
		config,
		versioningEnabled = false,
		sessionState,
		fsModule,
		uploadPageFn,
		uploadPageMetadataFn,
		getCampaignPagesFn,
		createPageDraftFn,
		updatePageDraftFn,
		oraFn,
		logFn,
		errorFn,
	}
) {
	const loader = startLoader(`Saving ${relative}`, oraFn);

	let pageData;
	try {
		pageData = JSON.parse(fsModule.readFileSync(filenameRaw, 'utf8'));
	} catch (e) {
		loader.fail(`${relative} is not valid JSON, skipping upload`);
		return;
	}

	if (!pageData.uuid) {
		loader.fail(`${relative} has no uuid, skipping upload`);
		return;
	}

	const campaigns = config?.campaigns ?? [];
	if (!pageData.campaignUuid || !campaigns.includes(pageData.campaignUuid)) {
		loader.fail(
			`${relative} does not belong to a configured campaign, skipping upload`
		);
		return;
	}

	if (versioningEnabled) {
		return await uploadVersionedPage(pageData, relative, loader, {
			sessionState: sessionState || createStartSessionState(),
			getCampaignPagesFn,
			uploadPageMetadataFn,
			createPageDraftFn,
			updatePageDraftFn,
			logFn,
			errorFn,
		});
	}

	try {
		await uploadPageFn(pageData);
		loader.succeed();
	} catch (e) {
		if (isBodyBlockedByVersioningError(e)) {
			loader.fail(
				'Campaign versioning appears to have been turned on. Restart `raisely start` to save page edits to a draft.'
			);
			return;
		}
		errorFn(e, loader);
	}
}

export async function handleCampaignChange(
	filenameRaw,
	{
		campaignsDir,
		token,
		config,
		versioningEnabled = false,
		sessionState,
		fsModule = fs,
		uploadStylesFn = uploadStyles,
		uploadPageFn = uploadPage,
		uploadPageMetadataFn = uploadPageMetadata,
		getCampaignPagesFn = getCampaignPages,
		createPageDraftFn = createPageDraft,
		updatePageDraftFn = updatePageDraft,
		validateCampaignSassFn = validateCampaignSass,
		oraFn = ora,
		logFn = log,
		errorFn = error,
	} = {}
) {
	const relative = path.relative(campaignsDir, filenameRaw);
	const parts = relative.split(path.sep);
	if (parts.length < 3) return;
	const campaignPath = parts[0];

	if (parts[1] === 'pages' && relative.endsWith('.json')) {
		return await uploadChangedPage(filenameRaw, relative, {
			config,
			versioningEnabled,
			sessionState,
			fsModule,
			uploadPageFn,
			uploadPageMetadataFn,
			getCampaignPagesFn,
			createPageDraftFn,
			updatePageDraftFn,
			oraFn,
			logFn,
			errorFn,
		});
	}

	// Anything else under a campaign other than stylesheets is not uploaded
	if (parts[1] !== 'stylesheets') return;
	const loader = startLoader(`Saving ${relative}`, oraFn);
	const validation = await validateCampaignSassFn({
		campaign: campaignPath,
		token,
	});
	if (!validation.ok) {
		loader.fail(validation.error);
		return;
	}
	await uploadStylesFn(campaignPath);
	loader.succeed();
}

export async function handleComponentChange(
	filenameRaw,
	{
		componentsDir,
		config,
		fsModule = fs,
		pathModule = path,
		updateComponentFileFn = updateComponentFile,
		updateComponentConfigFn = updateComponentConfig,
		validateComponentFn = validateComponent,
		oraFn = ora,
		errorFn = error,
	} = {}
) {
	const filename = pathModule.relative(componentsDir, filenameRaw);
	const componentName = filename.split(pathModule.sep)[0];
	if (!componentName) return;
	const loader = startLoader(`Saving ${filename}`, oraFn);
	const validation = await validateComponentFn({ name: componentName });
	if (!validation.ok) {
		loader.fail(validation.error);
		return;
	}

	try {
		if (filename.includes('.json')) {
			await updateComponentConfigFn(
				{
					filename,
					file: fsModule.readFileSync(
						pathModule.join(
							componentsDir,
							filename.replace('.json', '.js')
						),
						'utf8'
					),
					config: JSON.parse(
						fsModule.readFileSync(
							pathModule.join(componentsDir, filename),
							'utf8'
						)
					),
				},
				config
			);
		} else {
			await updateComponentFileFn(
				{
					filename,
					file: fsModule.readFileSync(
						pathModule.join(componentsDir, filename),
						'utf8'
					),
					config: JSON.parse(
						fsModule.readFileSync(
							pathModule.join(
								componentsDir,
								filename.replace('.js', '.json')
							),
							'utf8'
						)
					),
				},
				config
			);
		}
	} catch (e) {
		return errorFn(e, loader);
	}

	loader.succeed();
}

export function registerStartWatchers(
	{
		campaignsDir,
		componentsDir,
		config,
		versioningEnabled = false,
		sessionState = createStartSessionState(),
		watchFn = watch,
	} = {},
	dependencies = {}
) {
	const campaignWatcher = watchFn(
		campaignsDir,
		{ encoding: 'utf8', recursive: true },
		async (eventType, filenameRaw) => {
			await handleCampaignChange(filenameRaw, {
				campaignsDir,
				token: config.token,
				config,
				versioningEnabled,
				sessionState,
				fsModule: dependencies.fsModule,
				uploadStylesFn: dependencies.uploadStylesFn,
				uploadPageFn: dependencies.uploadPageFn,
				uploadPageMetadataFn: dependencies.uploadPageMetadataFn,
				getCampaignPagesFn: dependencies.getCampaignPagesFn,
				createPageDraftFn: dependencies.createPageDraftFn,
				updatePageDraftFn: dependencies.updatePageDraftFn,
				validateCampaignSassFn: dependencies.validateCampaignSassFn,
				oraFn: dependencies.oraFn,
				logFn: dependencies.logFn,
				errorFn: dependencies.errorFn,
			});
		}
	);

	const componentWatcher = watchFn(
		componentsDir,
		{ encoding: 'utf8', recursive: true },
		async (eventType, filenameRaw) => {
			await handleComponentChange(filenameRaw, {
				componentsDir,
				config,
				fsModule: dependencies.fsModule,
				pathModule: dependencies.pathModule,
				updateComponentFileFn: dependencies.updateComponentFileFn,
				updateComponentConfigFn: dependencies.updateComponentConfigFn,
				validateComponentFn: dependencies.validateComponentFn,
				oraFn: dependencies.oraFn,
				errorFn: dependencies.errorFn,
			});
		}
	);

	return { campaignWatcher, componentWatcher };
}

export default async function start() {
	const layout = detectLayout(process.cwd());
	if (shouldRefuseLayoutForCommand('start', layout)) {
		br();
		log(getLegacyLayoutRefusalMessage('start', layout), 'red');
		process.exitCode = 1;
		return;
	}

	welcome();

	// load config
	const config = await loadConfig();
	// Load token, which will prompt a login if the token is expired
	config.token = await getToken(program, config, true);

	await informUpdate();
	if (!(await informLocalDev(config))) return;

	let versioningEnabled = false;
	try {
		versioningEnabled = await detectStartVersioningMode(config);
	} catch (e) {
		error(e);
		process.exitCode = 1;
		return;
	}

	log(`Watching and uploading changes in this directory`, 'white');
	br();
	console.log(`    ${chalk.inverse(`${process.cwd()}`)}`);
	br();
	if (config.apiUrl) {
		br();
		console.log(`Using custom API: ${chalk.inverse(config.apiUrl)}`);
		br();
	}
	log(`Use CTRL + C to stop`, 'white');

	// watch folders
	const campaignsDir = path.join(process.cwd(), 'campaigns');
	const componentsDir = path.join(process.cwd(), 'components');
	const sessionState = createStartSessionState();
	registerStartWatchers({
		campaignsDir,
		componentsDir,
		config,
		versioningEnabled,
		sessionState,
	});
}

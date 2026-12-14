import { program } from 'commander';
import chalk from 'chalk';
import inquirer from 'inquirer';
import ora from 'ora';
import fs from 'fs';
import path from 'path';
import pLimit from 'p-limit';
import glob from 'glob-promise';

import { welcome, log, br, informUpdate } from './helpers.js';
import { uploadStyles, getCampaign } from './actions/campaigns.js';
import {
	detectLayout,
	shouldRefuseLayoutForCommand,
	getLegacyLayoutRefusalMessage,
} from './actions/layout.js';
import { updateComponentFile } from './actions/components.js';
import {
	DEFAULT_DRAFT_NAME,
	uploadPage,
	deployVersionedPage,
	getCampaignPages,
	getOrganisationCampaignVersioning,
	getPageDrafts,
	hasPageChanged,
	isDraftRoutesUnavailableError,
} from './actions/pages.js';
import { loadConfig } from './config.js';
import { getToken } from './actions/auth.js';
import { validateCampaignSass, validateComponent } from './actions/validate.js';

function formatValidationErrors(errors) {
	return errors.map(({ context, error }) => `${context}: ${error}`);
}

function formatDeployFailureSummary(componentFailureCount, pageFailureCount) {
	const parts = [];
	if (componentFailureCount > 0) {
		parts.push(
			`${componentFailureCount} ${componentFailureCount === 1 ? 'component' : 'components'}`
		);
	}
	if (pageFailureCount > 0) {
		parts.push(
			`${pageFailureCount} ${pageFailureCount === 1 ? 'page' : 'pages'}`
		);
	}
	return `Deploy failed: ${parts.join(' and ')} failed to upload.`;
}

function formatDraftNamesLabel(draftNames, fallbackName) {
	const unique = [...new Set(draftNames.filter(Boolean))];
	if (unique.length === 0) {
		return `draft "${fallbackName}"`;
	}
	if (unique.length === 1) {
		return `draft "${unique[0]}"`;
	}
	return `drafts ${unique.map((name) => `"${name}"`).join(', ')}`;
}

function normalizeValidationResult(result, fallbackError) {
	if (
		result &&
		typeof result === 'object' &&
		typeof result.ok === 'boolean'
	) {
		return {
			ok: result.ok,
			error:
				typeof result.error === 'string' && result.error.trim()
					? result.error
					: fallbackError,
		};
	}

	return {
		ok: false,
		error: fallbackError,
	};
}

function toErrorMessage(error, fallback) {
	if (typeof error === 'string' && error.trim()) return error.trim();
	if (error instanceof Error && error.message.trim())
		return error.message.trim();
	if (error && typeof error.message === 'string' && error.message.trim()) {
		return error.message.trim();
	}
	return fallback;
}

function getComponentNames() {
	const componentsDir = path.join(process.cwd(), 'components');
	if (!fs.existsSync(componentsDir)) {
		return [];
	}

	return fs
		.readdirSync(componentsDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name);
}

async function runPreflightValidation({ config }) {
	const validationLimit = pLimit(4);
	const loader = ora('Validating campaigns and components').start();
	let campaigns = [];
	try {
		campaigns = await Promise.all(
			config.campaigns.map(async (campaignUuid) => {
				const campaign = await getCampaign({ uuid: campaignUuid });
				return {
					uuid: campaign.data.uuid,
					path: campaign.data.path,
				};
			})
		);
	} catch (error) {
		loader.fail('Deploy validation failed');
		log(
			`Campaign lookup failed: ${toErrorMessage(
				error,
				'Could not load campaign metadata for validation.'
			)}`,
			'red'
		);
		return false;
	}
	const componentNames = getComponentNames();

	const validationTasks = [
		...campaigns.map((campaign) =>
			validationLimit(async () => {
				const rawResult = await validateCampaignSass({
					campaign,
					token: config.token,
				});
				const result = normalizeValidationResult(
					rawResult,
					'SASS validator returned an invalid response.'
				);
				return {
					ok: result.ok,
					context: `Campaign ${campaign.path}`,
					error: result.error,
				};
			})
		),
		...componentNames.map((name) =>
			validationLimit(async () => {
				const rawResult = await validateComponent({ name });
				const result = normalizeValidationResult(
					rawResult,
					'Component validator returned an invalid response.'
				);
				return {
					ok: result.ok,
					context: `Component ${name}`,
					error: result.error,
				};
			})
		),
	];

	const results = await Promise.all(validationTasks);
	const failed = results.filter((result) => !result.ok);

	if (failed.length > 0) {
		loader.fail('Deploy validation failed');
		formatValidationErrors(failed).forEach((message) => {
			log(message, 'red');
		});
		return false;
	}

	loader.succeed('Validation passed');
	return true;
}

export default async function deploy(options = {}) {
	if (options.confirmStale && !options.publish) {
		log(
			'Error: --confirm-stale can only be used together with --publish.',
			'red'
		);
		process.exitCode = 1;
		return;
	}

	const cwd = process.cwd();
	const layout = detectLayout(cwd);
	if (shouldRefuseLayoutForCommand('deploy', layout)) {
		br();
		log(getLegacyLayoutRefusalMessage('deploy', layout), 'red');
		process.exitCode = 1;
		return;
	}

	// load config
	let config = await loadConfig();
	config.token = await getToken(program, config);

	welcome();
	log(`You are about to deploy your local directly to Raisely`, 'white');
	br();
	console.log(`    ${chalk.inverse(`${cwd}`)}`);
	br();
	if (config.apiUrl) {
		br();
		console.log(`Using custom API: ${chalk.inverse(config.apiUrl)}`);
		br();
	}
	log(
		`You are about to upload styles, components, and pages to your campaign.`,
		'white'
	);
	br();

	if (!config.cli && !options.force) {
		const response = await inquirer.prompt([
			{
				type: 'confirm',
				name: 'confirm',
				message:
					'With campaign versioning on, page edits save to a draft unless --publish is passed; with it off, they overwrite live immediately with no version history. Are you sure you want to continue?',
			},
		]);

		if (!response.confirm) {
			br();
			return log('Deploy aborted', 'red');
		}
	}

	if (options.validate !== false) {
		const validationPassed = await runPreflightValidation({ config });
		if (!validationPassed) {
			br();
			process.exitCode = 1;
			return;
		}
	} else {
		log('Skipping validation due to --no-validate flag.', 'yellow');
	}

	// upload campaign stylesheets
	const campaignsByUuid = new Map();
	for (const campaignUuid of config.campaigns) {
		const loader = ora(`Uploading styles for ${campaignUuid}`).start();

		const campaign = await getCampaign({ uuid: campaignUuid });
		if (campaign?.data) {
			campaignsByUuid.set(campaignUuid, campaign.data);
		}

		try {
			await uploadStyles(campaign.data.path);
		} catch (e) {
			loader.fail(`Failed to upload styles for ${campaignUuid}`);
			br();
			console.error(e);
			process.exitCode = 1;
			return;
		}

		loader.succeed();
	}

	// upload custom components
	const limit = pLimit(5);
	const components = [];

	const componentsDir = path.join(cwd, 'components');
	if (fs.existsSync(componentsDir)) {
		for (const file of fs.readdirSync(componentsDir)) {
			if (!fs.statSync(path.join(componentsDir, file)).isDirectory())
				continue;
			const data = {
				file: fs.readFileSync(
					path.join(componentsDir, file, `${file}.js`),
					'utf8'
				),
				config: JSON.parse(
					fs.readFileSync(
						path.join(componentsDir, file, `${file}.json`),
						'utf8'
					)
				),
			};

			components.push(
				limit(() => updateComponentFile(data, { skipUnchanged: true }))
			);
		}
	}

	// Start loading all the components
	const loader = ora(`Uploading components`).start();
	const deployResult = await Promise.allSettled(components);

	const rejected = deployResult
		.filter((result) => result.status === 'rejected')
		.map((result) => result.reason);
	const skippedComponents = deployResult.filter(
		(result) =>
			result.status === 'fulfilled' && result.value?.skipped === true
	).length;
	const uploadedComponents =
		deployResult.length - rejected.length - skippedComponents;

	if (rejected.length > 0) {
		loader.warn('The following errors occured while uploading components:');
		rejected.forEach((error) => {
			log(error, 'red');
		});
	} else if (skippedComponents > 0 && uploadedComponents === 0) {
		loader.succeed(
			`Components up to date (${skippedComponents} unchanged skipped)`
		);
	} else if (skippedComponents > 0) {
		loader.succeed(
			`Uploaded ${uploadedComponents} component(s) (${skippedComponents} unchanged skipped)`
		);
	} else {
		loader.succeed();
	}

	// upload pages
	const pageFiles = await glob('campaigns/*/pages/**/*.json', {
		cwd,
	});

	const localPages = [];
	for (const file of pageFiles) {
		const fullPath = path.join(cwd, file);
		const pageData = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
		if (!pageData.uuid) {
			continue;
		}
		if (
			!pageData.campaignUuid ||
			!config.campaigns.includes(pageData.campaignUuid)
		) {
			continue;
		}
		localPages.push(pageData);
	}

	const requestedDraftName =
		typeof options.draftName === 'string' && options.draftName.trim()
			? options.draftName.trim()
			: null;
	const effectiveDraftName = requestedDraftName || DEFAULT_DRAFT_NAME;

	const versioningByOrg = new Map();
	if (localPages.length > 0 || requestedDraftName || options.publish) {
		const relevantCampaignUuids =
			localPages.length > 0
				? [...new Set(localPages.map((page) => page.campaignUuid))]
				: config.campaigns;
		const orgUuids = [
			...new Set(
				relevantCampaignUuids
					.map(
						(campaignUuid) =>
							campaignsByUuid.get(campaignUuid)
								?.organisationUuid || config.organisationUuid
					)
					.filter(Boolean)
			),
		];

		if (orgUuids.length > 0) {
			try {
				await Promise.all(
					orgUuids.map(async (orgUuid) => {
						const enabled =
							await getOrganisationCampaignVersioning(orgUuid);
						versioningByOrg.set(orgUuid, enabled);
					})
				);
			} catch (e) {
				br();
				log(
					toErrorMessage(
						e,
						'Could not check organisation campaign versioning setting.'
					),
					'red'
				);
				process.exitCode = 1;
				return;
			}
		}
	}

	const hasAnyVersioningOrg = [...versioningByOrg.values()].some(Boolean);
	if (requestedDraftName && !hasAnyVersioningOrg) {
		log(
			`Notice: --draft-name "${requestedDraftName}" is ignored because campaign versioning is off and page saves go live directly.`,
			'yellow'
		);
	}
	if (options.publish && !hasAnyVersioningOrg) {
		log(
			'Notice: --publish is not needed because campaign versioning is off and page saves already go live immediately.',
			'yellow'
		);
	}

	let pageRejected = [];
	if (localPages.length > 0) {
		const pageLoader = ora(`Uploading pages`).start();
		const remotePagesByCampaign = new Map();

		const campaignUuidsToFetch = [
			...new Set(
				localPages
					.filter((page) => {
						if (!options.allPages) return true;
						const orgUuid =
							campaignsByUuid.get(page.campaignUuid)
								?.organisationUuid || config.organisationUuid;
						return Boolean(
							orgUuid && versioningByOrg.get(orgUuid) === true
						);
					})
					.map((page) => page.campaignUuid)
			),
		];

		if (campaignUuidsToFetch.length > 0) {
			try {
				await Promise.all(
					campaignUuidsToFetch.map(async (campaignUuid) => {
						const remotePages =
							await getCampaignPages(campaignUuid);
						const byUuid = new Map();
						for (const remotePage of remotePages) {
							if (remotePage?.uuid) {
								byUuid.set(remotePage.uuid, remotePage);
							}
						}
						remotePagesByCampaign.set(campaignUuid, byUuid);
					})
				);
			} catch (e) {
				pageLoader.fail('Failed to fetch remote pages');
				br();
				log(
					toErrorMessage(
						e,
						'Could not fetch remote pages for comparison.'
					),
					'red'
				);
				process.exitCode = 1;
				return;
			}
		}

		const pagesToDeploy = [];
		let skippedPages = 0;
		for (const pageData of localPages) {
			const remotePage = remotePagesByCampaign
				.get(pageData.campaignUuid)
				?.get(pageData.uuid);
			const orgUuid =
				campaignsByUuid.get(pageData.campaignUuid)?.organisationUuid ||
				config.organisationUuid;
			const changedVsLive = hasPageChanged(remotePage, pageData);
			const mayHaveStaleDraft =
				Boolean(orgUuid && versioningByOrg.get(orgUuid) === true) &&
				pageData.body !== undefined &&
				remotePage?.hasDrafts === true;
			if (!options.allPages && !changedVsLive && !mayHaveStaleDraft) {
				skippedPages += 1;
				continue;
			}

			pagesToDeploy.push({
				pageData,
				remotePage,
				orgUuid,
				changedVsLive,
			});
		}

		const preloadedDraftsByPage = new Map();
		const versionedOrgSamplePage = new Map();
		for (const entry of pagesToDeploy) {
			const { orgUuid, remotePage } = entry;
			if (!orgUuid || versioningByOrg.get(orgUuid) !== true) {
				continue;
			}
			if (!remotePage) {
				continue;
			}
			if (!versionedOrgSamplePage.has(orgUuid)) {
				versionedOrgSamplePage.set(orgUuid, entry);
			}
		}

		if (versionedOrgSamplePage.size > 0) {
			try {
				await Promise.all(
					[...versionedOrgSamplePage.entries()].map(
						async ([orgUuid, { pageData }]) => {
							try {
								const draftsResult = await getPageDrafts(
									pageData.uuid
								);
								preloadedDraftsByPage.set(
									pageData.uuid,
									draftsResult
								);
							} catch (error) {
								if (isDraftRoutesUnavailableError(error)) {
									versioningByOrg.set(orgUuid, false);
									return;
								}
								throw error;
							}
						}
					)
				);
			} catch (e) {
				pageLoader.fail('Failed to check page draft availability');
				br();
				log(
					toErrorMessage(
						e,
						'Could not check page draft endpoints.'
					),
					'red'
				);
				process.exitCode = 1;
				return;
			}
		}

		const pageTasks = [];
		for (const {
			pageData,
			remotePage,
			orgUuid,
			changedVsLive,
		} of pagesToDeploy) {
			pageTasks.push(
				limit(async () => {
					if (orgUuid && versioningByOrg.get(orgUuid) === true) {
						const result = await deployVersionedPage({
							pageData,
							remotePage,
							draftName: effectiveDraftName,
							publish: Boolean(options.publish),
							confirmStale: Boolean(options.confirmStale),
							...(preloadedDraftsByPage.has(pageData.uuid)
								? {
										preloadedDrafts:
											preloadedDraftsByPage.get(
												pageData.uuid
											),
									}
								: {}),
						});
						if (result.mode === 'classic-fallback') {
							versioningByOrg.set(orgUuid, false);
						}
						return result;
					}
					if (!options.allPages && !changedVsLive) {
						return {
							mode: 'classic-skipped',
							metadataUpdated: false,
							draftAction: 'none',
							draftName: null,
							warnings: [],
						};
					}
					await uploadPage(pageData);
					return {
						mode: 'classic',
						metadataUpdated: false,
						draftAction: 'none',
						draftName: null,
						warnings: [],
					};
				})
			);
		}

		const pageResults = await Promise.allSettled(pageTasks);

		pageRejected = pageResults
			.filter((result) => result.status === 'rejected')
			.map((result) => result.reason);
		const fulfilledResults = pageResults
			.filter((result) => result.status === 'fulfilled')
			.map((result) => result.value);

		const versionedResults = fulfilledResults.filter(
			(result) => result?.mode === 'versioned'
		);
		const classicResults = fulfilledResults.filter(
			(result) =>
				result?.mode === 'classic' ||
				result?.mode === 'classic-fallback'
		);
		const classicSkippedPages = fulfilledResults.filter(
			(result) => result?.mode === 'classic-skipped'
		).length;
		const usedVersioning =
			versionedResults.length > 0 ||
			(pageResults.length === 0 && hasAnyVersioningOrg);
		const fellBackToClassicOnly =
			hasAnyVersioningOrg &&
			versionedResults.length === 0 &&
			classicResults.length > 0;

		if (pageRejected.length > 0) {
			pageLoader.warn(
				'The following errors occured while uploading pages:'
			);
			pageRejected.forEach((err) => {
				log(toErrorMessage(err, String(err)), 'red');
			});
		} else if (usedVersioning) {
			const publishedPages = versionedResults.filter(
				(result) => result.published === true
			).length;
			const draftSavedResults = versionedResults.filter(
				(result) =>
					!result.published &&
					(result.draftAction === 'created' ||
						result.draftAction === 'updated')
			);
			const draftSavedPages = draftSavedResults.length;
			const savedDraftNames = draftSavedResults.map(
				(result) => result.draftName
			);
			const metadataOnlyPages = versionedResults.filter(
				(result) =>
					result.metadataUpdated &&
					!result.published &&
					result.draftAction !== 'created' &&
					result.draftAction !== 'updated'
			).length;
			const statusOnlyPages = versionedResults.filter(
				(result) =>
					!result.metadataUpdated &&
					!result.published &&
					result.draftAction === 'none' &&
					(result.warnings?.length || 0) > 0
			).length;
			const versionedSkippedPages = versionedResults.filter(
				(result) =>
					!result.metadataUpdated &&
					!result.published &&
					(result.draftAction === 'skipped' ||
						(result.draftAction === 'none' &&
							!(result.warnings?.length > 0)))
			).length;
			const totalSkippedPages =
				skippedPages + versionedSkippedPages + classicSkippedPages;
			const pageWarnings = versionedResults.flatMap(
				(result) => result.warnings || []
			);
			const statusSuffix =
				statusOnlyPages > 0
					? `, ${statusOnlyPages} status warning(s)`
					: '';

			if (publishedPages > 0) {
				const metaSuffix =
					metadataOnlyPages > 0
						? `, ${metadataOnlyPages} metadata-only updated`
						: '';
				pageLoader.succeed(
					`Published ${publishedPages} page(s)${metaSuffix}${statusSuffix} (${totalSkippedPages} skipped)`
				);
			} else if (draftSavedPages > 0) {
				const draftLabel = formatDraftNamesLabel(
					savedDraftNames,
					effectiveDraftName
				);
				const metaSuffix =
					metadataOnlyPages > 0
						? `, ${metadataOnlyPages} metadata-only updated`
						: '';
				pageLoader.succeed(
					`Saved ${draftSavedPages} page(s) to ${draftLabel}${metaSuffix}${statusSuffix} (${totalSkippedPages} skipped)`
				);
			} else if (metadataOnlyPages > 0) {
				pageLoader.succeed(
					`Updated metadata for ${metadataOnlyPages} page(s)${statusSuffix} (${
						options.publish
							? '0 published'
							: `0 saved to draft "${effectiveDraftName}"`
					}, ${totalSkippedPages} skipped)`
				);
			} else if (statusOnlyPages > 0) {
				pageLoader.succeed(
					`No page changes saved (${statusOnlyPages} status warning(s), ${
						options.publish
							? '0 published'
							: `0 saved to draft "${effectiveDraftName}"`
					}, ${totalSkippedPages} skipped)`
				);
			} else {
				pageLoader.succeed(
					`Pages up to date (${
						options.publish
							? '0 published'
							: `0 saved to draft "${effectiveDraftName}"`
					}, ${totalSkippedPages} skipped)`
				);
			}

			pageWarnings.forEach((warning) => {
				log(warning, 'yellow');
			});
			if (!options.publish) {
				log(
					'Live pages were not updated. Publish your draft in the Raisely editor or run with --publish.',
					'yellow'
				);
			}
		} else {
			const uploadedPages = classicResults.length;
			const totalClassicSkippedPages = skippedPages + classicSkippedPages;
			if (totalClassicSkippedPages > 0 && uploadedPages === 0) {
				pageLoader.succeed(
					`Pages up to date (0 uploaded, ${totalClassicSkippedPages} unchanged skipped)`
				);
			} else if (totalClassicSkippedPages > 0) {
				pageLoader.succeed(
					`Uploaded ${uploadedPages} page(s) (${totalClassicSkippedPages} unchanged skipped)`
				);
			} else {
				pageLoader.succeed(
					`Uploaded ${uploadedPages} page(s) (0 unchanged skipped)`
				);
			}

			if (fellBackToClassicOnly && requestedDraftName) {
				log(
					`Notice: --draft-name "${requestedDraftName}" is ignored because campaign versioning is off and page saves go live directly.`,
					'yellow'
				);
			}
			if (fellBackToClassicOnly && options.publish) {
				log(
					'Notice: --publish is not needed because campaign versioning is off and page saves already go live immediately.',
					'yellow'
				);
			}
		}
	}

	if (rejected.length > 0 || pageRejected.length > 0) {
		br();
		log(
			formatDeployFailureSummary(rejected.length, pageRejected.length),
			'red'
		);
		process.exitCode = 1;
		return;
	}

	await informUpdate();
	br();
	log(`All done!`, 'green');
}

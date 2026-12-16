import { describe, test, expect } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const binPath = path.join(repoRoot, 'bin', 'raisely.js');

function runHelp(subcommand) {
	return execFileSync(process.execPath, [binPath, subcommand, '--help'], {
		cwd: repoRoot,
		encoding: 'utf8',
	});
}

describe('CLI help text and README campaign versioning docs', () => {
	test('raisely deploy --help documents versioning flags, both modes, stale_base, and exit codes', () => {
		const output = runHelp('deploy');

		expect(output).toContain('--publish');
		expect(output).toContain('--confirm-stale');
		expect(output).toContain('--draft-name <name>');
		expect(output).toContain('--all-pages');
		expect(output).toMatch(/Campaign versioning modes:/i);
		expect(output).toMatch(/reusable draft/i);
		expect(output).toMatch(/stale_base/i);
		expect(output).toMatch(/DRAFT/i);
		expect(output).toMatch(/overwrite live immediately with no version history/i);
		expect(output).toMatch(/Exits 0 on full success, or 1/i);
	});

	test('raisely start --help documents pages and both campaign versioning modes', () => {
		const output = runHelp('start');

		expect(output).toMatch(/styles, components, and pages/i);
		expect(output).toMatch(/per-session draft/i);
		expect(output).toMatch(/overwrite the live page immediately with no version history/i);
	});

	test('raisely local --help notes local JSON previews and that remote web drafts are not proxied', () => {
		const output = runHelp('local');

		expect(output).toMatch(/page JSON overrides/i);
		expect(output).toMatch(/regardless of campaign versioning state/i);
		expect(output).toMatch(/Remote web drafts are not proxied/i);
	});

	test('README.md documents campaign versioning flags, both modes, and removes outdated always-overwrite claims', () => {
		const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

		expect(readme).toContain('--publish');
		expect(readme).toContain('--confirm-stale');
		expect(readme).toContain('--draft-name <name>');
		expect(readme).toContain('--all-pages');
		expect(readme).toMatch(/Campaign versioning ON/i);
		expect(readme).toMatch(/Campaign versioning OFF/i);
		expect(readme).toMatch(/stale_base/i);
		expect(readme).toMatch(/per-session draft/i);
		expect(readme).toMatch(/Remote web drafts are not proxied/i);
		expect(readme).toMatch(/Exits `1`/i);
		expect(readme).not.toMatch(
			/overwriting the styles, components, and pages on the destination campaign/i
		);
	});
});

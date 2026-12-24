// Test-worker HOME sandbox — closes the real-user-data write leak for the
// whole suite, including mutation runs.
//
// Why per-test-file `INTERLINKED_HOME` redirects are not enough (measured
// 2026-08-10): `globalCorpusPath()` is `INTERLINKED_HOME ?? homedir()`. A
// Stryker mutant that deletes the `??` left arm routes every corpus write to
// the REAL `~/.interlinked/findings-corpus.jsonl` while the redirected test
// passes — 1443 fixture rows (32% of the user's cross-repo corpus) accumulated
// this way, fingerprinted by `stryker_was_here` markers the mutants injected
// into fixture strings. Cooperative env seams break BY DESIGN under mutation;
// the defense must sit below the code being mutated.
//
// `os.homedir()` reads `$HOME` (libuv `uv_os_homedir`) per call, so pointing
// HOME at a per-worker tmp dir makes homedir() itself resolve into the
// sandbox. Subprocesses spawned by integration tests inherit the env, so they
// are covered too.
//
// Each sandbox is deleted when its test file ends. The OS does not reclaim them
// reliably: 434,498 uncleaned sandboxes held 68 GB (npm downloads, compile
// caches, fixtures) in ten weeks, measured 2026-12-24.
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** A large sandbox can take longer to delete than the 30-second hook limit, and that must not fail the tests. */
const CLEANUP_LIMIT_MS = 120_000;

function makeFoldersWritable(folder: string): void {
	chmodSync(folder, 0o700);
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		if (entry.isDirectory()) makeFoldersWritable(join(folder, entry.name));
	}
}

/** Never throws: a failed cleanup must not fail the tests. */
function removeSandbox(sandbox: string): void {
	const remove = () => rmSync(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
	try {
		remove();
	} catch {
		// Fixtures leave read-only folders, and rmSync cannot empty those.
		try {
			makeFoldersWritable(sandbox);
			remove();
		} catch {
			// A child process can still write here.
		}
	}
}

// Isolate cross-process test leases from the live harness and sibling test files.
// A short root also keeps Unix socket fixtures below the macOS path limit.
const sandboxTmp = mkdtempSync("/tmp/il-");
process.env.TMPDIR = sandboxTmp;
const sandboxHome = mkdtempSync(join(tmpdir(), "interlinked-test-home-"));

// Delete only the folder that this process made: a sweep of /tmp cannot tell a
// paused run from a dead one. Vitest stops its workers with a signal or
// terminate(), so an exit handler is not reliable there. This afterAll runs after
// the afterAll hooks of the test file, but before a cleanup function that the test
// file returns from beforeAll. A file whose tests are all skipped keeps its
// sandbox, because vitest then runs no hooks.
// Import afterAll: vitest.stryker.config.ts does not set `globals`, so a check of
// globalThis would leave every mutation run uncleaned.
try {
	afterAll(() => removeSandbox(sandboxTmp), CLEANUP_LIMIT_MS);
} catch {
	// afterAll throws outside a vitest worker (a child process can load this file directly).
	process.once("exit", () => removeSandbox(sandboxTmp));
}

process.env.INTERLINKED_TEST_PROJECT_ROOT = process.cwd();
process.env.HOME = sandboxHome;
process.env.USERPROFILE = sandboxHome; // win32 homedir() source
// Deliberately NOT set: INTERLINKED_HOME. It is not a fake-home knob — it
// relocates the ENTIRE .interlinked data dir (config-paths.ts getConfigDir:
// INTERLINKED_HOME > {cwd}/.interlinked), so setting it suite-wide collapses
// every per-test-cwd activity/collection log into one shared dir and breaks
// cwd-scoped tests (218 failures when tried, 2026-08-10). Deleting it instead
// keeps the suite deterministic against ambient shell exports; tests that
// exercise the override set and restore it themselves.
delete process.env.INTERLINKED_HOME;

// Fixture checks must not append rows to the enclosing push's ledger or inherit
// its correlation. This setup runs only in test workers; the outer supervisor
// retains its telemetry, and individual tests can still set explicit overrides.
delete process.env.INTERLINKED_STAGE;
delete process.env.INTERLINKED_STAGES_LEDGER;
delete process.env.INTERLINKED_VERIFICATION_TRACE;
delete process.env.INTERLINKED_VERIFICATION_OWNER;

/** Exported for the regression pin; also handy for tests that want to assert
 *  against the sandbox root explicitly. */
export const TEST_SANDBOX_HOME = sandboxHome;

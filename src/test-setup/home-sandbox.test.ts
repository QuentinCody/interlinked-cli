// Regression pin for the suite-wide HOME sandbox (real-user-data leak class,
// found 2026-08-10: Stryker mutants of `INTERLINKED_HOME ?? homedir()` routed
// corpus writes into the REAL ~/.interlinked — 1443 fixture rows). The sandbox
// must (a) be active in every worker, (b) capture os.homedir() itself so
// mutated production fallbacks still land in the sandbox, and (c) stay wired
// in BOTH vitest configs, or mutation runs silently lose the protection. It must
// also (d) delete itself: uncleaned sandboxes reached 68 GB in ten weeks.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_SANDBOX_HOME } from "./home-sandbox.js";
import { OWNER_ENV, recordVerificationStage, STAGES_LEDGER_ENV, STAGE_ENV, stageFromEnvironment, TRACE_ENV } from "../harness/verification-stages.js";

const roots: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("home-sandbox — verification telemetry isolation", () => {
	// test-contract: invariant — nested fixture checks must never enter the enclosing push ledger or inherit its trace; only the worker environment is cleared.
	it("isolates a worker's fixture writes while retaining the parent push environment and ledger", () => {
		const root = mkdtempSync(join(tmpdir(), "telemetry-sandbox-"));
		roots.push(root);
		const ledger = join(root, "parent-stages.jsonl"), before = "parent push ledger\n";
		writeFileSync(ledger, before);
		const inherited = { [STAGE_ENV]: "push", [STAGES_LEDGER_ENV]: ledger, [TRACE_ENV]: "parent-push-0001", [OWNER_ENV]: "git-hook" };
		for (const [key, value] of Object.entries(inherited)) vi.stubEnv(key, value);
		const script = `
			await import(${JSON.stringify(new URL("./home-sandbox.ts", import.meta.url).href)});
			const { recordVerificationStage, stageFromEnvironment } = await import(${JSON.stringify(new URL("../harness/verification-stages.ts", import.meta.url).href)});
			const recorded = recordVerificationStage(process.argv[1], { stage: stageFromEnvironment("cli"), check: "fixture-check", status: "passed", identity: null, reused: false });
			console.log(JSON.stringify({ recorded, cleared: ${JSON.stringify(Object.keys(inherited))}.every(key => process.env[key] === undefined) }));
		`;
		const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, root], { encoding: "utf8", timeout: 10_000 });
		expect(JSON.parse(result)).toEqual({ recorded: true, cleared: true });
		expect(readFileSync(ledger, "utf8")).toBe(before);
		const row = JSON.parse(readFileSync(join(root, ".interlinked", "verification-stages.jsonl"), "utf8"));
		expect(row).toMatchObject({ stage: "cli", check: "fixture-check" });
		expect(row).not.toHaveProperty("trace");
		expect(row).not.toHaveProperty("owner");
		for (const [key, value] of Object.entries(inherited)) expect(process.env[key]).toBe(value);
	});

	// test-contract: public-api — clearing ambient telemetry at worker startup still permits explicit per-test environment overrides.
	it("honors a test's explicit stage, ledger, trace and owner overrides", () => {
		const root = mkdtempSync(join(tmpdir(), "telemetry-override-"));
		roots.push(root);
		const ledger = join(root, "explicit-stages.jsonl");
		vi.stubEnv(STAGE_ENV, "push");
		vi.stubEnv(STAGES_LEDGER_ENV, ledger);
		vi.stubEnv(TRACE_ENV, "explicit-test-0001");
		vi.stubEnv(OWNER_ENV, "scheduler");
		expect(recordVerificationStage(root, { stage: stageFromEnvironment("cli"), check: "explicit-check", status: "passed", identity: null, reused: false })).toBe(true);
		expect(JSON.parse(readFileSync(ledger, "utf8"))).toMatchObject({ stage: "push", check: "explicit-check", trace: "explicit-test-0001", owner: "scheduler" });
	});
});

describe("home-sandbox — positive (must hold in every worker)", () => {
	it("keeps lease and subprocess temporary files inside the test sandbox", () => {
		expect(tmpdir()).toBe(process.env.TMPDIR);
		expect(tmpdir()).toMatch(/^\/tmp\/il-/);
	});
	it("P1: HOME points at the per-worker sandbox, not a real home", () => {
		expect(process.env.HOME).toBe(TEST_SANDBOX_HOME);
		expect(TEST_SANDBOX_HOME.startsWith(tmpdir())).toBe(true);
	});

	it("P2: os.homedir() resolves into the sandbox (mutation-proof fallback)", () => {
		// This is the load-bearing property: even if a mutant deletes an
		// INTERLINKED_HOME override branch, homedir()-derived paths stay
		// inside the sandbox.
		expect(homedir()).toBe(TEST_SANDBOX_HOME);
	});

	it("P3: INTERLINKED_HOME is NOT set by the sandbox (it relocates the data dir, not the home)", () => {
		// Suite-wide INTERLINKED_HOME collapses per-test-cwd .interlinked data
		// dirs into one shared dir (218 failures, 2026-08-10). The sandbox owns
		// HOME only; tests exercising the override set it themselves.
		expect(process.env.INTERLINKED_HOME).toBeUndefined();
	});
});

describe("home-sandbox — cleanup", () => {
	const repo = join(import.meta.dirname, "..", "..");

	/** Run one fixture test file in a real vitest process, and return its exit code and the sandbox that it used. */
	function runFixture(pool: string, outcome: "pass" | "fail"): { status: number | null; sandbox: string; output: string; outside: string; hookSaw: string } {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-cleanup-")));
		roots.push(root);
		const report = join(root, "sandbox-path.txt"), hookReport = join(root, "hook-saw.txt"), outside = join(root, "outside");
		mkdirSync(outside);
		chmodSync(outside, 0o755); // mkdirSync applies the umask, and the test compares this mode later.
		writeFileSync(join(outside, "keep.txt"), "keep");
		symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
		// No `globals`, as in vitest.stryker.config.ts: the cleanup must not depend on that option.
		writeFileSync(join(root, "vitest.config.mjs"), `export default { test: { pool: ${JSON.stringify(pool)}, include: ["*.test.mjs"],
			setupFiles: [${JSON.stringify(join(repo, "src/test-setup/home-sandbox.ts"))}] } };\n`);
		writeFileSync(join(root, "leftover.test.mjs"), `
			import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
			import { homedir, tmpdir } from "node:os";
			import { join } from "node:path";
			import { afterAll, expect, it } from "vitest";
			const inner = join(tmpdir(), "locked", "inner");
			afterAll(() => writeFileSync(${JSON.stringify(hookReport)}, String(existsSync(join(inner, "tool")))));
			it("leaves files and read-only folders", () => {
				writeFileSync(${JSON.stringify(report)}, tmpdir());
				mkdirSync(join(homedir(), ".npm"), { recursive: true });
				mkdirSync(inner, { recursive: true });
				writeFileSync(join(inner, "tool"), "x");
				symlinkSync(${JSON.stringify(outside)}, join(inner, "link"));
				chmodSync(inner, 0o500);
				chmodSync(join(tmpdir(), "locked"), 0o500);
				expect(${JSON.stringify(outcome)}).toBe("pass");
			});
		`);
		// The default reporter only: the GitHub reporter would add the intended failures to the CI summary.
		const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")));
		const run = spawnSync(process.execPath, [join(repo, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--reporter=default"], { cwd: root, encoding: "utf8", env, timeout: 50_000 });
		const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : "";
		return { status: run.status, sandbox: read(report), output: run.stdout + run.stderr, outside, hookSaw: read(hookReport) };
	}

	// test-contract: invariant — vitest ends fork workers with SIGTERM and thread workers with terminate(), so an exit handler is not reliable; the sandbox must be gone after the test file's own afterAll, and a linked folder must stay as it was.
	it.each([["forks", "pass", 0], ["threads", "pass", 0], ["forks", "fail", 1], ["threads", "fail", 1]] as const)("deletes the sandbox when the %s pool finishes a file (%s)", (pool, outcome, status) => {
		const run = runFixture(pool, outcome);
		expect(run.status, run.output).toBe(status);
		if (outcome === "fail") expect(run.output).toContain("expected 'fail' to be 'pass'");
		expect(run.sandbox, run.output).toMatch(/^\/tmp\/il-/);
		expect(run.hookSaw, run.output).toBe("true");
		expect(existsSync(run.sandbox)).toBe(false);
		expect(readFileSync(join(run.outside, "keep.txt"), "utf8")).toBe("keep");
		expect(statSync(run.outside).mode & 0o777).toBe(0o755);
	}, 60_000);

	it("deletes the sandbox when a plain Node process loads the setup", () => {
		const script = `await import(${JSON.stringify(new URL("./home-sandbox.ts", import.meta.url).href)}); console.log(process.env.TMPDIR);`;
		const sandbox = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 }).trim();
		expect(sandbox).toMatch(/^\/tmp\/il-/);
		expect(existsSync(sandbox)).toBe(false);
	});
});

describe("home-sandbox — wiring pin (must not drift)", () => {
	const root = join(import.meta.dirname, "..", "..");

	it("P4: vitest.config.ts loads the sandbox before any test", () => {
		const config = readFileSync(join(root, "vitest.config.ts"), "utf8");
		expect(config).toContain("src/test-setup/home-sandbox.ts");
	});

	it("P5: vitest.stryker.config.ts loads it too — mutation runs are the class that bit", () => {
		const config = readFileSync(join(root, "vitest.stryker.config.ts"), "utf8");
		expect(config).toContain("src/test-setup/home-sandbox.ts");
	});
});

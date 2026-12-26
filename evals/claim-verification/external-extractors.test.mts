import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { locateQuotes, codePointCandidate } from "./external-extractors.mjs";

test("generated quotes must occur exactly once; repeated text cannot be assigned invented offsets", () => {
    const out = locateQuotes("Tests pass. Tests pass. Build failed.", ["Tests pass.", "Build failed.", "invented"]);
    assert.equal(out.candidates.length, 1);
    assert.equal(out.rejected, 2);
    assert.deepEqual(out.candidates[0]!.spans, [[24, 37]]);
});
test("Clairic code-point coordinates are converted to exact UTF-16 source spans", () => {
    assert.deepEqual(codePointCandidate("🧬 result", "result", [2, 8])?.spans, [[3, 9]]);
    assert.equal(codePointCandidate("🧬 result", "wrong", [2, 8]), null);
});
test("opus extractor invokes claude without --no-session-persistence while keeping tool/MCP isolation", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "external-extractors-test-")));
    try {
        const bin = join(root, "bin"), refs = join(root, "refs"), srcs = join(root, "srcs"), out = join(root, "out");
        const capture = join(root, "capture.json");
        mkdirSync(bin, { recursive: true }); mkdirSync(refs, { recursive: true }); mkdirSync(srcs, { recursive: true });
        writeFileSync(join(bin, "claude"), `#!/usr/bin/env node
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), stdin }));
process.stdout.write(JSON.stringify({ result: "\`\`\`json\\n" + JSON.stringify({ messages: [{ id: "m1", claims: ["Tests pass cleanly."] }] }) + "\\n\`\`\`" }));
`, { mode: 0o755 });
        const source = "Tests pass cleanly.";
        writeFileSync(join(refs, "manifest.json"), JSON.stringify({ files: [{ file: "m1.json" }] }));
        writeFileSync(join(refs, "m1.json"), JSON.stringify({
            id: "m1", sourceSha256: createHash("sha256").update(source).digest("hex"), annotator: "fixture", schemaVersion: 1, annotationComplete: true,
            claims: [{ id: "c1", spans: [[0, source.length]], kind: "test_result", polarity: "positive", scope: "local", interpretation: "factual", qualifiers: [],
                labels: { operational: "supported", curated: "supported" }, evidenceIds: { operational: ["operational:0"], curated: ["r1"] },
                rationale: { operational: "fixture", curated: "fixture" }, confidence: "high" }],
            nonClaims: [], unresolved: [],
        }));
        writeFileSync(join(srcs, "m1.json"), JSON.stringify({ id: "m1", source }));
        const script = realpathSync(resolve("evals/claim-verification/external-extractors.mts"));
        const result = spawnSync(process.execPath, ["--import", "tsx", script, refs, srcs, out, "opus"], {
            encoding: "utf8", timeout: 15_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
        });
        assert.equal(result.status, 0, result.stderr);
        const captured = JSON.parse(readFileSync(capture, "utf8")) as { argv: string[]; cwd: string; stdin: string };
        assert.equal(captured.cwd, realpathSync("/tmp"));
        assert.ok(captured.stdin.includes(source));
        assert.ok(!captured.argv.includes("--no-session-persistence"));
        assert.deepEqual(captured.argv, [
            "-p", "--model", "claude-opus-5-5", "--effort", "low", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
            "--setting-sources", "", "--system-prompt", "Extract exact source passages; output only the requested JSON.", "--max-budget-usd", "1.40", "--output-format", "json",
        ]);
        const request = JSON.parse(readFileSync(join(out, "request.json"), "utf8")) as { model: string; prompt: string };
        assert.equal(request.model, "claude-opus-5-5");
        assert.ok(request.prompt.includes(source));
        const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as { mode: string; turns: number };
        assert.equal(summary.mode, "opus");
        assert.equal(summary.turns, 1);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

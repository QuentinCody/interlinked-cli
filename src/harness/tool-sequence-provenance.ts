// ===========================================
// Tool-sequence target provenance store (per session) and its snapshot form
// ===========================================
// Tracks whether each entry in `SessionTrajectory.tool_sequence` came from a
// file path, a shell command, a URL, or no target, aligned 1:1 with the rolling
// 20-entry `tool_sequence` window. Lives in a WeakMap side-store (matching
// external-origin-store.ts / taint-lineage.ts) so `SessionTrajectory` stays
// wire-compatible and `policy-classifier.ts` can redact any command-bearing
// tool — including PowerShell, Monitor, and future runner shell aliases —
// without relying solely on a hardcoded tool-name allowlist.

import type { SessionTrajectory } from "./types.js";

export type ToolTargetKind = "file" | "command" | "url" | "none";

const MAX_SEQUENCE_ENTRIES = 20;
const REGISTRY = new WeakMap<SessionTrajectory, Array<ToolTargetKind | undefined>>();

function parseToolTargetKind(item: unknown): ToolTargetKind | undefined {
	if (item === "file" || item === "command" || item === "url" || item === "none") {
		return item;
	}
	return undefined;
}

/**
 * Record the provenance kind for the entry just appended to
 * `session.tool_sequence`. Maintains 1:1 alignment with `tool_sequence`'s
 * 20-entry rolling cap even if the fixture pre-populated earlier entries.
 */
export function recordToolTargetKind(session: SessionTrajectory, kind: ToolTargetKind): void {
	const existing = REGISTRY.get(session);
	const targetLen = session.tool_sequence.length;
	let next: Array<ToolTargetKind | undefined>;
	if (
		existing &&
		(existing.length === targetLen - 1 ||
			(existing.length === MAX_SEQUENCE_ENTRIES && targetLen === MAX_SEQUENCE_ENTRIES))
	) {
		next = existing;
	} else {
		next = new Array<ToolTargetKind | undefined>(Math.max(0, targetLen - 1)).fill(undefined);
	}
	next.push(kind);
	if (next.length > MAX_SEQUENCE_ENTRIES) {
		next = next.slice(-MAX_SEQUENCE_ENTRIES);
	}
	REGISTRY.set(session, next);
}

/**
 * Return provenance kinds aligned with `session.tool_sequence.slice(-count)`,
 * or undefined when no aligned provenance exists (legacy snapshot or direct
 * fixture mutation).
 */
export function toolTargetKindsForRecent(
	session: SessionTrajectory,
	count: number,
): ReadonlyArray<ToolTargetKind | undefined> | undefined {
	if (count <= 0) return [];
	const kinds = REGISTRY.get(session);
	if (!kinds || kinds.length !== session.tool_sequence.length) return undefined;
	return kinds.slice(-count);
}

/** Snapshot representation of aligned tool-sequence provenance kinds. */
export function serializeToolTargetKinds(session: SessionTrajectory): Array<ToolTargetKind | null> {
	const kinds = REGISTRY.get(session);
	if (!kinds || kinds.length !== session.tool_sequence.length) return [];
	return kinds.map((k) => k ?? null);
}

/** Restore aligned provenance kinds from a serialized session snapshot. */
export function restoreToolTargetKinds(session: SessionTrajectory, raw: unknown): void {
	if (!Array.isArray(raw) || raw.length !== session.tool_sequence.length) return;
	const restored = raw.map(parseToolTargetKind).slice(-MAX_SEQUENCE_ENTRIES);
	REGISTRY.set(session, restored);
}

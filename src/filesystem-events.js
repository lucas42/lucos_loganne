import fs from 'fs';
import { initEvents } from './routes/events.js';

// STATE_DIR should be the path of a directory which persists between restarts
const STATE_DIR = process.env.STATE_DIR;
if (!STATE_DIR) throw "no STATE_DIR environment variable set";
const STATE_FILE = `${STATE_DIR}/events.json`;
try {
	const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
	initEvents(data);
} catch (error) {
	console.log("Can't find or parse events.json; using empty events array.", error);
}

/**
 * Minimum wall-clock interval between successive disk writes.
 *
 * Throttles `JSON.stringify(events)` main-thread cost during webhook bursts:
 * with a 25 MB production events.json the synchronous stringify costs ~50–100 ms
 * each, and the existing call-graph fires save() once per webhook status
 * micro-transition (~8–14 calls per fan-out event). Without throttling, a
 * sustained burst spends ~20% of wall-clock time inside JSON.stringify on the
 * main thread, starving inbound HTTP handlers and producing the 33 % inbound
 * 499 rate observed in lucas42/lucos_loganne#485.
 *
 * Each write rewrites the whole file, so one a second cost up to 24 MB/s of
 * disk writes under a steady stream of events (lucas42/lucos_loganne#651).
 * Worst-case data loss on a crash is up to SAVE_THROTTLE_MS of state changes —
 * acceptable given the inbound contract is already fire-and-forget.  A normal
 * shutdown loses nothing, as flush() is called first.
 */
export const SAVE_THROTTLE_MS = 30000;

let pendingEvents = null; // most recent events reference awaiting a write
let trailingTimer = null; // setTimeout handle for the trailing-edge save
let lastWriteAt = 0;      // Date.now() of most recent write start
let latestEvents = null;  // most recent events reference passed to save()

function writeNow(events) {
	lastWriteAt = Date.now();
	fs.writeFile(STATE_FILE, JSON.stringify(events), error => {
		if (error) console.error("Failed to save to filesystem", error);
	});
}

/**
 * Persist the current events array to disk. Calls are throttled with both
 * leading-edge (first call fires immediately) and trailing-edge (subsequent
 * calls within the throttle window coalesce into one write at the window end)
 * semantics, so a burst of N rapid save() calls always produces at most two
 * disk writes and at most two main-thread `JSON.stringify(events)` runs.
 *
 * Low-traffic behaviour is unchanged: an isolated save() writes immediately.
 */
export function save(events) {
	pendingEvents = events;
	latestEvents = events;
	if (trailingTimer) return; // trailing save already scheduled
	const sinceLast = Date.now() - lastWriteAt;
	if (sinceLast >= SAVE_THROTTLE_MS) {
		// Leading edge: write immediately
		const toWrite = pendingEvents;
		pendingEvents = null;
		writeNow(toWrite);
		return;
	}
	// Schedule trailing-edge write at the end of the throttle window
	trailingTimer = setTimeout(() => {
		trailingTimer = null;
		const toWrite = pendingEvents;
		pendingEvents = null;
		writeNow(toWrite);
	}, SAVE_THROTTLE_MS - sinceLast);
}

/**
 * Synchronously write the latest events, for use just before the process exits.
 * That includes events whose asynchronous write is still in progress, as exiting
 * would cut it short.  Writes to a temporary file first, so that write can't
 * interleave with this one.
 */
export function flush() {
	clearTimeout(trailingTimer);
	trailingTimer = null;
	pendingEvents = null;
	if (!latestEvents) return;
	fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(latestEvents));
	fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

/**
 * Reset internal throttle state. Used only by tests — production code should
 * not need to call this.
 */
export function _resetThrottleForTests() {
	if (trailingTimer) {
		clearTimeout(trailingTimer);
		trailingTimer = null;
	}
	pendingEvents = null;
	latestEvents = null;
	lastWriteAt = 0;
}

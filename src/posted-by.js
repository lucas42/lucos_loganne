const WRITE_SCOPE = 'loganne:write';
const LOG_FIELD_MAX = 100;

// lucos_agent's key predates scopes, and can't be given one (lucas42/lucos_loganne#736)
function isUnscopedAgent(client, event, owner) {
	return client.system === 'lucos_agent' && client.scopes === null && event.source === 'lucos_agent' && !owner;
}

/**
 * Returns a description of the first rule which the event fails, or null if it passes them all.
 * @param {?{system: string, scopes: ?string[]}} client - The system whose key was sent, if recognised
 * @param {{source: string, type: string}} event
 * @param {?string} owner - The system which owns the event's type
 */
export function failedRule(client, event, owner) {
	if (!client || !(client.scopes?.includes(WRITE_SCOPE) || isUnscopedAgent(client, event, owner))) {
		return `1 (valid key with ${WRITE_SCOPE})`;
	}
	if (event.source !== client.system) return '2 (source matches key)';
	if (owner && client.system !== owner) return '3 (type sent by its owner)';
	return null;
}

/**
 * Sets postedBy on the event, logging any event which fails a rule.
 */
export function recordPostedBy(event, client, owner) {
	const rule = failedRule(client, event, owner);
	// Some consumers match JSON keys case-insensitively, so drop any other spelling
	for (const key of Object.keys(event)) {
		if (key.toUpperCase() === 'POSTEDBY') delete event[key];
	}
	event.postedBy = rule ? null : client.system;
	if (!rule) return;
	// source and type are free text, so are cut short and escaped
	const [source, type] = [event.source, event.type].map(value => JSON.stringify(value.slice(0, LOG_FIELD_MAX)));
	console.warn(`Event would be rejected: source=${source} type=${type} failed rule ${rule}`);
}

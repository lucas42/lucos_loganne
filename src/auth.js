import { createHash, timingSafeEqual } from 'crypto';
import { createAithneClient } from 'lucos_aithne_jsclient';

const AITHNE_ORIGIN = process.env.AITHNE_ORIGIN ?? 'https://aithne.l42.eu';
export { AITHNE_ORIGIN };

const REQUIRED_SCOPE = 'loganne:use';
const WRITE_SCOPE = 'loganne:write';
const LOG_FIELD_MAX = 100;

const hashKey = key => createHash('sha256').update(key).digest();

/**
 * Parse CLIENT_KEYS: semicolon-separated `system:environment=key` entries,
 * each optionally followed by `|scope1,scope2`.
 */
function parseClientKeys(clientKeys) {
	return clientKeys.split(';').filter(Boolean).flatMap((entry, index) => {
		const match = entry.match(/^([^:=|]+):([^:=|]+)=([^|]+)(\|.*)?$/);
		if (!match) {
			// Identified by position, as any part of the entry could be the key
			console.warn('Skipping malformed CLIENT_KEYS entry at position %d', index + 1);
			return [];
		}
		const [, system, environment, key, scopeList] = match;
		return [{
			system,
			environment,
			keyHash: hashKey(key),
			// null means unscoped; an empty list is scoped to nothing
			scopes: scopeList === undefined ? null : scopeList.slice(1).split(',').filter(Boolean),
		}];
	});
}

/**
 * Checks whether a client may submit an event.  Returns undefined if it may,
 * or why not.  The client is null if its token couldn't be checked.  The event
 * hasn't been validated yet, so may be anything.
 */
function checkSender(event, client) {
	if (client === null) return { status: 503, reason: 'token could not be checked', message: 'Your token can\'t be checked, as aithne can\'t be reached' };
	if (!client) return { status: 401, reason: 'no valid key', message: 'Unauthorized' };
	if (!client.scopes?.includes(WRITE_SCOPE)) return { status: 403, reason: `no ${WRITE_SCOPE} scope`, message: `Forbidden: this requires the ${WRITE_SCOPE} scope` };
	if (event?.source !== client.system) return { status: 403, reason: 'source does not match key', message: `Forbidden: source must be ${client.system}` };
}

function rejectEvent(res, event, { status, reason, message }) {
	// source and type are free text, so are cut short and escaped
	const [source, type] = [event?.source, event?.type].map(value => JSON.stringify(typeof value === 'string' ? value.slice(0, LOG_FIELD_MAX) : null));
	console.warn(`Event rejected with ${status}: source=${source} type=${type} reason: ${reason}`);
	if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
	return res.status(status)
		.setHeader('Content-Type', 'text/plain')
		.send(`${message}\n`);
}

/**
 * Build this service's session-auth functions, closing over a single
 * locally-scoped aithne client — no module-level mutable singleton, no
 * exported runtime verifier setter. Production (index.js) calls this once
 * at startup with real config; tests call it independently per test with a
 * stub `_verifyFn`. This structurally rules out the footgun a mutable
 * module-level client + exported setter had (lucas42/lucos#268): there's no
 * shared instance a stray call could silently repoint.
 *
 * config is passed straight through to lucos_aithne_jsclient's
 * createAithneClient() (ADR-0001) — this module owns only presentation.
 * jwksUrl overrides only the JWKS fetch address (e.g. Docker bridge IP in
 * dev); the library derives the issuer check and loginUrl() from origin
 * regardless, so that invariant can't drift here.
 */
export function createAuthMiddleware(config) {
	const aithne = createAithneClient(config);

	const clientKeyEntries = parseClientKeys(process.env.CLIENT_KEYS || '');
	/** Returns the client whose key is sent as a bearer token, or undefined */
	function findClient(authHeader) {
		if (!authHeader?.startsWith('Bearer ')) return undefined;
		const tokenHash = hashKey(authHeader.slice(7));
		return clientKeyEntries.find(entry => timingSafeEqual(entry.keyHash, tokenHash));
	}

	/**
	 * Returns a client for the agent whose aithne token is sent as a bearer
	 * token, undefined if there isn't one, or null if the token can't be checked
	 * as aithne can't be reached.  Only for submitting events.
	 */
	async function findAgent(authHeader) {
		if (!authHeader?.startsWith('Bearer ')) return undefined;
		// No required scope, as the library's check would also accept render-ui in development
		const { outcome, payload, error } = await aithne.verifyToken(authHeader.slice(7));
		if (outcome === 'unavailable') {
			console.error('Could not check a bearer token, as aithne can\'t be reached:', error.message);
			return null;
		} else if (outcome === 'unauthenticated') {
			console.warn('Bearer token is not a known key or a valid aithne token:', error?.message);
		}
		// sub only names an agent: for a person it's a contact ID
		if (outcome !== 'authorized' || payload.principal_class !== 'agent' || !payload.sub) return undefined;
		return { system: payload.sub, scopes: Array.isArray(payload.scopes) ? payload.scopes : [] };
	}

	/**
	 * Verify the aithne_session JWT from a cookie header string.
	 * Returns an object with:
	 *   - authenticated: true if the JWT signature/claims are valid
	 *   - authorized: true if authenticated AND the principal has loganne:use scope
	 *   - payload: the JWT payload (null unless authenticated)
	 *
	 * A JWKS infrastructure failure (aithne unreachable, serve-stale couldn't
	 * rescue) is reported the same as "not authenticated" — there's no local
	 * "sign-in unavailable" page (that pattern was abandoned, lucas42/lucos#260).
	 */
	async function verifySessionToken(cookieHeader) {
		const classification = await aithne.verifySession(cookieHeader, { requiredScope: REQUIRED_SCOPE });
		if (classification.outcome === 'unauthenticated' && classification.error) {
			console.error('JWT verification failed:', classification.error.message);
		}
		return {
			authenticated: classification.outcome === 'authorized' || classification.outcome === 'forbidden',
			authorized: classification.outcome === 'authorized',
			payload: classification.payload,
		};
	}

	/**
	 * Express middleware for checking authentication.
	 *
	 * Submitting an event (the POST / route) requires loganne:write, and the
	 * event's source must be the sender.  The sender is a client key, or failing
	 * that an agent's aithne token.  Only the Authorization header counts, never a
	 * cookie.  The sender is left in res.locals.postedBy.
	 *
	 * Every other route has two top-level paths:
	 *
	 * 1. Bearer / CLIENT_KEYS (machine clients). 401 if the token isn't a known
	 *    key; 403 if the key has scopes which don't include loganne:use. Never
	 *    reads cookies or touches aithne, so aithne tokens get a 401 here.
	 *
	 * 2. Cookie / session (human browser clients) — three-branch pattern per
	 *    consumer-migration-guide C2:
	 *    a. Valid aithne_session JWT + loganne:use scope → proceed.
	 *    b. Valid JWT, missing scope → render loganne's own styled 403 (no redirect —
	 *       re-login yields the same scopeless token, causing an infinite loop).
	 *    c. No/expired/invalid token, or aithne unreachable → 302 redirect to
	 *       aithne login. `next` is populated from the server-side request URL
	 *       only (open-redirect guard) and validated by aithne.loginUrl().
	 */
	async function middleware(req, res, next) {
		if (req.method === 'POST' && req.baseUrl?.toLowerCase() === '/events' && req.route?.path === '/') {
			const { authorization } = req.headers;
			const client = findClient(authorization) ?? await findAgent(authorization);
			const rejection = checkSender(req.body, client);
			if (rejection) return rejectEvent(res, req.body, rejection);
			res.locals.postedBy = client.system;
			return next();
		}

		// ── Bearer / machine path ─────────────────────────────────────────────
		const authHeader = req.headers.authorization;
		if (authHeader && authHeader.startsWith('Bearer ')) {
			const client = findClient(authHeader);
			if (!client) {
				return res.status(401)
					.setHeader('Content-Type', 'text/plain')
					.setHeader('WWW-Authenticate', 'Bearer')
					.send('Unauthorized\n');
			}
			if (client.scopes && !client.scopes.includes(REQUIRED_SCOPE)) {
				return res.status(403)
					.setHeader('Content-Type', 'text/plain')
					.send(`Forbidden: this requires the ${REQUIRED_SCOPE} scope\n`);
			}
			res.auth_client = { system: client.system, environment: client.environment, scopes: client.scopes ?? [] };
			return next();
		}

		// ── Cookie / session path ─────────────────────────────────────────────
		const result = await verifySessionToken(req.headers.cookie);

		if (result.authenticated && result.authorized) {
			res.auth_agent = result.payload;
			return next();
		}

		if (result.authenticated && !result.authorized) {
			// Valid session but missing loganne:use scope — render a 403, do not redirect.
			// Redirecting to login is pointless: they already have a valid session; a fresh
			// login yields the same scopeless token and creates an infinite loop.
			console.warn('JWT missing required %s scope:', REQUIRED_SCOPE, result.payload?.sub);
			res.status(403);
			return res.render('error', {
				message: "This action requires the `loganne:use` scope. Contact the administrator to request access.",
			});
		}

		// Not authenticated — redirect to aithne login.
		// Use APP_ORIGIN as the base URL for the `next` param — it is set by lucos_creds and
		// is not user-controllable, unlike the raw Host header. Falls back to constructing
		// the origin from protocol + host (which is correct in development / tests).
		// req.protocol is populated from X-Forwarded-Proto by Express when trust proxy
		// is set (configured in front-controller.js), so this correctly returns 'https'
		// in production.
		const appOrigin = process.env.APP_ORIGIN ?? `${req.protocol}://${req.headers.host}`;
		const returnUrl = `${appOrigin}${req.originalUrl}`;
		return res.redirect(302, aithne.loginUrl(returnUrl));
	}

	return { middleware, verifySessionToken };
}

/**
 * CSRF middleware for state-mutating requests (PUT, POST, DELETE, PATCH).
 *
 * The aithne_session cookie uses SameSite=None, so browsers send it on all
 * cross-origin requests including CSRF-triggered ones. This middleware rejects
 * state-mutating requests whose Origin (or Referer, as a fallback) does not
 * originate from an allowed domain (*.l42.eu, or localhost in development).
 *
 * Requests with no Origin and no Referer header are allowed — these are
 * same-origin or server-to-server requests that do not carry the CSRF risk.
 *
 * Bearer-authenticated requests are not affected: the Bearer token in the
 * Authorization header is not a cookie and cannot be stolen by CSRF.
 */
export function csrfMiddleware(req, res, next) {
	const method = req.method.toUpperCase();
	if (!['PUT', 'POST', 'DELETE', 'PATCH'].includes(method)) return next();

	// Bearer-authenticated requests are inherently CSRF-safe — skip check.
	if (req.headers.authorization?.startsWith('Bearer ')) return next();

	const env = process.env.ENVIRONMENT ?? 'production';

	function isAllowedOrigin(str) {
		if (!str) return false;
		try {
			const url = new URL(str);
			if (env === 'development' && url.hostname === 'localhost') return true;
			return url.hostname === 'l42.eu' || url.hostname.endsWith('.l42.eu');
		} catch {
			return false;
		}
	}

	const origin = req.headers['origin'];
	const referer = req.headers['referer'];

	if (origin !== undefined) {
		if (!isAllowedOrigin(origin)) {
			return res.status(403).json({ errorMessage: 'CSRF check failed: disallowed Origin' });
		}
	} else if (referer) {
		if (!isAllowedOrigin(referer)) {
			return res.status(403).json({ errorMessage: 'CSRF check failed: disallowed Referer' });
		}
	}
	// Neither Origin nor Referer present → allow (same-origin or server-to-server, no CSRF risk).
	next();
}

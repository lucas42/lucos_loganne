import { jest } from '@jest/globals';
import request from 'supertest';
import { generateKeyPairSync, sign } from 'crypto';
import { createServer } from 'http';
import getApp from '../src/routes/front-controller.js';
import { initEvents, getEvents } from '../src/routes/events.js';
import { initProducers } from '../src/routes/producers.js';
import { createAuthMiddleware } from '../src/auth.js';

// Tokens are signed for real and checked against a stub of aithne's key endpoint

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const otherKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'ES256', use: 'sig' }] };

let server, origin, app, warn, error;

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

beforeAll(async () => {
	process.env.CLIENT_KEYS = 'lucos_dns:production=dnskey|loganne:write';
	server = createServer((req, res) => res.end(JSON.stringify(jwks)));
	origin = await listen(server);
});
afterAll(() => {
	server.close();
	delete process.env.CLIENT_KEYS;
});
beforeEach(() => {
	app = getApp('./src');
	app.auth = createAuthMiddleware({ origin }).middleware;
	warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
	error = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	warn.mockRestore();
	error.mockRestore();
	initEvents([], false);
	initProducers({});
});

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(claims = {}, { key = privateKey, issuer = origin } = {}) {
	const now = Math.floor(Date.now() / 1000);
	const signed = `${encode({ alg: 'ES256', kid: 'test' })}.${encode({
		iss: issuer, aud: 'l42.eu', exp: now + 300, sub: 'test-agent', principal_class: 'agent', scopes: ['loganne:write'], ...claims,
	})}`;
	return `${signed}.${sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

const send = (headers, source = 'test-agent') => request(app).post('/events').set(headers).send({ source, type: 'test', humanReadable: 'Test event', level: 'routine' });
async function post(headers, source) {
	const res = await send(headers, source);
	expect(res.statusCode).toEqual(202);
	return getEvents()[0];
}
/** Returns the status an event was rejected with, checking it wasn't stored */
async function rejected(headers, source) {
	const res = await send(headers, source);
	expect(getEvents()).toEqual([]);
	return res.statusCode;
}
const bearer = value => ({ Authorization: `Bearer ${value}` });
const logged = () => JSON.stringify([...warn.mock.calls, ...error.mock.calls]);

describe('agent tokens on POST /events', () => {
	it('records the agent', async () => {
		expect((await post(bearer(token()))).postedBy).toEqual('test-agent');
		expect(warn).not.toHaveBeenCalled();
	});

	it.each([
		['no loganne:write', 403, () => token({ scopes: ['loganne:use'] }), 'no loganne:write scope'],
		['a person', 401, () => token({ sub: '1', principal_class: 'human' }), 'no valid key'],
		['an expired token', 401, () => token({ exp: Math.floor(Date.now() / 1000) - 300 }), 'exp'],
		['a token signed with another key', 401, () => token({}, { key: otherKey }), 'signature verification failed'],
		['a token from another issuer', 401, () => token({}, { issuer: 'https://elsewhere.example' }), 'iss'],
		['a token which is not a JWT', 401, () => 'nonsense', 'not a known key or a valid aithne token'],
	])('rejects %s with %i', async (_, status, makeToken, reason) => {
		const value = makeToken();
		expect(await rejected(bearer(value), value.includes('.') ? 'test-agent' : 'nonsense')).toEqual(status);
		expect(logged()).toContain(reason);
		expect(logged()).not.toContain(value.includes('.') ? value.split('.')[2] : 'Bearer nonsense');
	});

	it('rejects a source which is not the agent', async () => {
		expect(await rejected(bearer(token()), 'other-agent')).toEqual(403);
		expect(logged()).toContain('source does not match key');
	});

	it('does not accept render-ui in place of loganne:write in development', async () => {
		app.auth = createAuthMiddleware({ origin, environment: 'development' }).middleware;
		expect(await rejected(bearer(token({ scopes: ['render-ui'] })))).toEqual(403);
	});

	it('ignores a token in the cookie', async () => {
		expect(await rejected({ Cookie: `aithne_session=${token()}` })).toEqual(401);
	});

	it('answers 503 when aithne cannot be reached', async () => {
		const closed = createServer();
		const unreachable = await listen(closed);
		await new Promise(resolve => closed.close(resolve));
		app.auth = createAuthMiddleware({ origin: unreachable }).middleware;
		const value = token({}, { issuer: unreachable });
		expect(await rejected(bearer(value))).toEqual(503);
		expect(error.mock.calls[0][0]).toContain("aithne can't be reached");
		expect(logged()).not.toContain(value.split('.')[2]);
	});

	it('still records a client key', async () => {
		expect((await post(bearer('dnskey'), 'lucos_dns')).postedBy).toEqual('lucos_dns');
		expect(warn).not.toHaveBeenCalled();
	});

	it('refuses an agent token on other routes', async () => {
		const res = await request(app).get('/events').set(bearer(token()));
		expect(res.statusCode).toEqual(401);
	});
});

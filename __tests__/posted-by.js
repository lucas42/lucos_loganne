import { jest } from '@jest/globals';
import request from 'supertest';
import getApp from '../src/routes/front-controller.js';
import { initEvents, getEvents, resetRetryCooldowns } from '../src/routes/events.js';
import { initProducers } from '../src/routes/producers.js';
import { createAuthMiddleware } from '../src/auth.js';

let app, warn;
beforeAll(() => {
	process.env.CLIENT_KEYS = [
		'lucos_eolas:production=eolaskey|loganne:write',
		'lucos_dns:production=dnskey|loganne:write',
		'lucos_photos:production=readkey|loganne:use',
		'lucos_time:production=unscopedkey',
	].join(';');
});
beforeEach(() => {
	app = getApp('./src');
	app.auth = createAuthMiddleware({ origin: 'https://aithne.l42.eu' }).middleware;
	warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	warn.mockRestore();
	initEvents([], false);
	initProducers({});
});
afterAll(() => {
	delete process.env.CLIENT_KEYS;
});

function send(key, event, path = '/events') {
	const req = request(app).post(path);
	if (key) req.set('Authorization', `Bearer ${key}`);
	return req.send({ type: 'test', humanReadable: 'Test event', level: 'routine', ...event });
}

async function post(key, event) {
	const res = await send(key, event);
	expect(res.statusCode).toEqual(202);
	return getEvents()[0];
}

const rejections = () => warn.mock.calls.map(([message]) => message).filter(message => message.startsWith('Event rejected'));

describe('postedBy', () => {
	it.each([
		['a scoped key sending its own source', 'dnskey', { source: 'lucos_dns' }, 'lucos_dns'],
		['a second system\'s key', 'eolaskey', { source: 'lucos_eolas', type: 'itemCreated' }, 'lucos_eolas'],
	])('accepts the event and records the system for %s', async (_, key, event, system) => {
		expect((await post(key, event)).postedBy).toEqual(system);
		expect(rejections()).toEqual([]);
	});

	it.each([
		['no key', null, { source: 'lucos_dns' }, 401, 'no valid key'],
		['an unrecognised key', 'wrongkey', { source: 'lucos_dns' }, 401, 'no valid key'],
		['a key without loganne:write', 'readkey', { source: 'lucos_photos' }, 403, 'no loganne:write scope'],
		['an unscoped key', 'unscopedkey', { source: 'lucos_time' }, 403, 'no loganne:write scope'],
		['a source which is not the key\'s system', 'dnskey', { source: 'lucos_eolas' }, 403, 'source does not match key'],
	])('rejects %s, without storing or sending it on', async (_, key, event, status, reason) => {
		app.webhooks = { trigger: jest.fn() };
		const res = await send(key, event);
		expect(res.statusCode).toEqual(status);
		expect(res.headers['www-authenticate']).toEqual(status === 401 ? 'Bearer' : undefined);
		expect(getEvents()).toEqual([]);
		expect(app.webhooks.trigger).not.toHaveBeenCalled();
		const producers = await request(app).get('/producers').set('Authorization', 'Bearer unscopedkey');
		expect(producers.statusCode).toEqual(200);
		expect(producers.text).not.toContain(event.source);
		expect(rejections()).toEqual([`Event rejected with ${status}: source="${event.source}" type="test" reason: ${reason}`]);
	});

	it('checks the sender before the event', async () => {
		expect((await send(null, { humanReadable: '' })).statusCode).toEqual(401);
		expect((await request(app).post('/events')).statusCode).toEqual(401);
		expect((await send('dnskey', { source: 'lucos_dns', humanReadable: '' })).statusCode).toEqual(400);
	});

	it('replaces a postedBy sent in the event', async () => {
		expect((await post('dnskey', { source: 'lucos_dns', postedBy: 'lucos_eolas' })).postedBy).toEqual('lucos_dns');
	});

	it('drops other spellings of postedBy', async () => {
		const event = await post('dnskey', { source: 'lucos_dns', PostedBy: 'lucos_eolas', POSTEDBY: 'lucos_eolas', 'po\u017ftedBy': 'lucos_eolas' });
		expect(Object.keys(event).filter(key => key.toUpperCase() === 'POSTEDBY')).toEqual(['postedBy']);
	});

	it('logs only the escaped, shortened source and type', async () => {
		await send('wrongkey', { source: 'a\nb', type: 'x'.repeat(200), humanReadable: 'secret detail' });
		expect(rejections()).toEqual([`Event rejected with 401: source="a\\nb" type="${'x'.repeat(100)}" reason: no valid key`]);
	});

	it('logs a source and type which are not text as null', async () => {
		await send('wrongkey', { source: { toString: 1 }, type: ['test'] });
		expect(rejections()).toEqual(['Event rejected with 401: source=null type=null reason: no valid key']);
	});

	it.each(['/events/', '/EVENTS'])('rejects an unauthenticated event sent to %s', async path => {
		expect((await send(null, { source: 'lucos_dns' }, path)).statusCode).toEqual(401);
		expect(getEvents()).toEqual([]);
	});

	it('refuses to retry the webhooks of an event without a postedBy', async () => {
		const uuid = 'a0000000-0000-4000-8000-000000000738';
		initEvents([{
			source: 'lucos_dns', type: 'test', humanReadable: 'Stored', level: 'routine', date: new Date(), uuid,
			webhooks: { status: 'failure', all: { 'https://hook.example/': { status: 'failure', attempts: [] } } },
		}], false);
		const original = global.fetch;
		global.fetch = jest.fn();
		app.auth = (req, res, next) => next();
		resetRetryCooldowns();
		expect((await request(app).post(`/events/${uuid}/retry-webhooks`)).statusCode).toEqual(403);
		expect((await request(app).post('/events/retry-webhooks')).body).toEqual({ retriedCount: 0 });
		expect(global.fetch).not.toHaveBeenCalled();
		global.fetch = original;
	});

	it('loads events saved without postedBy, and keeps it on those saved with it', async () => {
		const base = { source: 'lucos_dns', type: 'test', humanReadable: 'Stored', level: 'routine', date: new Date().toISOString() };
		initEvents([{ ...base }, { ...base, postedBy: 'lucos_dns' }], false);
		expect(getEvents().map(event => event.postedBy)).toEqual([undefined, 'lucos_dns']);
	});
});

import { jest } from '@jest/globals';
import request from 'supertest';
import fs from 'fs';
import getApp from '../src/routes/front-controller.js';
import { initEvents, getEvents } from '../src/routes/events.js';
import { initProducers } from '../src/routes/producers.js';
import { createAuthMiddleware } from '../src/auth.js';
import { Webhooks, validateWebhooksConfig } from '../src/webhooks.js';

const config = JSON.parse(fs.readFileSync('src/webhooks-config.json', 'utf-8'));

let app, warn;
beforeAll(() => {
	process.env.CLIENT_KEYS = [
		'lucos_eolas:production=eolaskey|loganne:write',
		'lucos_dns:production=dnskey|loganne:write',
		'lucos_photos:production=readkey|loganne:use',
		'lucos_agent:production=agentkey',
		'lucos_time:production=unscopedkey',
	].join(';');
});
beforeEach(() => {
	app = getApp('./src');
	app.identifyClient = createAuthMiddleware({ origin: 'https://aithne.l42.eu' }).identifyClient;
	app.webhooks = new Webhooks({ eventOwners: config.eventOwners });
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

async function post(key, event) {
	const req = request(app).post('/events');
	if (key) req.set('Authorization', `Bearer ${key}`);
	const res = await req.send({ type: 'test', humanReadable: 'Test event', level: 'routine', ...event });
	expect(res.statusCode).toEqual(202);
	return getEvents()[0];
}

const rejections = () => warn.mock.calls.map(([message]) => message).filter(message => message.startsWith('Event would be rejected'));

describe('postedBy', () => {
	it.each([
		['a scoped key sending its own source', 'dnskey', { source: 'lucos_dns' }, 'lucos_dns'],
		['an owner sending its own type', 'eolaskey', { source: 'lucos_eolas', type: 'itemCreated' }, 'lucos_eolas'],
		['the unscoped lucos_agent key', 'agentkey', { source: 'lucos_agent' }, 'lucos_agent'],
	])('records the system for %s', async (_, key, event, system) => {
		expect((await post(key, event)).postedBy).toEqual(system);
		expect(rejections()).toEqual([]);
	});

	it.each([
		['no key', null, { source: 'lucos_dns' }, 1],
		['an unrecognised key', 'wrongkey', { source: 'lucos_dns' }, 1],
		['a key without loganne:write', 'readkey', { source: 'lucos_photos' }, 1],
		['another unscoped key', 'unscopedkey', { source: 'lucos_time' }, 1],
		['the lucos_agent key with another source', 'agentkey', { source: 'lucos_dns' }, 1],
		['the lucos_agent key with an owned type', 'agentkey', { source: 'lucos_agent', type: 'itemCreated' }, 1],
		['a source which is not the key\'s system', 'dnskey', { source: 'lucos_eolas' }, 2],
		['a type owned by another system', 'dnskey', { source: 'lucos_dns', type: 'itemCreated' }, 3],
	])('records null for %s', async (_, key, event, rule) => {
		expect((await post(key, event)).postedBy).toBeNull();
		expect(rejections()).toEqual([expect.stringContaining(`failed rule ${rule} `)]);
	});

	it('replaces a postedBy sent in the event', async () => {
		expect((await post(null, { source: 'lucos_dns', postedBy: 'lucos_eolas' })).postedBy).toBeNull();
		expect((await post('dnskey', { source: 'lucos_dns', postedBy: 'lucos_eolas' })).postedBy).toEqual('lucos_dns');
	});

	it('drops other spellings of postedBy', async () => {
		const event = await post(null, { source: 'lucos_dns', PostedBy: 'lucos_eolas', POSTEDBY: 'lucos_eolas', 'po\u017ftedBy': 'lucos_eolas' });
		expect(Object.keys(event).filter(key => key.toUpperCase() === 'POSTEDBY')).toEqual(['postedBy']);
	});

	it('escapes source and type in the missing level warning', async () => {
		await post(null, { source: 'a\nb', type: 'c\nd', level: undefined });
		expect(warn).toHaveBeenCalledWith('Event missing level, defaulting to routine: type="c\\nd", source="a\\nb"');
	});

	it('logs only the escaped, shortened source and type', async () => {
		await post('wrongkey', { source: 'a\nb', type: 'x'.repeat(200), humanReadable: 'secret detail' });
		expect(rejections()).toEqual([`Event would be rejected: source="a\\nb" type="${'x'.repeat(100)}" failed rule 1 (valid key with loganne:write)`]);
	});

	it.each(['consumerTokens', 'eventOwners', 'constructor'])('accepts an event of type %s without sending webhooks', async type => {
		app.webhooks = new Webhooks(config);
		const event = await post('dnskey', { source: 'lucos_dns', type });
		expect(event.webhooks.all).toEqual({});
		expect(event.postedBy).toEqual('lucos_dns');
	});

	it('loads events saved without postedBy, and keeps it on those saved with it', async () => {
		const base = { source: 'lucos_dns', type: 'test', humanReadable: 'Stored', level: 'routine', date: new Date().toISOString() };
		initEvents([{ ...base }, { ...base, postedBy: 'lucos_dns' }], false);
		expect(getEvents().map(event => event.postedBy)).toEqual([undefined, 'lucos_dns']);
	});
});

describe('event owners', () => {
	it('refuses a subscribed type with no owner', () => {
		expect(() => validateWebhooksConfig({
			consumerTokens: { 'arachne.l42.eu': 'KEY_LUCOS_ARACHNE' },
			eventOwners: {},
			trackUpdated: ['https://arachne.l42.eu/webhook'],
		})).toThrow(/no owner: trackUpdated/);
	});
});

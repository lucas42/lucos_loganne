# lucos_loganne
Keeps track of high-level events of interest in lucos apps

## Dependencies
* docker
* docker compose

## Runtime environment varibles (set inside docker-compose.yml)
* __PORT__ - The TCP port for the web server to listen on
* __STATE_DIR__ - The path of a directory which mounts a docker volume

## Running
`nice -19 docker compose up -d --no-build`

## Running test suite
(requires node & npm installed - can install using `nvm install`)
`npm test`

## Adding an event

Send a POST request to the `/events` endpoint.  Include the following fields in a JSON encoded object:

* __source__ _required_ - The id of the lucos service which send the request
* __type__ _required_ - The type of event being logged
* __humanReadable__ _required_ - A description of the event which humans can easily understand
* __date__ - The datetime when the event occured (formatted as RFC 2822 or unix __millisecond__ timestamp).  Defaults to the time the http request is proccessed.
* __url__ _optional_ - A link to a human-readable page regarding the item which the event pertains to (**not** an API endpoint)

### Keys
Every event needs a key, sent as `Authorization: Bearer <key>`.  A system gets its key by linking to lucos_loganne in lucos_creds with the `loganne:write` scope, and its events' `source` must be that system.  Each event is stored with a `postedBy` field, naming the sender.  Any `postedBy` sent in the request is replaced.

An event is rejected, and neither stored nor sent anywhere, with:

* `401` if there's no key, or it isn't recognised
* `403` if the key doesn't have `loganne:write`, or `source` isn't the system it belongs to
* `503` if an aithne token can't be checked, as aithne can't be reached

Webhooks are only retried for events which have a `postedBy`.

Agents can instead send a token from aithne in the same header.  The agent needs the `loganne:write` scope, and the event's `source` must be the token's `sub`.  Aithne tokens are only accepted as bearer tokens on this route, and one in a cookie doesn't count.

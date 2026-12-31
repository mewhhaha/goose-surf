// A certificate for WPT servers on loopback names, from an authority that is
// made for one run. Writes ca.pem, host.pem and host.key.
// usage: node fixture_certificate.mjs DIRECTORY
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureAuthority } from '../../test/fixture-ca.mjs';

const directory = process.argv[2];
if (!directory) throw new Error('name a directory');
const authority = fixtureAuthority(), { cert, key } = authority.issue();
for (const [name, text] of [['ca.pem', authority.pem], ['host.pem', cert], ['host.key', key]]) writeFileSync(join(directory, name), text, { mode: 0o600 });

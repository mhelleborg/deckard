// Generates dev.deckard.sdPlugin/profiles/Deckard.streamDeckProfile: a one-page profile for the
// Stream Deck MK.2 (5x3) with every key set to the Deckard "Session Slot" action.
//
// Format mirrors the profiles that ship with the Stream Deck app (profile Version 2.0): a zip holding
// <PROFILE-UUID>.sdProfile/manifest.json and Profiles/<encoded page id>/manifest.json, where the page folder
// name is the page UUID's 16 bytes in base32 (alphabet 0-9, A-T, V, W) followed by "Z".
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const COLUMNS = 5;
const ROWS = 3;
const MODEL = "20GBA9901"; // Stream Deck MK.2
const OUT = path.resolve("dev.deckard.sdPlugin/profiles/Deckard.streamDeckProfile");

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTVW";

function encodePageId(uuid) {
	const bits = [...Buffer.from(uuid.replace(/-/g, ""), "hex")].map((b) => b.toString(2).padStart(8, "0")).join("") + "00";
	let out = "";
	for (let i = 0; i < bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
	return out + "Z";
}

/** Deterministic UUIDs, so rebuilding produces an identical profile. */
function stableUuid(name) {
	const h = createHash("sha1").update(`dev.deckard/${name}`).digest("hex");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const profileId = stableUuid("profile").toUpperCase();
const pageId = stableUuid("page/1");
// Like the app's own profiles, the default (fallback) page is a separate, empty page not listed in Pages.
const defaultPageId = stableUuid("page/default");

const actions = {};
for (let row = 0; row < ROWS; row++) {
	for (let col = 0; col < COLUMNS; col++) {
		actions[`${col},${row}`] = {
			ActionID: stableUuid(`slot/${col},${row}`),
			LinkedTitle: true,
			Name: "Session Slot",
			Plugin: { Name: "Deckard", UUID: "dev.deckard", Version: "0.1.0.0" },
			Settings: {},
			State: 0,
			States: [{}],
			UUID: "dev.deckard.slot",
		};
	}
}

const root = `${profileId}.sdProfile`;
const files = {
	[`${root}/manifest.json`]: JSON.stringify({
		Device: { Model: MODEL, UUID: "" },
		Name: "Deckard",
		Pages: { Current: pageId, Default: defaultPageId, Pages: [pageId] },
		Version: "2.0",
	}),
	[`${root}/Profiles/${encodePageId(pageId)}/manifest.json`]: JSON.stringify({
		Controllers: [{ Actions: actions, Type: "Keypad" }],
		Icon: "",
		Name: "",
	}),
	[`${root}/Profiles/${encodePageId(defaultPageId)}/manifest.json`]: JSON.stringify({
		Controllers: [{ Actions: null, Type: "Keypad" }],
		Icon: "",
		Name: "",
	}),
};

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, zip(files));
console.log(`Wrote ${path.relative(process.cwd(), OUT)} (${COLUMNS * ROWS} slots)`);

/** Minimal zip writer (deflate, no directories entries needed). */
function zip(entries) {
	const local = [];
	const central = [];
	let offset = 0;
	for (const [name, text] of Object.entries(entries)) {
		const nameBuf = Buffer.from(name, "utf8");
		const data = Buffer.from(text, "utf8");
		const packed = deflateRawSync(data);
		const crc = crc32(data);
		const header = Buffer.alloc(30);
		header.writeUInt32LE(0x04034b50, 0);
		header.writeUInt16LE(20, 4); // version needed
		header.writeUInt16LE(0x0800, 6); // utf-8 names
		header.writeUInt16LE(8, 8); // deflate
		header.writeUInt32LE(crc, 14);
		header.writeUInt32LE(packed.length, 18);
		header.writeUInt32LE(data.length, 22);
		header.writeUInt16LE(nameBuf.length, 26);
		local.push(header, nameBuf, packed);

		const dir = Buffer.alloc(46);
		dir.writeUInt32LE(0x02014b50, 0);
		dir.writeUInt16LE(20, 4);
		dir.writeUInt16LE(20, 6);
		dir.writeUInt16LE(0x0800, 8);
		dir.writeUInt16LE(8, 10);
		dir.writeUInt32LE(crc, 16);
		dir.writeUInt32LE(packed.length, 20);
		dir.writeUInt32LE(data.length, 24);
		dir.writeUInt16LE(nameBuf.length, 28);
		dir.writeUInt32LE(offset, 42);
		central.push(dir, nameBuf);
		offset += header.length + nameBuf.length + packed.length;
	}
	const centralBuf = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(central.length / 2, 8);
	end.writeUInt16LE(central.length / 2, 10);
	end.writeUInt32LE(centralBuf.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...local, centralBuf, end]);
}

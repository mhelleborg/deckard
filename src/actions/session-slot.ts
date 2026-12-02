import streamDeck, { action, type KeyDownEvent, type KeyUpEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { DeckManager } from "../deck.js";

/**
 * One key of the Deckard panel. All slot keys on a device form one panel; the DeckManager decides what each shows.
 */
@action({ UUID: "dev.deckard.slot" })
export class SessionSlot extends SingletonAction {
	constructor(private readonly decks: DeckManager) {
		super();
	}

	override onWillAppear(ev: WillAppearEvent): void {
		const a = ev.action;
		if (!a.isKey() || a.isInMultiAction()) return;
		const device = streamDeck.devices.getDeviceById(a.device.id);
		const layout = device?.size ? { columns: device.size.columns, rows: device.size.rows } : { columns: 5, rows: 3 };
		const c = a.coordinates ?? { row: 0, column: 0 };
		this.decks.attachSlot(a.device.id, layout, c.row * layout.columns + c.column, a.id, a);
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		this.decks.detach(ev.action.id);
	}

	override onKeyDown(ev: KeyDownEvent): void {
		this.decks.keyDown(ev.action.id);
	}

	override async onKeyUp(ev: KeyUpEvent): Promise<void> {
		await this.decks.keyUp(ev.action.id);
	}
}

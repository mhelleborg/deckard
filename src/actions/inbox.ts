import { action, type KeyDownEvent, type KeyUpEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { DeckManager } from "../deck.js";

/**
 * For the user's own profiles: how many sessions need you. Press to open the Deckard panel.
 */
@action({ UUID: "dev.deckard.inbox" })
export class Inbox extends SingletonAction {
	constructor(private readonly decks: DeckManager) {
		super();
	}

	override onWillAppear(ev: WillAppearEvent): void {
		if (ev.action.isKey()) this.decks.attachInbox(ev.action.id, ev.action.device.id, ev.action);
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

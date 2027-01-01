
import { TransportRegistry, SLOT_REGISTERED_EVENT, SLOT_UNREGISTERED_EVENT } from "./TransportRegistry";
import { Transporter } from "./Transporter";
import { ComponentBase, IBaseProp, detachBeforeDispose } from "./componentBase";
import { Application } from "../application";
import { EventArgs } from "./types";
import { Transport } from "./Transport";
import { Component } from "./Component";
import { contentBlocks } from "./contentBlockRegistry";
import { reportError } from "../common/diagnostics";
import { TRANSITION_SLOT } from "./optionsSlots";

function isLeaving(child: ComponentBase): boolean {
    return child.isDisposed || typeof (child as any)._disposing?.then === 'function';
}

function hasLeaveTransition(child: ComponentBase): boolean {
    const options = (child as any)._motif?.options;
    return !child.isDisposed && child.element?.nodeType === 1 && !!(options?.transitionOut || options?.[TRANSITION_SLOT]);
}

export class TransportTo extends Component<any, { name: string }> {
    private _onAddRef?: (c: ComponentBase) => void;
    private _onRemoveRef?: (c: ComponentBase) => void;
    private _slotRegisteredListener?: () => void;
    private _slotUnregisteredListener?: () => void;
    private _transported: ComponentBase[] = [];
    private _countedLive = false;
    constructor(props: IBaseProp<{ name: string }>) {
        super('div', props);
        contentBlocks.live++;
        this._countedLive = true;
    }

    private _handleSlotChange = (eventArgs: { name: string, slot: Transport }) => {
        if (eventArgs.name === this.props.name) {
            const slot = eventArgs.slot;
            if (slot.mode !== 'merge') {
                slot.clearSlot?.();
            }
            const all = [...(this.childs || []), ...this.controls.items];
            this._send(all, slot, error => reportError('MJX123', error, String(SLOT_REGISTERED_EVENT)));
        }
    };

    private _send(children: ComponentBase[], slot: ComponentBase, failed: (error: unknown) => void) {
        this._rememberTransported(children);
        for (const child of children) {
            try { this._deliver(child, slot); } catch (error) { failed(error); }
        }
    }

    private _deliver(child: ComponentBase, slot: ComponentBase) {
        if (isLeaving(child) && (child.parent?.isDisposed || !hasLeaveTransition(child))) return;
        Transporter.transport(child, slot);
        if (!isLeaving(child)) return;
        if (hasLeaveTransition(child)) this._leaveInSlot(child, slot);
        else void detachBeforeDispose(child, true);
    }

    private _leaveInSlot(child: ComponentBase, slot: ComponentBase) {
        const element = child.element as Element;
        let awaited = (child as any)._disposing;
        const left = () => {
            const current = (child as any)._disposing;
            if (current !== awaited && typeof current?.then === 'function') {
                awaited = current;
                current.then(left, left);
                return;
            }
            slot.controls?.silentUnlink(child);
            element.remove();
        };
        awaited.then(left, left);
    }

    private _rememberTransported(children: ComponentBase[]) {
        const kept = this._transported.filter(c => !c.isDisposed);
        for (const child of children) {
            if (!kept.includes(child)) kept.push(child);
        }
        this._transported = kept;
    }

    private _clearChildrenFromSlot = (slot: ComponentBase) => {
        (this.childs || []).forEach(child => {
            slot.controls.remove(child);
            child.dispose();
        });
        (this.controls.items || []).forEach(child => {
            slot.controls.remove(child);
            child.dispose();
        });
    };

    initializeComponent(sender: ComponentBase) {
        let slot = TransportRegistry.getSlot(this.props.name) as Transport | undefined;
        if (slot) {
            if (slot.mode !== 'merge') {
                slot.clearSlot?.();
            }
            const all = [...(this.childs || []), ...this.controls.items];
            this._send(all, slot, error => reportError('MJX122', error, 'initializeComponent'));
        }

        this._slotRegisteredListener = Application.main.on(SLOT_REGISTERED_EVENT, this._handleSlotChange as any);
        this._slotUnregisteredListener = Application.main.on(SLOT_UNREGISTERED_EVENT, (eventArgs: { name: string, slot: ComponentBase } | any) => {
            if (eventArgs.name === this.props.name) {
                this._clearChildrenFromSlot(eventArgs.slot);
            }
        });;

        this._onAddRef = (child: ComponentBase) => {
            this.motif.trigger('controladded', { control: child });
            const currentSlot = TransportRegistry.getSlot(this.props.name);
            if (currentSlot) {
                this._rememberTransported([child]);
                this._deliver(child, currentSlot);
            }
        };
        this._onRemoveRef = (child: ComponentBase) => {
            const currentSlot = TransportRegistry.getSlot(this.props.name);
            if (currentSlot) {
                currentSlot.controls.remove(child);
            }
            this._transported = this._transported.filter(c => c !== child);
        };
        this.controls.onAdd = this._onAddRef;
        this.controls.onRemove = this._onRemoveRef;


    }

    public __detachBeforeDispose(): void {
        for (const child of this._transported) {
            if (!child.isDisposed) void detachBeforeDispose(child);
        }
    }

    public onDisposing(sender: ComponentBase, e: EventArgs): void {
        if (this._countedLive) {
            this._countedLive = false;
            contentBlocks.live--;
        }
        const currentSlot = TransportRegistry.getSlot(this.props.name);
        for (const child of this._transported || []) {
            currentSlot?.controls.remove(child);
            child.dispose();
        }

        if (this._slotRegisteredListener) {
            Application.main.off(SLOT_REGISTERED_EVENT, this._handleSlotChange as any);
            this._slotRegisteredListener = undefined;
        }
        if (this._slotUnregisteredListener) {
            this._slotUnregisteredListener();
            this._slotUnregisteredListener = undefined;
        }
        if (this.controls.onAdd === this._onAddRef) this.controls.onAdd = undefined;
        if (this.controls.onRemove === this._onRemoveRef) this.controls.onRemove = undefined;
        this._onAddRef = undefined;
        this._onRemoveRef = undefined;
        this._transported = [];
    }
}
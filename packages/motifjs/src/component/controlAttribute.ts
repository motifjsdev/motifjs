import { IAttribute } from "../common/IAttribute";
import { ComponentBase } from "./componentBase";
import { effect } from "../store/reactivity-core";
import { effectOwner } from "../devtools/reactivity";
import { Binding, keepsTypedNumber } from "../bindings/Binding";
import { IBaseBinding } from "../bindings/IBaseBinding";
import { isComponentLike } from "./componentBase";
import { reportError } from "../common/diagnostics";
import { isDomElement } from "../common/functions";
import { IDisposable } from "../disposable/IDisposable";
import { addHold, attrHolds, holdsKey, keepOwn, NO_OWN, NO_RECORD, OWN_BELOW, writeProperty } from "./attrHold";

export type ElementTypes = Node | Element | HTMLElement | Text | DocumentFragment | Comment | HTMLDivElement;

export const FORM_ACTION_ATTRS = new Set<string>(['action', 'formaction']);

type FormActionEntry = { handler: Function; owner: ComponentBase<any, any> };
const formActions = new WeakMap<Element, FormActionEntry>();
const formActionRoots = new WeakSet<Node>();
const formActionProbes = new WeakSet<Element>();

function onFormActionSubmit(e: Event) {
    if (e.defaultPrevented) return;
    const form = e.target as HTMLFormElement | null;
    if (!form || typeof FormData === 'undefined') return;
    const submitter = ((e as SubmitEvent).submitter ?? null) as HTMLElement | null;
    let entry: FormActionEntry | undefined;
    if (submitter) {
        entry = formActions.get(submitter);
        if (!entry && submitter.hasAttribute('formaction')) return;
    }
    if (!entry) entry = formActions.get(form);
    if (!entry) return;
    e.preventDefault();
    if (entry.owner.isDisposed) {
        formActions.delete(submitter && formActions.get(submitter) === entry ? submitter : form);
        return;
    }
    let data: FormData;
    try {
        data = submitter ? new FormData(form, submitter) : new FormData(form);
    } catch {
        data = new FormData(form);
    }
    const fn = entry.handler as any;
    let res: any;
    try {
        res = fn.length <= 1 ? fn(data) : fn(entry.owner, data);
    } catch (error) {
        reportError('MJX123', error, 'submit');
    }
    if (res && typeof res.then === 'function') {
        res.then(undefined, (error: unknown) => reportError('MJX123', error, 'submit'));
    }
}

function listenFormActionRoot(root: Node | null) {
    if (!root || formActionRoots.has(root)) return;
    formActionRoots.add(root);
    root.addEventListener('submit', onFormActionSubmit);
}

function listenFormActions(el: Element) {
    listenFormActionRoot(el.ownerDocument);
    if (formActionProbes.has(el)) return;
    formActionProbes.add(el);
    const type = el.tagName === 'FORM' ? 'submit' : 'click';
    const probe = () => {
        el.removeEventListener(type, probe);
        formActionProbes.delete(el);
        const root = el.getRootNode();
        if (root !== el.ownerDocument) listenFormActionRoot(root);
    };
    el.addEventListener(type, probe);
}

const METHOD_ATTRS = new Set<string>([
    'focus', 'blur', 'click', 'pause', 'submit', 'reset',
    'scrollTo', 'scrollBy', 'select', 'scrollIntoView',
    'requestFullscreen', 'exitFullscreen',
    'requestPointerLock', 'exitPointerLock',
    'play', 'requestPictureInPicture', 'exitPictureInPicture',
    'show', 'showModal', 'close', 'showPopover', 'hidePopover', 'togglePopover',
    'requestSubmit', 'checkValidity', 'reportValidity', 'showPicker', 'load',
    'setSelectionRange', 'setRangeText', 'setPointerCapture', 'releasePointerCapture', 'fastSeek'
]);

const OPEN_METHODS: Record<string, string> = { show: 'close', showModal: 'close', showPopover: 'hidePopover' };
const WHEN_TRUTHY_METHODS = new Set<string>(['close', 'hidePopover', 'requestSubmit', 'checkValidity', 'reportValidity', 'showPicker', 'load']);
const ARGUMENT_METHODS = new Set<string>(['setSelectionRange', 'setRangeText', 'setPointerCapture', 'releasePointerCapture', 'fastSeek']);
const DOCUMENT_METHODS = new Set<string>(['exitFullscreen', 'exitPointerLock', 'exitPictureInPicture']);

function callDocumentMethod(doc: Document | null, name: string) {
    try {
        const d: any = doc;
        if (d && typeof d[name] === 'function') {
            const p = d[name]();
            if (p && typeof p.then === 'function') p.catch(() => { });
        }
    } catch { }
}

const PROPERTY_FIRST = new Set<string>(['checked', 'selected', 'muted', 'indeterminate', 'srcObject']);
const PROPERTY_VALUES = new Set<string>(['value', 'textContent', 'innerText', 'innerHTML']);

export class controlAttribute<ElementType extends ElementTypes> implements IAttribute<ComponentBase<ElementType, any>> {
    private _parent: ComponentBase<ElementType, any>;
    private _attrMapStore?: Map<string | symbol, any>;
    private _watchersStore?: Map<string | symbol, { stop: () => void, binding?: IBaseBinding }>;
    private _formActionElement?: Element;
    constructor(parent: ComponentBase<ElementType, any>) {
        this._parent = parent;
    }
    private get _attrMap(): Map<string | symbol, any> { return attrHolds.writer === this ? NO_RECORD : (this._attrMapStore ??= new Map()); }
    private get _watchers(): Map<string | symbol, { stop: () => void, binding?: IBaseBinding }> { return this._watchersStore ??= new Map(); }

    /** @deprecated The single source is `_attrMap`; a view derived from it for reading the old way. */
    get attributes(): { name: string, value: any }[] {
        return Array.from(this._attrMap.entries(), ([name, value]) => ({ name: String(name), value }));
    }
    add(attribute: object | string): ComponentBase<ElementType, any> {
        if (attribute !== null && typeof attribute === 'object' && !Array.isArray(attribute)) {
            const bag = attribute as Record<string | symbol, any>;
            Reflect.ownKeys(bag).forEach(key => {
                this.parse(bag[key], key);
            });
        }
        return this._parent;

    };
    remove(key: string): ComponentBase<ElementType, any> {
        if (attrHolds.live !== 0 && holdsKey(this, key)) {
            this._release(key);
            this._attrMapStore?.delete(key);
            keepOwn(this, key, undefined);
            return this._parent;
        }
        this._release(key);
        this._attrMap.delete(key);
        const el = this._getElement();
        if (el) {
            try { el.removeAttribute(key); } catch { }
        }
        return this._parent;
    };
    has(key: string): boolean {

        if (isDomElement(this._parent.element)) {
            return this._parent.element.hasAttribute(key)
        }
        return false;
    };
    get(key: string): string | null {
        const el = this._getElement();
        if (el) {
            const v = el.getAttribute(key);
            if (v != null) return v;
        }
        if (attrHolds.live !== 0 && holdsKey(this, key)) return null;
        const val = this._attrMap.get(key);
        return val == null ? null : String(val);
    };

    hold(attribute: object): IDisposable {
        const bag = attribute as Record<string | symbol, any>;
        const keys = attribute !== null && typeof attribute === 'object' && !Array.isArray(attribute) ? Reflect.ownKeys(bag) : [];
        const slots = new Array(keys.length * 3);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            slots[i * 3] = key;
            slots[i * 3 + 1] = bag[key];
            slots[i * 3 + 2] = holdsKey(this, key) ? OWN_BELOW : this._ownValue(key);
        }
        return addHold(this, slots);
    };

    parse(values: any, key: any) {
        this._release(key);
        if (typeof values === 'function') {
            const run = () => effect(() => {
                const v = values();
                this._applyValue(key, v);
            });
            /* @DEV-ONLY */ effectOwner(this._parent, 'attr:' + String(key));
            let current = run();
            const stop = () => { try { current(); } catch { } };

            const binding: IBaseBinding = {
                propertyName: `__attr:${String(key)}`,
                dataSource: null,
                activate() { /* no-op */ },
                deactivate: () => { stop(); this._forgetFormAction(key); },
                reActivate: () => {
                    stop();
                    /* @DEV-ONLY */ effectOwner(this._parent, 'attr:' + String(key));
                    current = run();
                }
            } as any;
            try { this._parent.bindings.add(binding); } catch { }
            this._watchers.set(key, { stop, binding });
        } else {
            this._applyValue(key, values);
        }
    }

    private _applyValue(key: string | symbol, raw: any) {
        if (!key) return;
        if (attrHolds.live !== 0 && attrHolds.writer !== this && keepOwn(this, key, raw)) return;
        const el = this._getElement();

        if (typeof key === 'string' && FORM_ACTION_ATTRS.has(key.toLowerCase())) {
            if (typeof raw === 'function') {
                if (el) {
                    formActions.set(el, { handler: raw, owner: this._parent });
                    this._formActionElement = el;
                    try { el.removeAttribute(key); } catch { }
                    listenFormActions(el);
                }
                this._attrMap.delete(key);
                return;
            }
            this._forgetFormAction(key);
        }

        try {
            if (typeof raw === 'function') {
                raw = raw();
                if (typeof raw === 'function') {
                    raw = raw();
                }
            }
        } catch {
        }

        if (el && typeof key === 'string' && METHOD_ATTRS.has(key)) {
            const k = key as string;
            const method = (el as any)[k];
            const schedule = (fn: () => void) => { try { queueMicrotask(fn); } catch { try { setTimeout(fn, 0); } catch { } } };
            const cacheValue = () => {
                this._attrMap.set(key, raw);
            };
            if (DOCUMENT_METHODS.has(k)) {
                schedule(() => { if (raw) callDocumentMethod(el.ownerDocument, k); });
                cacheValue();
                return;
            }
            if (typeof method === 'function') {
                const invoke = (fn: Function, arg?: any) => {
                    try {
                        if (Array.isArray(arg)) {
                            fn.apply(el, arg);
                        } else if (arg === undefined) {
                            fn.call(el);
                        } else {
                            fn.call(el, arg);
                        }
                    } catch { }
                };

                if (k === 'focus') {
                    const action = () => {
                        if (raw === false) {
                            const blur = (el as any).blur; if (typeof blur === 'function') invoke(blur);
                        } else if (raw && typeof raw === 'object') {
                            invoke(method, raw);
                        } else {
                            invoke(method);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'blur' || k === 'click' || k === 'pause' || k === 'submit' || k === 'reset') {
                    const action = () => { if (raw) invoke(method); };
                    schedule(action);
                    cacheValue();
                    return;
                }
                if (k === 'scrollTo' || k === 'scrollBy') {
                    const action = () => {
                        if (Array.isArray(raw) || (raw && typeof raw === 'object')) {
                            invoke(method, raw);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'select') {
                    const action = () => {
                        if (raw) {
                            invoke(method);
                        } else {
                            const inp: any = el as any;
                            if (typeof inp.setSelectionRange === 'function') {
                                try { inp.setSelectionRange(0, 0); } catch { }
                            }
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'scrollIntoView') {
                    const action = () => {
                        if (raw === true || raw == null) {
                            invoke(method);
                        } else {
                            invoke(method, raw);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }
                if (k === 'requestFullscreen') {
                    const action = () => {
                        if (raw) {
                            invoke(method);
                        } else {
                            try { const d: any = el.ownerDocument; if (d && d.fullscreenElement === el) callDocumentMethod(d, 'exitFullscreen'); } catch { }
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'requestPointerLock') {
                    const action = () => {
                        if (raw) {
                            invoke(method);
                        } else {
                            callDocumentMethod(el.ownerDocument, 'exitPointerLock');
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'play') {
                    const action = () => {
                        if (raw) {
                            try { const p = method.call(el); if (p && typeof p.then === 'function') p.catch(() => { }); } catch { }
                        } else {
                            const pause = (el as any).pause; if (typeof pause === 'function') invoke(pause);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'requestPictureInPicture') {
                    const action = () => {
                        if (raw) {
                            try { const p = method.call(el); if (p && typeof p.then === 'function') p.catch(() => { }); } catch { }
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }
                if (k in OPEN_METHODS) {
                    const action = () => {
                        if (raw === false) {
                            const other = (el as any)[OPEN_METHODS[k]]; if (typeof other === 'function') invoke(other);
                        } else if (raw) {
                            invoke(method);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (k === 'togglePopover') {
                    const action = () => {
                        if (typeof raw === 'boolean') {
                            try { method.call(el, raw); } catch { }
                        } else if (raw) {
                            invoke(method);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (WHEN_TRUTHY_METHODS.has(k)) {
                    const action = () => {
                        if (raw === true) {
                            invoke(method);
                        } else if (raw) {
                            invoke(method, raw);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (ARGUMENT_METHODS.has(k)) {
                    const action = () => {
                        if (raw !== undefined && raw !== null && raw !== false) {
                            invoke(method, raw);
                        }
                    };
                    schedule(action);
                    cacheValue();
                    return;
                }

                if (raw === undefined || raw === null || raw === false) {
                    this._attrMap.delete(key);
                    return;
                }
                cacheValue();
                return;
            }
        }

        if (typeof key === 'string' && PROPERTY_FIRST.has(key)) {
            const target = (this._parent.element as any) ?? el;
            if (target) {
                try {
                    if (key === 'srcObject') {
                        target.srcObject = raw ?? null;
                    } else {
                        target[key] = !!raw;
                    }
                } catch { }
            }
            if (raw === undefined || raw === null || raw === false) {
                this._attrMap.delete(key);
            } else {
                this._attrMap.set(key, raw);
            }
            return;
        }

        if (typeof raw === 'boolean' && typeof key === 'string' && (key.startsWith('aria-') || key.startsWith('data-'))) {
            if (el) { try { (el as Element).setAttribute(key, String(raw)); } catch { } }
            this._attrMap.set(key, raw);
            return;
        }

        const isUnset = raw === undefined || raw === null || raw === false;
        const isBool = typeof raw === 'boolean';

        if (isUnset) {
            if (typeof key === 'string' && PROPERTY_VALUES.has(key) && this._attrMap.has(key)) {
                try {
                    const target = this._parent.element as any;
                    if (key !== 'value' || !keepsTypedNumber(target, raw)) writeProperty(target, key, key === 'value' ? undefined : '');
                } catch { }
            }
            if (el) { try { (el as Element).removeAttribute(String(key)); } catch { } }
            this._attrMap.delete(key);
            return;
        }

        if (key === 'value') {
            try {
                const input = (this._parent.element as any) as HTMLInputElement;
                const next = String(raw);
                if (input.value !== next && !keepsTypedNumber(input, raw)) { input.value = next; }
            } catch { }
        } else if (key === 'textContent' || key === 'innerText' || key === 'innerHTML') {
            if (isComponentLike(raw)) { this._parent.setText(raw as any); return; }
            try { (this._parent.element as any)[key as any] = raw; } catch { }
        } else {
            if (el) {
                try {
                    if (isBool && raw === true) {
                        (el as Element).setAttribute(String(key), '');
                    } else {
                        (el as Element).setAttribute(String(key), raw);
                    }
                } catch { }
            }
        }

        this._attrMap.set(key, raw);
    }

    private _release(key: string | symbol) {
        this._forgetFormAction(key);
        const stopper = this._watchersStore?.get(key);
        if (!stopper) return;
        try { stopper.stop(); } catch { }
        try { stopper.binding && this._parent.bindings.remove(stopper.binding); } catch { }
        this._watchersStore!.delete(key);
    }

    private _ownValue(key: string | symbol): any {
        const el = this._getElement();
        if (!el || typeof key !== 'string') return undefined;
        if (FORM_ACTION_ATTRS.has(key.toLowerCase())) {
            const entry = formActions.get(el);
            if (entry) return entry.handler;
        }
        if (METHOD_ATTRS.has(key) && (DOCUMENT_METHODS.has(key) || typeof (el as any)[key] === 'function')) return NO_OWN;
        if (PROPERTY_FIRST.has(key) || PROPERTY_VALUES.has(key)) return (el as any)[key];
        const value = el.getAttribute(key);
        return value === null ? undefined : value;
    }

    private _forgetFormAction(key: string | symbol) {
        if (typeof key !== 'string' || !FORM_ACTION_ATTRS.has(key.toLowerCase())) return;
        if (attrHolds.live !== 0 && attrHolds.writer !== this && holdsKey(this, key)) return;
        const el = this._formActionElement ?? this._getElement();
        if (el) formActions.delete(el);
        this._formActionElement = undefined;
    }

    private _getElement(): Element | null {
        const el = this._parent?.element as unknown;
        if (isDomElement(el)) return el;
        return null;
    }

    public hasMethodState(key: string): boolean {
        const el = this._getElement();
        if (!el || !key) return false;
        return !!this.getMethodState(key);
    }

    public getMethodState(key: string): any {
        const el = this._getElement();
        if (!el || !key) return false;
        const k = String(key);
        switch (k) {
            case 'focus':
            case 'blur':
                try { return (el.getRootNode() as any).activeElement === el; } catch { return false; }
            case 'select': {
                const inp: any = el as any;
                if (typeof inp.selectionStart === 'number' && typeof inp.selectionEnd === 'number') {
                    try { return (inp.selectionEnd - inp.selectionStart) > 0; } catch { return false; }
                }
                return false;
            }
            case 'scrollIntoView':
                return false;
            case 'click':
                return false;
            default:
                return false;
        }
    }
}
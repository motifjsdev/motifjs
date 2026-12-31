import { ComponentBase } from "../component/componentBase";
import { resolveComponent } from "../component/resolveComponent";
import { makeFragment } from "../component/componentSlots";
import { effect, untracked } from "../store/reactivity-core";
import { effectOwner } from "../devtools/reactivity";
import { getRaw } from "../store/common";
import { motifError, reportError, reportWarning } from "../common/diagnostics";
import { F_ROW_FAILED, F_ROW_SLOT, hasFlag, isListAdopted, noteListAdopted, noteListContainer, setFlag } from "../component/componentBase";
import { findAppendableComponent } from "../common/functions";
import { sliceRemaining, sliceDefer, sliceCancel } from "../component/slices";
import { dom } from "../core/dom";
import { IBaseBinding } from "./IBaseBinding";


export interface ListBindingOptions {
    reuse?: boolean;
}

type RowFailure = { index: number; error: unknown; row?: ComponentBase };

type SliceSlot = ComponentBase & { item: any; raw: object | null; occurrence: number; at: number };

let SliceRow: (new (list: ListBinding, item: any, raw: object | null, occurrence: number, at: number) => SliceSlot) | null = null;

function sliceSlot(list: ListBinding, item: any, raw: object | null, occurrence: number, at: number): SliceSlot {
    if (SliceRow === null) {
        SliceRow = class extends ComponentBase<Comment> {
            constructor(private readonly list: ListBinding, readonly item: any, readonly raw: object | null, readonly occurrence: number, public at: number) {
                super(dom.createComment('h') as Comment, {} as any);
            }
            _materialize(): void {
                this.list._materialize(this);
            }
        };
    }
    const slot = new SliceRow(list, item, raw, occurrence, at);
    setFlag(slot, F_ROW_SLOT, true);
    return slot;
}

export class ListBinding implements IBaseBinding {
    propertyName: string = "__list__";
    dataSource: any;
    dataMember?: string | undefined;
    formatString?: string | undefined;
    converter?: ((value: any) => any) | undefined;
    converterBack?: ((value: any) => any) | undefined;
    updateMode?: "onPropertyChanged" | "onValidation" | "never" | undefined;
    private _isActive = false;
    private _effectCleanup?: () => void;
    private _rendered: ComponentBase[] = [];
    private _identityMap = new WeakMap<object, ComponentBase[]>();
    private container: ComponentBase = makeFragment();
    private _held: RowFailure[] | null = null;
    private _unbuilt: RowFailure[] | null = null;
    constructor(private component: ComponentBase,
        private itemsFn: () => any[] | Iterable<any>,
        private renderFn: (item: any, index: number) => ComponentBase,
        private options?: ListBindingOptions) {
        noteListContainer(this.container, this);
        this.component.controls.add(this.container);

    }
    activate(): void { if (this._isActive) return; this._isActive = true; this._setupBinding(); }
    deactivate(): void {
        if (!this._isActive) return;
        this._isActive = false;
        if (this._effectCleanup) {
            this._effectCleanup();
            this._effectCleanup = undefined;
        }
        this._disposeAll();
    }
    pause(): void {
        if (this._effectCleanup) {
            this._effectCleanup();
            this._effectCleanup = undefined;
        }
    }
    reActivate(): void {
        if (!this._isActive) return this.activate();
        this.pause();
        this._setupBinding();
    }
    private _disposeAll() {
        this._rendered.forEach(c => { try { c.dispose && c.dispose(); } catch { } });
        this._rendered = [];
        this._identityMap = new WeakMap();
    }
    private _toArray(src: any): any[] {
        if (!src) return [];
        if (Array.isArray(src)) return src;
        if (typeof src === 'function') return this._toArray(src());
        if (src[Symbol.iterator]) return Array.from(src as Iterable<any>);
        return [];
    }
    private _getComponentKey(comp: ComponentBase): any {
        try {
            const p: any = (comp as any).props;
            if (p && typeof p.indexkey === 'function') {
                return p.indexkey();
            }
            if (p && typeof p.indexkey !== 'undefined' && p.indexkey !== null) {
                return p.indexkey;
            }
        } catch { }
        try {
            const k = (comp as any).motif.options?.__key;
            if (typeof k !== 'undefined') return k;
        } catch { }
        return undefined;
    }

    private isPreCreated(comp: ComponentBase): boolean {
        return comp.element !== null || comp.parent !== null;
    }

    private _host(): ComponentBase | null {
        return findAppendableComponent(this.container) ?? null;
    }

    private _make(item: any, idx: number, raw: object | null, occurrence: number, host: ComponentBase | null, budget: { left: number }, failures: RowFailure[]): ComponentBase {
        if (host === null || budget.left > 0) {
            budget.left--;
            try {
                return this._render(item, idx);
            } catch (error) {
                failures.push({ index: idx, error });
                const failed = sliceSlot(this, item, raw, occurrence, idx);
                try { (failed as any)._base.itemRef = item; } catch { }
                setFlag(failed, F_ROW_FAILED, true);
                return failed;
            }
        }
        const slot = sliceSlot(this, item, raw, occurrence, idx);
        try { (slot as any)._base.itemRef = item; } catch { }
        sliceDefer(slot, host);
        return slot;
    }

    _materialize(slot: SliceSlot): void {
        if (slot.isDisposed || this.container.isDisposed || slot.parent !== this.container) return;
        const items = this.container.controls.items;
        const at = items[slot.at] === slot ? slot.at : items.indexOf(slot);
        const index = this._rendered[slot.at] === slot ? slot.at : this._rendered.indexOf(slot);
        let row: ComponentBase;
        try {
            row = this._render(slot.item, index >= 0 ? index : Math.max(0, at));
        } catch (error) {
            setFlag(slot, F_ROW_FAILED, true);
            throw error;
        }
        if (index >= 0) this._rendered[index] = row;
        if (slot.raw !== null) {
            const list = this._identityMap.get(slot.raw);
            const k = list ? list.indexOf(slot) : -1;
            if (list && k >= 0) list[k] = row;
        }
        const slotOptions: any = slot.motif.options;
        const rowOptions: any = row.motif.options;
        if (rowOptions && !rowOptions.placeholder && slotOptions.placeholder) {
            rowOptions.placeholder = slotOptions.placeholder;
            slotOptions.placeholder = undefined;
        }
        try {
            this.container.controls._swap(slot, row, at);
        } catch (error) {
            const trace: Node | undefined = isListAdopted(row) ? undefined : rowOptions?.placeholder;
            this._rowFailed(row);
            trace?.parentNode?.removeChild(trace);
            throw error;
        }
    }

    _rowFailed(row: ComponentBase): void {
        if (isListAdopted(row)) return;
        setFlag(row, F_ROW_FAILED, true);
        sliceCancel(row);
        try { row.dispose(); } catch { }
    }

    private _render(item: any, idx: number): ComponentBase {
        return untracked(() => {
            const rendered = this.renderFn(item, idx);
            return this.processRendered(rendered, item);
        });
    }

    private processRendered(rendered: any, item: any): ComponentBase {
        const component: ComponentBase = resolveComponent(rendered);
        if (!(component instanceof ComponentBase)) {
            throw motifError('MJX201');
        }

        try { (component as any)._base.itemRef = item; } catch { }
        try { (component.motif.options as any).__fromList = true; } catch { }

        noteListAdopted(component);

        return component;
    }
    private olditems: any[] = [];

    private get _indexSensitive(): boolean {
        try { return this.renderFn.length >= 2; } catch { return true; }
    }

    private static _isPrimitive(v: any): boolean {
        return v === null || typeof v !== 'object';
    }

    private _setupBinding() {
        const update = () => {
            const host = this._host();
            const budget = { left: host === null ? Infinity : sliceRemaining(host) };
            const source = this._toArray(this.itemsFn());
            const rawSource = getRaw(source);
            const count = source.length;
            let items: any[];
            if (rawSource === source) {
                items = source;
            } else {
                items = new Array(count);
                for (let i = 0; i < count; i++) {
                    if (i in rawSource) items[i] = source[i];
                    else void source[i];
                }
            }
            const prevItems = this.olditems;
            const prevComponents = this._rendered;
            if (this.olditems.length > 0) {
                const currentRaws = new Set<any>();
                for (let i = 0; i < count; i++) currentRaws.add(getRaw(items[i]));
                for (const old of this.olditems) {
                    const raw = getRaw(old);
                    if (!currentRaws.has(raw)) {
                        const list = this._identityMap.get(raw);
                        if (list) {
                            this._identityMap.delete(raw);
                            for (const component of list) {
                                try { component.dispose(); } catch { }
                            }
                        }
                    }
                }
            }

            const newComponents: ComponentBase[] = [];
            const failures: RowFailure[] = [];
            const usedComponents = new Set<ComponentBase>();
            const seenKeys = new Map<any, number>();

            const claimed = new Set<ComponentBase>();
            const positionalReuse = new Map<number, ComponentBase>();
            const isReusable = (c: ComponentBase | undefined): c is ComponentBase =>
                !!c && !c.isDisposed && !claimed.has(c) && !isListAdopted(c) && !hasFlag(c, F_ROW_FAILED);

            const shared = Math.min(items.length, prevItems.length);
            for (let i = 0; i < shared; i++) {
                const it = items[i];
                if (!ListBinding._isPrimitive(it)) continue;
                if (!Object.is(prevItems[i], it)) continue;
                const comp = prevComponents[i];
                if (!isReusable(comp)) continue;
                positionalReuse.set(i, comp);
                claimed.add(comp);
            }

            let valuePool: Map<any, ComponentBase[]> | null = null;
            if (!this._indexSensitive) {
                valuePool = new Map<any, ComponentBase[]>();
                for (let i = 0; i < prevItems.length; i++) {
                    const prev = prevItems[i];
                    if (!ListBinding._isPrimitive(prev)) continue;
                    const comp = prevComponents[i];
                    if (!isReusable(comp)) continue;
                    const queue = valuePool.get(prev);
                    if (queue) queue.push(comp); else valuePool.set(prev, [comp]);
                }
            }

            const occurrences = new Map<object, number>();
            items.forEach((item, idx) => {
                let component: ComponentBase;
                if (typeof item === 'object' && item !== null) {
                    const raw = getRaw(item);
                    const occurrence = occurrences.get(raw) ?? 0;
                    occurrences.set(raw, occurrence + 1);
                    let list = this._identityMap.get(raw);
                    if (!list) {
                        list = [];
                        this._identityMap.set(raw, list);
                    }
                    const existing = list[occurrence];
                    if (existing && !existing.isDisposed && !hasFlag(existing, F_ROW_FAILED)) {
                        component = existing;
                    } else {
                        component = this._make(item, idx, raw, occurrence, host, budget, failures);
                        list[occurrence] = component;
                    }
                }
                else {
                    let reused = positionalReuse.get(idx);
                    if (!reused && valuePool) {
                        const queue = valuePool.get(item);
                        if (queue && queue.length) {
                            reused = queue.shift()!;
                            claimed.add(reused);
                        }
                    }
                    if (reused) {
                        component = reused;
                    } else {
                        component = this._make(item, idx, null, 0, host, budget, failures);
                    }
                }
                const userKey = this._getComponentKey(component);
                if (userKey !== undefined && userKey !== null) {
                    if (seenKeys.has(userKey)) {
                        reportWarning('MJX202', [userKey, idx]);
                    } else {
                        seenKeys.set(userKey, idx);
                    }
                }

                if (SliceRow !== null && component instanceof SliceRow) component.at = idx;
                newComponents.push(component);
                usedComponents.add(component);
            });

            occurrences.forEach((count, raw) => {
                const list = this._identityMap.get(raw);
                if (list && list.length > count) list.length = count;
            });

            this._rendered.forEach(comp => {
                if (!usedComponents.has(comp) && !isListAdopted(comp)) {
                    try { comp.dispose(); } catch { }
                }
            });

            untracked(() => {
                this._syncContainer(newComponents, failures);
                for (const { row } of failures) {
                    if (row) this._rowFailed(row);
                }
            });

            this._rendered = newComponents;
            this.olditems = items === source ? source.slice() : items;
            this._held = null;
            if (this.container.isBuilt) this._reportFailures(failures);
            else if (failures.length > 0) this._held = failures;
            return count;
        };
        /* @DEV-ONLY */ effectOwner(this.component, 'list');
        this._effectCleanup = effect(() => update());
    }

    private _reportFailures(failures: RowFailure[]) {
        if (failures.length === 0) return;
        const first = failures.reduce((a, b) => b.index < a.index ? b : a);
        untracked(() => reportError('MJX213', first.error, first.index, failures.length - 1));
    }

    _buildRow(row: ComponentBase): boolean {
        try {
            row.build(false);
            return true;
        } catch (error) {
            this._rowFailed(row);
            const failures = this._unbuilt ??= [];
            const from = failures.length > 0 ? failures[failures.length - 1].index + 1 : 0;
            failures.push({ index: this._rendered.indexOf(row, from), error });
            return false;
        }
    }

    _rowsBuilt(): void {
        const failures = [...this._held ?? [], ...this._unbuilt ?? []];
        this._held = this._unbuilt = null;
        this._reportFailures(failures);
    }

    private _addRow(row: ComponentBase, index: number, failures: RowFailure[], at?: number) {
        if (isDropped(row)) return;
        const controls = this.container.controls;
        try {
            if (at === undefined) controls.add(row); else controls.add(at, row);
        } catch (error) {
            failures.push({ index, error, row });
        }
    }

    private _syncContainer(newComponents: ComponentBase[], failures: RowFailure[]) {
        const controls = this.container.controls;
        const items = controls.items;

        if (items.length === 0) {
            newComponents.forEach((comp, i) => this._addRow(comp, i, failures));
            return;
        }

        if (newComponents.length >= items.length) {
            let appendOnly = true;
            for (let i = 0; i < items.length; i++) {
                if (newComponents[i] !== items[i]) {
                    appendOnly = false;
                    break;
                }
            }

            if (appendOnly && newComponents.length > items.length) {
                const existing = new Set(items);
                for (let i = items.length; i < newComponents.length; i++) {
                    if (existing.has(newComponents[i])) {
                        appendOnly = false;
                        break;
                    }
                    existing.add(newComponents[i]);
                }
            }

            if (appendOnly) {
                for (let i = items.length; i < newComponents.length; i++) {
                    this._addRow(newComponents[i], i, failures);
                }
                return;
            }
        }

        const oldIndex = new Map<ComponentBase, number>();
        items.forEach((c, i) => oldIndex.set(c, i));
        const sources = newComponents.map(c => {
            const oi = oldIndex.get(c);
            return oi === undefined ? -1 : oi;
        });

        const stable = new Set(longestIncreasingIndices(sources));

        if (newComponents.length === items.length && isPermutation(sources, newComponents, this.container)) {
            controls._reorder(newComponents, stable);
            return;
        }

        let anchor: ComponentBase | null = null;
        for (let i = newComponents.length - 1; i >= 0; i--) {
            const comp = newComponents[i];
            try {
                if (sources[i] === -1) {
                    if (anchor) {
                        const at = items.indexOf(anchor);
                        this._addRow(comp, i, failures, at >= 0 ? at : items.length);
                    } else {
                        this._addRow(comp, i, failures);
                    }
                } else if (!stable.has(i)) {
                    controls.move(comp, anchor);
                }
            } catch { }
            if (!comp.isDisposed && !isDropped(comp)) anchor = comp;
        }
    }
}

function isDropped(row: ComponentBase): boolean {
    return hasFlag(row, F_ROW_FAILED) && !hasFlag(row, F_ROW_SLOT);
}

function isPermutation(sources: number[], components: ComponentBase[], owner: ComponentBase): boolean {
    const seen = new Uint8Array(sources.length);
    for (let i = 0; i < sources.length; i++) {
        const s = sources[i];
        if (s === -1 || seen[s]) return false;
        seen[s] = 1;
        const c = components[i];
        if (c.isDisposed || c.parent !== owner) return false;
    }
    return true;
}

function longestIncreasingIndices(sources: number[]): number[] {
    const predecessors = new Array<number>(sources.length).fill(-1);
    const tails: number[] = [];

    for (let i = 0; i < sources.length; i++) {
        const v = sources[i];
        if (v === -1) continue;
        if (tails.length === 0 || sources[tails[tails.length - 1]] < v) {
            predecessors[i] = tails.length > 0 ? tails[tails.length - 1] : -1;
            tails.push(i);
            continue;
        }
        let lo = 0, hi = tails.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (sources[tails[mid]] < v) lo = mid + 1; else hi = mid;
        }
        if (v < sources[tails[lo]]) {
            predecessors[i] = lo > 0 ? tails[lo - 1] : -1;
            tails[lo] = i;
        }
    }

    const result: number[] = [];
    let u = tails.length > 0 ? tails[tails.length - 1] : -1;
    while (u !== -1) {
        result.push(u);
        u = predecessors[u];
    }
    return result.reverse();
}
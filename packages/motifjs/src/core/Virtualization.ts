
import { Component } from '../component/Component';
import { findAppendableComponent } from '../common/functions';
import { ComponentBase, notifyDeactivated } from '../component/componentBase';
import { effect, untracked } from '../store/reactivity-core';
import { engine } from '../store';
import { getRaw } from '../store/common';
import { internalState } from '../devtools/devbus';
import { effectOwner } from '../devtools/reactivity';
import { reportError, reportWarning } from '../common/diagnostics';

export interface VirtualizationDataRequest {
    page: number;
    pageSize: number;
    scrollTop: number;
}

export interface VirtualizationDataResponse<T> {
    items: T[];
    totalCount: number;
    hasMore: boolean;
}

export interface VirtualizationState<T> {
    isLoading: boolean;
    isInitialized: boolean;
    currentPage: number;
    totalCount: number;
    hasMore: boolean;
    error?: Error;
    data: T[];
}

export interface VirtualizationProps<T> {
    dataRequest: (request: VirtualizationDataRequest) => Promise<VirtualizationDataResponse<T>>;
    itemTemplate: (item: T, index: number) => any;
    itemHeight: number | ((item: T, index: number) => number);
    pageSize?: number;
    renderMode?: 'item' | 'page';
    mainTemplate?: (content: Component, state: VirtualizationState<T>) => any;
    loadingTemplate?: (state: VirtualizationState<T>) => any;
    emptyTemplate?: () => any;
    errorTemplate?: (error: Error) => any;
    overscan?: number;
    autoLoad?: boolean;
    autoLoadThreshold?: number;
    overscanPages?: number;
    pageBuffer?: number;
    className?: string;
    style?: Partial<CSSStyleDeclaration>;
    filter?: (item: T[]) => T[];
    cacheSize?: number;
    
    autoRefresh?: boolean; 
    watch?: () => unknown;
}

type VirtualizationInnerState<T> = Omit<VirtualizationState<T>, 'data'> & { dataRevision: number };
type VirtualizationRowFailure = { index: number; error: unknown };
type VirtualizationAnchor = { keys: unknown[]; values: unknown[]; offsets: number[]; visible: number };

export class Virtualization<T = any> extends Component<HTMLDivElement, VirtualizationProps<T>> {
    private readonly _state: VirtualizationInnerState<T>;
    private readonly _publicState: VirtualizationState<T>;
    private _data: T[] = [];
    private _ownsData = false;

    private _virtualContent!: Component<Comment>;
    private _topSpacer!: Component<HTMLDivElement>;
    private _bottomSpacer!: Component<HTMLDivElement>;
    private _cache = new Map<any, ComponentBase>();
    private _view: T[] = [];
    private _occurrence: number[] = [];
    private _occurrenceKeys = new WeakMap<object, object[]>();

    private static readonly MAX_EMPTY_PAGES = 30;
    private static readonly EMPTY_PAGE_WAIT = 100;
    private static readonly MAX_EMPTY_PAGE_WAIT = 5000;
    private _emptyPages = 0;
    private _nextPageTimer: ReturnType<typeof setTimeout> | undefined;
    private _isLoadingMore = false;
    private _emptyRendered: boolean = false;
    private _renderPending = false;

    constructor(props: VirtualizationProps<T>) {
        super('div', props as any);

        if (props.className) this.class.add(props.className);

        this._state = engine.reactive({
            isLoading: false,
            isInitialized: false,
            currentPage: 0,
            totalCount: 0,
            hasMore: true,
            error: undefined,
            dataRevision: 0
        });
        /* @DEV-ONLY */ internalState(this._state);
        const state = this._state;
        const self = this;
        this._publicState = {
            get isLoading() { return state.isLoading; },
            get isInitialized() { return state.isInitialized; },
            get currentPage() { return state.currentPage; },
            get totalCount() { return state.totalCount; },
            get hasMore() { return state.hasMore; },
            get error() { return state.error; },
            get data() { state.dataRevision; return self._data; }
        };

        this._loadMore = this._loadMore.bind(this);
        this._renderLoadingState = this._renderLoadingState.bind(this);
        this._renderErrorState = this._renderErrorState.bind(this);
        this._renderEmptyState = this._renderEmptyState.bind(this);
        this._loadInitial = this._loadInitial.bind(this);
        this.renderViewport = this.renderViewport.bind(this);
        this._makeView();
        if (props.style) Object.assign(this.element.style, props.style);
    }

    contentWrapper = new Component();
    wrapper!: Component;
    private _makeView() {

        this._topSpacer = new Component<HTMLDivElement>('div');
        this._topSpacer.element.style.cssText = 'height: 0px;';
        this._topSpacer.class.add('motif-virtualization-top-spacer');
        this._bottomSpacer = new Component<HTMLDivElement>('div');
        this._bottomSpacer.element.style.cssText = 'height: 0px;';
        this._bottomSpacer.class.add('motif-virtualization-bottom-spacer');

        this._virtualContent = new Component<Comment>(document.createComment(''));  

        if (this.props.mainTemplate) {
            this.contentWrapper.controls.add(this._topSpacer, this._virtualContent, this._bottomSpacer);     
            this.contentWrapper.onBuilding = ((s) => {
                var el = findAppendableComponent(s.parent!);
                if (el) {
                    this.wrapper = el!;
                    this._loadInitial();
                    el.style({ overflowY: 'auto', position: 'relative', overflowAnchor: 'none' });
                    el.motif.on('scroll', this._handleScroll);
                }
            });

            this.controls.add(this.props.mainTemplate(this.contentWrapper, this._publicState));
        } else {
            this.wrapper = this;
            this.element.style.cssText = 'overflow-y: auto; height: 100%; position: relative; overflow-anchor: none;';
            this.controls.add(this._topSpacer, this._virtualContent, this._bottomSpacer);
            this.motif.on('scroll', this._handleScroll); 
        }
    }

    private _initialLoadStarted = false;
    onBuilding() {
        if (this.props.mainTemplate || this._initialLoadStarted) return;
        this._initialLoadStarted = true;
        this._loadInitial();
    }

    onMounted() {
        this._observeResize();
        if (this._renderPending) this.renderViewport();
    }

    onDisposing() {
        clearTimeout(this._nextPageTimer);
        this._stopResizeObserver();
        this._stopDataWatch();
        this._clearContent();
    }

    private _offsets: number[] | null = null;
    private _first = 0;
    private _drawnHeight: number | null = null;
    private _resizeObserver?: ResizeObserver;
    private _observed?: Element;
    private _observedHeight = -1;

    private _fixedHeight(): number | null {
        const h = this.props.itemHeight;
        return typeof h === 'function' ? null : h;
    }

    private _computeOffsets(): void {
        const fn = this.props.itemHeight;
        if (typeof fn !== 'function') { this._offsets = null; return; }
        const view = this._view;
        const offsets = new Array<number>(view.length + 1);
        offsets[0] = 0;
        for (let i = 0; i < view.length; i++) {
            let h = 0;
            try { h = Number(fn(view[i], i)); } catch { h = 0; }
            offsets[i + 1] = offsets[i] + (h > 0 && Number.isFinite(h) ? h : 0);
        }
        this._offsets = offsets;
    }

    private _layoutOffsets(): number[] {
        if (!this._offsets || this._offsets.length !== this._view.length + 1) this._computeOffsets();
        return this._offsets!;
    }

    private _offsetOf(index: number): number {
        const h = this._fixedHeight();
        if (h !== null) return index * h;
        const offsets = this._layoutOffsets();
        return offsets[Math.min(Math.max(0, index), offsets.length - 1)];
    }

    private _restHeight(): number {
        const rest = this._state.hasMore ? Math.max(0, this._state.totalCount - this._data.length) : 0;
        if (rest === 0) return 0;
        const h = this._fixedHeight();
        if (h !== null) return rest * h;
        const total = this._view.length;
        return total > 0 ? Math.round(this._offsetOf(total) / total * rest) : 0;
    }

    private _indexAt(y: number, offsets: number[]): number {
        const total = offsets.length - 1;
        if (total <= 0) return 0;
        let lo = 0, hi = total - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
        }
        return lo;
    }

    private _observeResize(): void {
        const el = this.wrapper?.element as unknown as HTMLElement | undefined;
        if (!el || this._observed === el || this.isDisposed) return;
        const RO = (globalThis as any).ResizeObserver;
        if (typeof RO !== 'function') return;
        this._stopResizeObserver();
        this._observedHeight = el.clientHeight;
        const observer: ResizeObserver = new RO(() => {
            if (this.isDisposed) return;
            const h = el.clientHeight;
            if (h === this._observedHeight) return;
            this._observedHeight = h;
            this.renderViewport();
        });
        observer.observe(el);
        this._resizeObserver = observer;
        this._observed = el;
    }

    private _stopResizeObserver(): void {
        try { this._resizeObserver?.disconnect(); } catch { }
        this._resizeObserver = undefined;
        this._observed = undefined;
    }

    
    private _loadSeq = 0;
    private _dataWatchStop?: () => void;
    private _reloadScheduled = false;
    private _reloadTimes: number[] = [];

    private _stopDataWatch(): void {
        this._dataWatchStop?.();
        this._dataWatchStop = undefined;
    }

    /**
     * Calls dataRequest. With `watch` on, it tracks the reactive data read in the synchronous part of the call
     * and schedules a reload when that data changes. Otherwise the call leaks no dependency to an outer effect.
     */
    private _request(request: VirtualizationDataRequest, watch: boolean): Promise<VirtualizationDataResponse<T>> {
        const call = (): Promise<VirtualizationDataResponse<T>> => {
            try { return Promise.resolve(this.props.dataRequest(request)); }
            catch (error) { return Promise.reject(error); }
        };
        if (!watch || this.props.autoRefresh === false) return untracked(call);

        this._stopDataWatch();
        let result!: Promise<VirtualizationDataResponse<T>>;
        let first = true;
        /* @DEV-ONLY */ effectOwner(this, 'virtual-data');
        this._dataWatchStop = effect(() => {
            if (first) {
                first = false;
                try { this.props.watch?.(); } catch (error) { reportError('MJX205', error); }
                result = call();
                return;
            }
            this._scheduleReload();
        });
        return result;
    }

    private _scheduleReload(): void {
        if (this._reloadScheduled || this.isDisposed) return;
        this._reloadScheduled = true;
        queueMicrotask(() => {
            this._reloadScheduled = false;
            if (this.isDisposed) return;
            // Sonsuz döngü koruması, 1 sn'de 30'u aşınca dur.
            const now = Date.now();
            this._reloadTimes = this._reloadTimes.filter(t => now - t < 1000);
            this._reloadTimes.push(now);
            if (this._reloadTimes.length > 30) {
                this._stopDataWatch();
                reportWarning('MJX206', []);
                return;
            }
            if (this._state.isInitialized) void this._reloadLoaded();
            else void this._loadInitial();
        });
    }

    /** Fetches the loaded range (0..currentPage) again in one request; the content stays until the response arrives. */
    private async _reloadLoaded(): Promise<void> {
        const seq = ++this._loadSeq;
        const pageSize = this.props.pageSize || 50;
        const pages = this._state.currentPage + 1;
        try {
            const response = await this._request({
                page: 0,
                pageSize: pageSize * pages,
                scrollTop: this.wrapper?.element?.scrollTop ?? 0
            }, true);
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._changeView(() => {
                this._state.currentPage = pages - 1;
                this._state.totalCount = response.totalCount;
                this._state.hasMore = response.hasMore;
                this._state.error = undefined;
                this._setItems(response.items);
            });
        } catch (error) {
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._state.error = error as Error;
            this._renderErrorState(error as Error);
        }
    }

    private _handleScroll = (_sender: Component, _event: Event) => {
        this.renderViewport();
        if (this.props.autoLoad === false) return;
        if (!this._state.hasMore || this._isLoadingMore || !this._state.isInitialized) return;
        const el = this.wrapper.element as HTMLElement;
        const fixed = this._fixedHeight();
        const loadedBottom = fixed !== null ? this._data.length * fixed : this._offsetOf(this._view.length);
        const distanceToLoaded = loadedBottom - (el.scrollTop + el.clientHeight);
        if (distanceToLoaded < (this.props.autoLoadThreshold ?? 100)) void this._loadMore();
    }

    private async _loadInitial(): Promise<void> {
        const seq = ++this._loadSeq;
        this._state.isLoading = true;
        this._renderLoadingState();

        try {
            const pageSize = this.props.pageSize || 50;

            const response = await this._request({
                page: 0,
                pageSize,
                scrollTop: 0
            }, true);
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._state.currentPage = 0;
            this._state.totalCount = response.totalCount;
            this._state.hasMore = response.hasMore;
            this._state.isInitialized = true;
            this._state.isLoading = false;
            this._state.error = undefined;
            this._setItems(response.items);
            this._clearContent();
            this._rebuildView();
            this.renderViewport();

        } catch (error) {
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._state.isLoading = false;
            this._state.error = error as Error;
            this._renderErrorState(error as Error);
        }
    }

    private async _loadMore(): Promise<void> {
        if (this._isLoadingMore || !this._state.hasMore || !this._state.isInitialized) return;
        clearTimeout(this._nextPageTimer);
        const seq = this._loadSeq;
        try {
            this._isLoadingMore = true;
            const nextPage = this._state.currentPage + 1;

            const pageSize = this.props.pageSize || 50;
            const response = await this._request({
                page: nextPage,
                pageSize,
                scrollTop: this.wrapper?.element?.scrollTop ?? 0
            }, false);
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._changeView(() => {
                this._state.totalCount = response.totalCount;
                this._state.currentPage = nextPage;
                this._state.hasMore = response.hasMore;
                this._state.error = undefined;
                this._appendItems(response.items);
            });

        } catch (error) {
            if (this.isDisposed || seq !== this._loadSeq) return;
            this._state.error = error as Error;
            reportError('MJX207', error);
        } finally {
            this._isLoadingMore = false;
        }
        if (this.isDisposed || seq !== this._loadSeq || this._state.error || !this._wantsMore()) return;
        if (this._emptyPages < Virtualization.MAX_EMPTY_PAGES) {
            void this._loadMore();
            return;
        }
        if (this._emptyPages === Virtualization.MAX_EMPTY_PAGES) reportWarning('MJX214', [this._emptyPages]);
        this._loadMoreLater(seq);
    }

    private _loadMoreLater(seq: number): void {
        const waits = this._emptyPages - Virtualization.MAX_EMPTY_PAGES + 1;
        this._nextPageTimer = setTimeout(() => {
            if (!this.isDisposed && seq === this._loadSeq && this._wantsMore()) void this._loadMore();
        }, Math.min(waits * Virtualization.EMPTY_PAGE_WAIT, Virtualization.MAX_EMPTY_PAGE_WAIT));
    }

    private _wantsMore(): boolean {
        if (this.props.autoLoad === false || !this._state.hasMore) return false;
        const el = this.wrapper?.element as HTMLElement | undefined;
        if (!el || el.clientHeight <= 0) return false;
        const fixed = this._fixedHeight();
        const loadedBottom = fixed !== null ? this._data.length * fixed : this._offsetOf(this._view.length);
        return loadedBottom - (el.scrollTop + el.clientHeight) < (this.props.autoLoadThreshold ?? 100);
    }


    private _setItems(items: T[]): void {
        this._data = items;
        this._ownsData = false;
        this._emptyPages = 0;
        this._state.dataRevision++;
    }

    private _appendItems(items: T[]): void {
        if (!this._ownsData) {
            this._data = this._data.slice();
            this._ownsData = true;
        }
        for (let i = 0; i < items.length; i++) this._data.push(items[i]);
        this._emptyPages = items.length > 0 ? 0 : this._emptyPages + 1;
        this._state.dataRevision++;
    }

    private _rebuildView(): Map<object, number> {
        this._view = this.props.filter ? this.props.filter(this._data) : this._data;
        const seen = new Map<object, number>();
        this._occurrence = this._view.map(item => {
            if (typeof item !== 'object' || item === null) return 0;
            const raw = getRaw(item) as object;
            const n = seen.get(raw) ?? 0;
            seen.set(raw, n + 1);
            return n;
        });
        if (typeof this.props.itemHeight === 'function') this._computeOffsets();
        else this._offsets = null;
        return seen;
    }

    private _releaseMissingRows(counts: Map<object, number>): void {
        if (!this._virtualContent) return;
        const controls = this._virtualContent.controls;
        const rows = new Set(this._cache.values());
        if (controls.items.some(c => !rows.has(c))) {
            this._clearContent();
            return;
        }
        for (const [key, c] of this._cache) {
            if (!c.isDisposed && !(c as any).__rowFailed && this._rowStays(key, c, counts)) continue;
            this._dropRow(key, c);
        }
    }

    private _releaseFailedRows(): void {
        for (const [key, c] of this._cache) {
            if ((c as any).__rowFailed) this._dropRow(key, c);
        }
    }

    private _dropRow(key: unknown, c: ComponentBase): void {
        this._cache.delete(key);
        if (c.parent === this._virtualContent) this._virtualContent.controls.silentUnlink(c);
        if (!c.isDisposed) void c.dispose();
    }

    private _rowStays(key: unknown, c: ComponentBase, counts: Map<object, number>): boolean {
        const item = (c as any).__listItemRef;
        if (typeof key === 'number') return key < this._view.length && Object.is(this._view[key], item);
        const raw = getRaw(item) as object;
        const occurrence = key === raw ? 0 : (this._occurrenceKeys.get(raw)?.indexOf(key as object) ?? -1);
        return occurrence >= 0 && (counts.get(raw) ?? 0) > occurrence;
    }

    private _changeView(change: () => void): void {
        const anchor = this._captureAnchor();
        const top = (this.wrapper?.element as HTMLElement | undefined)?.scrollTop ?? 0;
        change();
        const counts = this._rebuildView();
        this._holdScroll(this._anchorTop(anchor) ?? top);
        this._releaseMissingRows(counts);
        this.renderViewport();
    }

    private _captureAnchor(): VirtualizationAnchor | null {
        const el = this.wrapper?.element as HTMLElement | undefined;
        if (!el || !this._virtualContent || !this._state.isInitialized) return null;
        const top = el.scrollTop;
        if (top <= 0) return null;
        const rows = this._virtualContent.controls.items;
        if (rows.length === 0 || rows.some(c => (c as any).__listKey === undefined)) return null;
        const h = this._drawnHeight;
        const offsets = this._offsets;
        if (h === null && !offsets) return null;
        const topOf = (i: number) => h !== null ? i * h : offsets![Math.min(i, offsets!.length - 1)];
        const bottom = top + el.clientHeight;
        const visible: number[] = [], above: number[] = [], below: number[] = [];
        for (let pos = 0; pos < rows.length; pos++) {
            if (topOf(this._first + pos + 1) <= top) above.push(pos);
            else if (topOf(this._first + pos) >= bottom) below.push(pos);
            else visible.push(pos);
        }
        const order = visible.concat(above.reverse(), below);
        return {
            keys: order.map(pos => (rows[pos] as any).__listKey),
            values: order.map(pos => (rows[pos] as any).__listItemRef),
            offsets: order.map(pos => topOf(this._first + pos) - top),
            visible: visible.length
        };
    }

    private _anchorTop(anchor: VirtualizationAnchor | null): number | null {
        if (!anchor) return null;
        const ranks = new Map<unknown, number>();
        const byValue = new Map<unknown, number[]>();
        anchor.keys.forEach((key, rank) => {
            if (typeof key !== 'number') {
                ranks.set(key, rank);
                return;
            }
            const list = byValue.get(anchor.values[rank]);
            if (list) list.push(rank);
            else byValue.set(anchor.values[rank], [rank]);
        });
        const view = this._view;
        const nearest = new Map<number, number>();
        let best = Infinity, found = -1;
        for (let i = 0; i < view.length && best > 0; i++) {
            const item = view[i];
            if (typeof item === 'object' && item !== null) {
                const rank = ranks.get(this._keyFor(item, i));
                if (rank !== undefined && rank < best) {
                    best = rank;
                    found = i;
                }
                continue;
            }
            const list = byValue.get(item);
            if (!list) continue;
            for (const rank of list) {
                const was = anchor.keys[rank] as number;
                const at = nearest.get(rank);
                if (at === undefined || Math.abs(i - was) < Math.abs(at - was)) nearest.set(rank, i);
            }
        }
        for (const [rank, i] of nearest) {
            if (rank < best) {
                best = rank;
                found = i;
            }
        }
        if (found < 0) return null;
        const rowTop = this._offsetOf(found);
        const height = this._offsetOf(found + 1) - rowTop;
        const offset = best < anchor.visible ? Math.max(anchor.offsets[best], Math.min(0, 1 - height)) : anchor.offsets[best];
        return Math.max(0, rowTop - offset);
    }

    private _holdScroll(top: number): void {
        const el = this.wrapper?.element as HTMLElement | undefined;
        if (!el) return;
        // Satırlar sökülürken içerik kısalmasın: kısalırsa tarayıcı kaydırmayı kırpar.
        // Boşluğu geçici olarak yeni listenin tam boyuna sabitle; renderViewport düzeltir.
        this._topSpacer.style({ height: '0px' });
        this._bottomSpacer.style({ height: this._offsetOf(this._view.length) + this._restHeight() + 'px' });
        if (el.scrollTop !== top) el.scrollTop = top;
    }

    private _clearContent(): void {
        if (!this._virtualContent) return;
        const controls = this._virtualContent.controls;

        for (const c of this._cache.values()) {
            controls.silentUnlink(c);
            if (!c.isDisposed) void c.dispose();
        }
        this._cache.clear();
        controls.clear();
        this._emptyRendered = false;
    }

    private renderViewport(): void {
        if (this.isDisposed || !this.wrapper || !this._state.isInitialized) return;
        const el = this.wrapper.element as HTMLElement;
        this._observeResize();
        const view = this._view;
        const total = view.length;

        if (total === 0) {
            if (!this._emptyRendered) {
                this._clearContent();
                this._renderEmptyState();
            }
            this._topSpacer.style({ height: '0px' });
            this._bottomSpacer.style({ height: '0px' });
            return;
        }
        if (this._emptyRendered) this._clearContent();

        const h = this._fixedHeight();
        let overscan: number, first: number, last: number, topPx: number, bottomPx: number;
        if (h !== null) {
            const visible = Math.floor(el.clientHeight / h);
            if (visible <= 0) {
                this._renderPending = !(el as any).isConnected;
                return;
            }
            this._renderPending = false;

            overscan = Math.max(0, this.props.overscan ?? visible);
            const anchor = Math.min(Math.max(0, Math.floor(el.scrollTop / h)), total - 1);
            first = Math.max(0, anchor - overscan);
            last = Math.min(total, anchor + visible + overscan);
            topPx = first * h;
            bottomPx = Math.max(0, total - last) * h + this._restHeight();
        } else {
            if (el.clientHeight <= 0) {
                this._renderPending = !(el as any).isConnected;
                return;
            }
            this._renderPending = false;

            const offsets = this._layoutOffsets();
            const top = Math.max(0, el.scrollTop);
            const bottom = top + el.clientHeight;
            const anchor = this._indexAt(top, offsets);
            let end = anchor;
            while (end < total && offsets[end] < bottom) end++;
            const visible = Math.max(1, end - anchor);
            overscan = Math.max(0, this.props.overscan ?? visible);
            first = Math.max(0, anchor - overscan);
            last = Math.min(total, Math.max(end, anchor + 1) + overscan);
            topPx = offsets[first];
            bottomPx = Math.max(0, offsets[total] - offsets[last]) + this._restHeight();
        }

        const rows: ComponentBase[] = new Array(last - first);
        const keep = new Set<ComponentBase>();
        const failures: VirtualizationRowFailure[] = [];
        for (let i = first; i < last; i++) {
            const c = this._rowFor(view[i], i, failures);
            rows[i - first] = c;
            keep.add(c);
        }

        const inDom = this._virtualContent.controls.items;
        for (const c of inDom.slice()) {
            if (!keep.has(c)) this._detachRow(c);
        }

        for (let pos = 0; pos < rows.length; pos++) {
            const c = rows[pos];
            if (inDom[pos] === c) continue;
            if (c.parent === this._virtualContent) this._detachRow(c);
            try {
                this._virtualContent.controls.insert(pos, c);
            } catch (error) {
                const index = first + pos;
                failures.push({ index, error });
                this._dropRow((c as any).__listKey, c);
                this._virtualContent.controls.insert(pos, this._failedRow(view[index], index));
            }
        }
        this._first = first;
        this._drawnHeight = h;
        this._topSpacer.style({ height: topPx + 'px' });
        this._bottomSpacer.style({ height: bottomPx + 'px' });

        this._evictCache(Math.max(200, (last - first) * 3));
        if (failures.length > 0) reportError('MJX213', failures[0].error, failures[0].index, failures.length - 1);

        if (this.props.autoLoad !== false && this._state.hasMore && !this._isLoadingMore && total < last + overscan) {
            void this._loadMore();
        }
    }

    private _occurrenceKey(item: object, occurrence: number): object {
        let keys = this._occurrenceKeys.get(item);
        if (!keys) {
            keys = [];
            this._occurrenceKeys.set(item, keys);
        }
        return keys[occurrence] ??= {};
    }

    private _keyFor(item: T, index: number): unknown {
        if (typeof item !== 'object' || item === null) return index;
        const raw = getRaw(item) as object;
        const occurrence = this._occurrence[index] ?? 0;
        return occurrence === 0 ? raw : this._occurrenceKey(raw, occurrence);
    }

    private _failedRow(item: T, index: number): ComponentBase {
        const key = this._keyFor(item, index);
        const row = new Component<HTMLDivElement>('div');
        row.element.style.cssText = `height: ${this._offsetOf(index + 1) - this._offsetOf(index)}px;`;
        (row as any).__rowFailed = true;
        (row as any).__listItemRef = item;
        (row as any).__listKey = key;
        this._cache.set(key, row);
        return row;
    }

    private _rowFor(item: T, index: number, failures: VirtualizationRowFailure[]): ComponentBase {
        const key = this._keyFor(item, index);
        let component = this._cache.get(key);
        if (component && component.isDisposed) {
            this._cache.delete(key);
            component = undefined;
        }
        if (component) {
            this._cache.delete(key);
            this._cache.set(key, component);
            return component;
        }
        try {
            const rendered = this.props.itemTemplate(item, index);
            component = rendered instanceof ComponentBase ? rendered : new Component(rendered);
        } catch (error) {
            failures.push({ index, error });
            return this._failedRow(item, index);
        }
        (component as any).__listItemRef = item;
        (component as any).__listKey = key;
        this._cache.set(key, component);
        return component;
    }

    private _detachRow(c: ComponentBase): void {
        const controls = this._virtualContent.controls;
        if (c.isDisposed) { controls.silentUnlink(c); return; }
        const node = c.element as unknown as Node;
        if (node.nodeType === Node.COMMENT_NODE) {
            controls.silentUnlink(c);
            const close = (c.motif.options as any).closeFragment as Node | undefined;
            const frag: DocumentFragment = (c.motif.options as any).cache ?? ((c.motif.options as any).cache = document.createDocumentFragment());
            let cur: Node | null = node;
            while (cur) {
                const next: Node | null = cur.nextSibling;
                frag.appendChild(cur);
                if (cur === close) break;
                cur = next;
            }
            notifyDeactivated(c);
        } else {
            controls.silentDetach(c);
        }
    }

    private _evictCache(limit: number): void {
        const max = this.props.cacheSize ?? limit;
        if (this._cache.size <= max) return;
        for (const [key, c] of this._cache) {
            if (this._cache.size <= max) break;
            if (c.parent === this._virtualContent) continue;
            this._cache.delete(key);
            if (!c.isDisposed) void c.dispose();
        }
    }

    private _renderLoadingState(): void {
        if (!this._virtualContent || !this.props.loadingTemplate) return;
        this._clearContent();
        const loadingElement = this.props.loadingTemplate(this._publicState);
        this._virtualContent.controls.add(loadingElement);
    }

    private _renderEmptyState(): void {
        if (!this._virtualContent || !this.props.emptyTemplate) return;
        this._clearContent();
        const emptyElement = this.props.emptyTemplate();
        this._virtualContent.controls.add(emptyElement);
        this._emptyRendered = true;
    }

    private _renderErrorState(error: Error): void {
        if (!this._virtualContent) {
            reportError('MJX207', error);
            return;
        }
        this._clearContent();
        if (this.props.errorTemplate) {
            const errorElement = this.props.errorTemplate(error);
            this._virtualContent.controls.add(errorElement);
        } else {
            reportError('MJX207', error);
        }
    }

    public refresh(): Promise<void> {
        if (this.isDisposed) return Promise.resolve();
        return untracked(() => {
            this._setItems([]);
            this._state.currentPage = 0;
            this._state.isInitialized = false;
            this._state.hasMore = true;
            this._rebuildView();
            return this._loadInitial();
        });
    }

    public setData(data: T[]) {
        if (this.isDisposed) return;
        untracked(() => {
            this._changeView(() => {
                this._loadSeq++;
                this._stopDataWatch();
                this._setItems(data);
                this._state.currentPage = 0;
                this._state.totalCount = data.length;
                this._state.hasMore = false;
                this._state.isInitialized = true;
                this._state.isLoading = false;
                this._state.error = undefined;
            });
        });
    }

    public updateHeights(): void {
        untracked(() => {
            if (this.isDisposed || !this._state.isInitialized) return;
            const anchor = this._captureAnchor();
            const top = (this.wrapper?.element as HTMLElement | undefined)?.scrollTop ?? 0;
            if (typeof this.props.itemHeight === 'function') this._computeOffsets();
            else this._offsets = null;
            this._holdScroll(this._anchorTop(anchor) ?? top);
            this._releaseFailedRows();
            this.renderViewport();
        });
    }

    public scrollToIndex(index: number): void {
        untracked(() => {
            if (this.isDisposed || !this.wrapper) return;
            const total = this._view.length;
            const i = Math.min(Math.max(0, index), Math.max(0, total - 1));
            this.wrapper.element.scrollTop = this._offsetOf(i);
            this.renderViewport();
        });
    }

    public getState(): Readonly<VirtualizationState<T>> {
        return { ...this._publicState };
    }

}

import { ControlCollection } from "../core/ControlCollection";
import { sliceWanted, sliceDefer, sliceLetIn, unslice } from "./slices";
import { dom, windowOf } from "../core/dom";
import { Disposable } from "../disposable/Disposable";
import { IClass } from "../common/IAttribute";
import { IDisposable } from "../disposable/IDisposable";
import type { Application } from "../application";
import { canonicalUri, isDomNode, isExactMatch, startsWithPath } from "../common/functions";
import { reactive } from "../store";
import { safeCallSilent, safeCallSilentAsync, safeCall, safeCallAsync } from "../common/ErrorHandler";
import { mainApplication, isApplication, isApplicationDisposing } from "./componentSlots";
import { BindingCollection } from "../bindings/BindingCollection";
import { IBaseBinding } from "../bindings/IBaseBinding";
import type { ListBinding } from "../bindings/ListBinding";
import { effect } from "../store/reactivity-core";
import { ComponentEmiter } from "./ComponentEmiter";
import { controlAttribute, FORM_ACTION_ATTRS } from "./controlAttribute";
import { attrHolds, forgetHolds } from "./attrHold";
import { controlClass } from "./controlClass";
import { ComponentBaseOptions, ElementType, EventArgs, HtmlElementEvents, OptionalParams, RouterClassingSettings, shimAnimation, VisibilityChangedEventArgs } from "./types";
import { Flags, UnwrapValueRefs } from "../store/common";
import { finishWhenHidden, getTransitionInfo, runCssTransition, TransitionProps } from "../common/transition";
import { callReported, formatMotifMessage, motifError, MotifError, reportError, reportWarning } from "../common/diagnostics";
import { ComponentMotif } from "./ComponentMotif";
import { ServiceProvider, pinServiceOwner, recordServiceOwner, releaseServiceOwner, retireServiceOwner, unpinServiceOwner } from "../dependencyInjection/ServiceProvider";
import { contentBlocks as liveContentBlocks } from "./contentBlockRegistry";
import { OPTIONS_OWNER, TRANSITION_SLOT } from "./optionsSlots";
import { deferUntilEntered, isTransitionMode, pendingLeaves, trackEnter, trackLeave, transitionSettings, TransitionMode } from "../common/transitionRegistry";
import { lazyBindMethods } from "../common/lazyBind";
import { trackedCleanup } from "../disposable/Cleanup";
import type { MotifDomEventProps } from "../jsx-runtime";
import { isDevLike } from "../devtools/devbus";
import { buildStarted, buildFinished, componentEvent, disposeStarted, disposeFinished, serviceRequested, componentCreated } from "../devtools/tree";
import { effectOwner } from "../devtools/reactivity";

/** DI token'ını okunur biçime çevirir (dev uyarıları için). */
function describeServiceToken(t: any): string {
        if (typeof t === 'string') return t;
        if (typeof t === 'symbol') return t.toString();
        if (typeof t === 'function') return t.name || '[AnonymousClass]';
        return String(t);
}

type TransitionApi = ComponentBaseOptions<any>['transition'];

const F_BUILT = 1;
const F_INITIALIZED = 2;
const F_DISPOSED = 4;
const F_CONFIGURED = 8;
const F_PAINTING = 16;
const F_PAINTED = 32;
const F_HIDDEN = 64;
export const F_WAIT = 128;
const F_POSTCONFIG = 256;
const F_PREBOUND = 512;
const F_DISPOSED_FIRED = 1024;
export const F_BUILDING = 2048;
const F_LIST_SEEN = 4096;
const F_LIST_ADOPTED = 8192;
const F_EXTERNAL = 16384;
const F_LIST_CONTAINER = 32768;
export const F_SLICED = 65536;
export const F_ROW_SLOT = 131072;
export const F_ROW_FAILED = 262144;

function optionsOf(c: any): any {
        return c?._motif?.options;
}

function peekTransition(c: any): TransitionApi | undefined {
        return c?._motif?.options?.[TRANSITION_SLOT];
}

/**WAAPI keyframe (transitionIn) YA DA CSS class transition (name/classes) tanımlı olarak enter animasyonu varmı */
function clearNavDirection(c: any): void {
        const t = peekTransition(c);
        if (!t?._markedDirection) return;
        t._markedDirection = false;
        try { (c.element as any)?.removeAttribute?.('data-nav-direction'); } catch { }
}

function enterModeOf(container: any): TransitionMode {
        let c = container;
        while (c) {
                const mode = peekTransition(c)?.mode;
                if (mode) return mode;
                const node = c.element as Node | null;
                if (!node || node.nodeType !== Node.COMMENT_NODE) break;
                c = c.parent ?? c._baseCtx?._leaveContainer;
        }
        return transitionSettings.mode;
}

function leaveModeOf(c: any): TransitionMode {
        return enterModeOf(c.parent ?? c._baseCtx?._leaveContainer);
}

function wantsEnterTransition(c: any): boolean {
        const o = c?._motif?.options;
        const t = o?.[TRANSITION_SLOT];
        return !!(o?.transitionIn || (t && (t.classes || (t.name && t.name.length > 0))));
}

function createTransitionApi(owner: ComponentBase): TransitionApi {
        const cur = (): TransitionApi => (owner.motif.options as any)?.[TRANSITION_SLOT] ?? t;
        const t: TransitionApi = {
                transitionInfo: () => {
                        const s = cur();
                        return {
                                in: getTransitionInfo(owner.element as Element, `${s.name}-enter ${s.name}-enter-start`),
                                out: getTransitionInfo(owner.element as Element, `${s.name}-leave ${s.name}-leave-start`),
                        }
                },
                name: '',
                mode: undefined as TransitionMode | undefined,
                classes: undefined as TransitionProps | undefined,
                activeCssCancel: null as (() => void) | null,
                activeCssPhase: null as ('enter' | 'leave' | null),
                cssProps: (): TransitionProps | null => {
                        const s = cur();
                        if (s.classes) {
                                return { name: s.classes.name || s.name || '', ...s.classes };
                        }
                        if (s.name && s.name.length > 0) {
                                return { name: s.name };
                        }
                        return null;
                },
                skipNextLeave: false,
                _suppressEnter: false,
                _markedDirection: false,
                in: (op) => {
                        owner.motif.options.transitionIn = op;
                },
                out: (op) => {
                        owner.motif.options.transitionOut = op;
                },
                enterTransition: (resolve: () => void): Animation => {
                        const s = cur();
                        const base = (owner as any)._base;
                        const appear = !base._enterPlayed;
                        base._enterPlayed = true;
                        base._enterSeq = (base._enterSeq ?? 0) + 1;
                        if (s._suppressEnter) {
                                resolve && resolve();
                                return shimAnimation as Animation;
                        }
                        const attempt = {};
                        base._enterRun = attempt;
                        const enter = trackEnter(owner.element as unknown as Node, () => {
                                if ((owner as any)._base?._enterRun === attempt) {
                                        (owner as any)._base._enterRun = null;
                                        clearNavDirection(owner);
                                }
                                resolve && resolve();
                        }, owner.motif.options.placeholder as Node | undefined);
                        const transitionIn = owner.motif.options.transitionIn;
                        const animation = transitionIn
                                ? s.run(transitionIn.keyframes, transitionIn.options, enter.done)
                                : s._runCss('enter', enter.done, appear);
                        if (animation && animation !== (shimAnimation as unknown as Animation) && typeof (animation as any).addEventListener === 'function') {
                                (animation as any).addEventListener('cancel', enter.release);
                        }
                        return animation;
                },
                leaveTransition: (resolve: () => void, run?: object): Animation => {
                        const s = cur();
                        const node = owner.element as unknown as Node;
                        const leave = trackLeave(node, resolve);
                        const play = (): Animation => {
                                if (run && (owner as any)._baseCtx?._leaveRun !== run) {
                                        leave.done();
                                        return shimAnimation as Animation;
                                }
                                const transitionOut = owner.motif.options?.transitionOut;
                                const animation = transitionOut
                                        ? s.run(transitionOut.keyframes, transitionOut.options, leave.done)
                                        : s._runCss('leave', leave.done);
                                if (animation && animation !== (shimAnimation as unknown as Animation) && typeof (animation as any).addEventListener === 'function') {
                                        (animation as any).addEventListener('cancel', leave.release);
                                }
                                return animation;
                        };
                        if (leave.finished && leaveModeOf(owner) === 'in-out') {
                                return deferUntilEntered(node, leave, play);
                        }
                        return play();
                },
                _runCss: (phase: 'enter' | 'leave', resolve: () => void, appear: boolean = false): Animation => {
                        const s = cur();
                        if (phase === 'enter' && s.activeCssPhase === 'leave') {
                                resolve && resolve();
                                return shimAnimation as Animation;
                        }
                        const cssProps = s.cssProps();
                        const el = owner.element as unknown as Element | null;
                        if (cssProps && el && (el as any).nodeType === 1 && (el as any).classList) {
                                try { s.activeCssCancel?.(); } catch { }
                                const cancel = runCssTransition(el, cssProps, phase, () => {
                                        s.activeCssCancel = null;
                                        s.activeCssPhase = null;
                                        resolve && resolve();
                                }, appear);
                                s.activeCssCancel = cancel;
                                s.activeCssPhase = phase;
                                return shimAnimation as Animation;
                        }
                        resolve && resolve();
                        return shimAnimation as Animation;
                },
                activeAnimations: [] as Animation[],
                run: (keyframes, options, resolve) => {
                        const s = cur();
                        owner.motif.stopAnimations();

                        const element = owner.element as unknown as HTMLElement;

                        if (element.animate) {
                                var x = element.animate(keyframes, options);
                                s.activeAnimations.push(x);

                                let cleanedUp = false;
                                const safeCleanup = () => {
                                        if (cleanedUp) return;
                                        cleanedUp = true;
                                        try {
                                                if (s.activeAnimations) {
                                                        s.activeAnimations = s.activeAnimations.filter(a => a !== x);
                                                }
                                        } catch { }
                                };

                                let resolved = false;
                                const finishRun = () => {
                                        if (resolved) return;
                                        resolved = true;
                                        resolve && resolve();
                                };

                                x.addEventListener('finish', () => {
                                        finishRun();
                                        safeCleanup();
                                });

                                x.oncancel = () => {
                                        safeCleanup();
                                        finishRun();
                                };
                                finishWhenHidden(x, windowOf(element), () => {
                                        safeCleanup();
                                        finishRun();
                                });
                                return x;
                        }
                        else {
                                resolve && resolve();
                                const g: any = (globalThis as any);
                                if (typeof g.Animation === 'function') {
                                        try { return new g.Animation(); } catch { /* ignore */ }
                                }

                                return shimAnimation as Animation;
                        }
                }
        };
        return t;
}

class ComponentOptionsImpl {
        [OPTIONS_OWNER]: ComponentBase;
        [TRANSITION_SLOT]?: TransitionApi;

        constructor(owner: ComponentBase) {
                this[OPTIONS_OWNER] = owner;
        }

        get transition(): TransitionApi {
                return this[TRANSITION_SLOT] ??= createTransitionApi(this[OPTIONS_OWNER]);
        }

        set transition(value: TransitionApi) {
                this[TRANSITION_SLOT] = value;
        }

        set enableRouterClassing(value: RouterClassingSettings) {
                try {
                        const ins = this[OPTIONS_OWNER];
                        const off = contextApplication(ins)!.onRouterChanged(() => {
                                ComponentHelper.routerClassing.call(ins, value);
                        });
                        if (ins.isDisposed) { off(); return; }
                        ins.motif.register(trackedCleanup(off));
                        ComponentHelper.routerClassing.call(ins, value);
                } catch (error) {
                        reportError('MJX105', error);
                }
        }

        getInstance(): ComponentBase {
                return this[OPTIONS_OWNER];
        }

        get display(): boolean {
                return this[OPTIONS_OWNER].isVisible;
        }

        set display(value: boolean) {
                if (value) {
                        this[OPTIONS_OWNER].motif.show();
                } else {
                        this[OPTIONS_OWNER].motif.hide();
                }
        }

        hasEvent(name: string): boolean {
                return hasEventKey(this[OPTIONS_OWNER], name);
        }
}
lazyBindMethods(ComponentOptionsImpl.prototype, ['getInstance', 'hasEvent']);




export type IBaseProp<T extends any> = OptionalParams<T> & MotifDomEventProps & {
        childs?: any[];
        options?: any;
        onElementCreating?(): any;
        initializeComponent?(sender: ComponentBase): void;
        onBuilding?(sender: ComponentBase, e: EventArgs): void;
        onBuilt?(sender: ComponentBase, e: EventArgs): void;
        onMounted?(sender: ComponentBase, e: EventArgs): void;
        onInitializing?(sender: ComponentBase, e: EventArgs): void;
        onInitialized?(sender: ComponentBase, e: EventArgs): void;
        onDisposing?(sender: ComponentBase, e: EventArgs): void;
        onDisposed?(sender: ComponentBase, e: EventArgs): void;
        onConfig?(sender: ComponentBase, e: EventArgs): void;
        onConfigured?(sender: ComponentBase, e: EventArgs): void;
        onVisibilityChanged?(sender: ComponentBase, e: VisibilityChangedEventArgs): void;
        onActivated?(sender: ComponentBase, e: EventArgs): void;
        onDeactivated?(sender: ComponentBase, e: EventArgs): void;
        runover?: {
                initializeComponent?: (sender: ComponentBase) => void;
        }
        [key: string]: any;
};

type LifecycleHandler = (sender: ComponentBase, e: EventArgs) => void;
type HookSlot = LifecycleHandler | LifecycleHandler[];
interface LifecycleStorage {
        _initializeComponentHandlers?: HookSlot;
        _onInitializeComponentHandlers?: HookSlot;
        _onBuildingHandlers?: HookSlot;
        _onBuiltHandlers?: HookSlot;
        _onMountedHandlers?: HookSlot;
        _onInitializingHandlers?: HookSlot;
        _onInitializedHandlers?: HookSlot;
        _onConfigHandlers?: HookSlot;
        _onConfiguredHandlers?: HookSlot;
        _onVisibilityChangedHandlers?: HookSlot;
        _onActivatedHandlers?: HookSlot;
        _onDeactivatedHandlers?: HookSlot;
        _onDisposingHandlers?: HookSlot;
        _onDisposedHandlers?: HookSlot;
}
interface BaseCtx extends LifecycleStorage {
        owner: ComponentBase;
        prebinding_Activated: boolean;
        _offAll: () => void;
        _deactivateBindings: () => void;
        _activateBindings: () => void;
        _activatePreBindings: () => void;
        _reactivateBindings: () => void;
        _detachDomWithAnimation: () => void;
        _detachDomWithAnimationAsync: (run?: object) => Promise<void>;
        _disposeShallow: () => void;
        _deepCleanup: () => void;
        emiters: ComponentEmiter;
        _emiters?: ComponentEmiter;
        itemRef?: any;
        [key: string]: any;
}

function fireLifecycle(component: any, name: string, ev: EventArgs): void {
        const base = component._baseCtx;
        if (base) base._emiters?.fire(name, ev);
}

function runHooks(base: any, listName: keyof LifecycleStorage, sender: any, ev: EventArgs, label: string): void {
        if (!base) return;
        let slot: HookSlot | undefined = base[listName];
        if (!slot) return;
        let from = 0;
        if (typeof slot === 'function') {
                const fn = slot;
                callReported(() => fn(sender, ev), 'MJX122', label);
                slot = base[listName];
                if (!Array.isArray(slot)) return;
                from = 1;
        }
        for (let i = from; i < slot.length; i++) {
                const fn = slot[i];
                callReported(() => fn(sender, ev), 'MJX122', label);
        }
}

function hasLifecycleHook(component: any, hook: string, listName: keyof LifecycleStorage, lowerName: string): boolean {
        if (component[hook]) return true;
        const base = component._baseCtx;
        if (base?.[listName]) return true;
        return !!base?._emiters?.hasListeners(lowerName);
}

const RESERVED_METHODS = ['build', 'setState', 'reState', 'setText', 'style', 'dispose', 'disposeAsync', 'using', 'doWork', 'getService', '$', 'useModel', 'context', 'siblings', 'serviceProvider', 'isWait'];
const checkedComponentClasses = new WeakSet<Function>();

function callsSuper(fn: unknown, name: string): boolean {
        if (typeof fn !== 'function') return false;
        const escaped = name.replace(/\$/g, '\\$');
        return new RegExp(`\\bsuper\\s*(\\.\\s*${escaped}(?![\\w$])|\\[)`).test(Function.prototype.toString.call(fn));
}

function reservedMemberProblems(c: ComponentBase): Array<[string, 'method' | 'field' | 'replaced']> {
        const problems: Array<[string, 'method' | 'field' | 'replaced']> = [];
        const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
        for (const name of RESERVED_METHODS) {
                if (own(c, name)) { problems.push([name, 'field']); continue; }
                for (let p = Object.getPrototypeOf(c); p && p !== ComponentBase.prototype; p = Object.getPrototypeOf(p)) {
                        const d = Object.getOwnPropertyDescriptor(p, name);
                        if (!d) continue;
                        const fns = 'value' in d ? [d.value] : [d.get, d.set].filter(Boolean);
                        if (!fns.some(fn => callsSuper(fn, name))) problems.push([name, 'method']);
                        break;
                }
        }
        const anyC = c as any;
        if (!(anyC.motif instanceof ComponentMotif)) problems.push(['motif', 'replaced']);
        if (!(anyC.controls instanceof ControlCollection)) problems.push(['controls', 'replaced']);
        if (!(anyC.class instanceof controlClass)) problems.push(['class', 'replaced']);
        if (!(anyC.attr instanceof controlAttribute)) problems.push(['attr', 'replaced']);
        if (!(anyC.bindings instanceof BindingCollection)) problems.push(['bindings', 'replaced']);
        if (anyC.element != null && !isDomNode(anyC.element)) problems.push(['element', 'replaced']);
        if (anyC.parent != null && !(anyC.parent instanceof ComponentBase)) problems.push(['parent', 'replaced']);
        return problems;
}

const LIFECYCLE_METHODS = ['initializeComponent', 'oninitializeComponent', 'onElementCreating', 'onBuilding', 'onBuilt', 'onMounted', 'onInitializing', 'onInitialized', 'onDisposing', 'onDisposed', 'onConfig', 'onConfigured', 'onVisibilityChanged', 'onActivated', 'onDeactivated'];
const LIFECYCLE_BY_LOWER = new Map(LIFECYCLE_METHODS.map(hook => [hook.toLowerCase(), hook]));

function misspelledHooks(c: ComponentBase): Array<[string, string]> {
        const found: Array<[string, string]> = [];
        const seen = new Set<string>();
        const check = (member: string, value: unknown) => {
                if (seen.has(member)) return;
                seen.add(member);
                const hook = LIFECYCLE_BY_LOWER.get(member.toLowerCase());
                if (hook !== undefined && hook !== member && typeof value === 'function') found.push([member, hook]);
        };
        for (const member of Object.keys(c)) check(member, (c as any)[member]);
        for (let p = Object.getPrototypeOf(c); p && p !== ComponentBase.prototype; p = Object.getPrototypeOf(p)) {
                for (const member of Object.getOwnPropertyNames(p)) {
                        const d = Object.getOwnPropertyDescriptor(p, member);
                        check(member, d && 'value' in d ? d.value : undefined);
                }
        }
        return found;
}

export function checkReservedMembers(c: ComponentBase): void {
        if (!isDevLike()) return;
        const ctor = (c as any)?.constructor;
        if (typeof ctor !== 'function' || checkedComponentClasses.has(ctor)) return;
        checkedComponentClasses.add(ctor);
        const name = ctor.name || 'An anonymous component class';
        for (const [member, how] of reservedMemberProblems(c)) {
                reportWarning('MJX128', [name, member, how]);
        }
        for (const [member, hook] of misspelledHooks(c)) {
                reportWarning('MJX132', [name, member, hook]);
        }
}

function releaseInitializers(c: any): void {
        c._init = undefined;
        const base = c._baseCtx;
        if (base === undefined) return;
        if (base._initializeComponentHandlers !== undefined) base._initializeComponentHandlers = undefined;
        if (base._onInitializeComponentHandlers !== undefined) base._onInitializeComponentHandlers = undefined;
}

const ComponentHelper = {
        callInitializeComponent(component: ComponentBase | any) {
                const sender = component;
                const ev = { cancel: false } as EventArgs;
                if (!component || component.isDisposed) { return; }
                // 1) class method initializeComponent
                if (typeof component.initializeComponent === 'function') {
                        callReported(() => component.initializeComponent(sender, ev), 'MJX122', 'initializeComponent');
                }
                // 2) aggregated extra initializeComponent handlers (örn, from props)
                const compiled = component._init;
                if (compiled) {
                        callReported(() => compiled(sender, ev), 'MJX122', 'initializeComponent');
                }
                runHooks(component._baseCtx, '_initializeComponentHandlers', sender, ev, 'initializeComponent');
                // 3) class method  oninitializeComponent  
                if (typeof component.oninitializeComponent === 'function') {
                        callReported(() => component.oninitializeComponent(sender, ev), 'MJX122', 'oninitializeComponent');
                }
                // 4) aggregated extra oninitializeComponent handlers (örn, from props)
                runHooks(component._baseCtx, '_onInitializeComponentHandlers', sender, ev, 'oninitializeComponent');
                releaseInitializers(component);
        },
        callDisposing(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                /* @DEV-ONLY */ disposeStarted(component);
                if (!hasLifecycleHook(component, 'onDisposing', '_onDisposingHandlers', 'ondisposing')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onDisposing) {
                        callReported(() => component.onDisposing(sender, ev), 'MJX122', 'onDisposing');
                }
                runHooks(component._baseCtx, '_onDisposingHandlers', sender, ev, 'onDisposing');
                fireLifecycle(component, 'ondisposing', ev);
        },
        callActivated(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onActivated) { callReported(() => component.onActivated(sender, ev), 'MJX122', 'onActivated'); }
                runHooks(component._baseCtx, '_onActivatedHandlers', sender, ev, 'onActivated');
                fireLifecycle(component, 'onactivated', ev);
        },
        callDeactivated(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onDeactivated) { callReported(() => component.onDeactivated(sender, ev), 'MJX122', 'onDeactivated'); }
                runHooks(component._baseCtx, '_onDeactivatedHandlers', sender, ev, 'onDeactivated');
                fireLifecycle(component, 'ondeactivated', ev);
        },
        deactivateTree(component: ComponentBase | any, deep: boolean = true) {
                if (!component || component.isDisposed || !component.isBuilt || !component._base || component._base._inactive) { return; }
                component._base._inactive = true;
                ComponentHelper.callDeactivated(component);
                if (!deep || component.isDisposed) { return; }
                for (const c of childrenOf(component).slice()) {
                        if (c && !c.isDisposed && c.isVisible && !c.isWait) {
                                ComponentHelper.deactivateTree(c, true);
                        }
                }
        },
        activateTree(component: ComponentBase | any, deep: boolean = true) {
                if (!component || component.isDisposed || !component._base || !component._base._inactive) { return; }
                component._base._inactive = false;
                ComponentHelper.callActivated(component);
                if (!deep || component.isDisposed) { return; }
                for (const c of childrenOf(component).slice()) {
                        if (c && !c.isDisposed && c.isVisible && !c.isWait) {
                                ComponentHelper.activateTree(c, true);
                        }
                }
        },
        callDisposed(component: ComponentBase | any) {
                if (!component || (component._flags & F_DISPOSED_FIRED) !== 0) { return; }
                if (component.isDisposed && !component.element && component._baseCtx === undefined) { return; }
                component._flags |= F_DISPOSED_FIRED;
                if (hasLifecycleHook(component, 'onDisposed', '_onDisposedHandlers', 'ondisposed')) {
                        const sender = component, ev = { cancel: false } as EventArgs;
                        if (component.onDisposed) { callReported(() => component.onDisposed(sender, ev), 'MJX122', 'onDisposed'); }
                        runHooks(component._baseCtx, '_onDisposedHandlers', sender, ev, 'onDisposed');
                        fireLifecycle(component, 'ondisposed', ev);
                }
                /* @DEV-ONLY */ disposeFinished(component);
        },
        callBuilt(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                if (hasLifecycleHook(component, 'onBuilt', '_onBuiltHandlers', 'onbuilt')) {
                        const sender = component, ev = { cancel: false } as EventArgs;
                        if (component.onBuilt) { callReported(() => component.onBuilt(sender, ev), 'MJX122', 'onBuilt'); }
                        runHooks(component._baseCtx, '_onBuiltHandlers', sender, ev, 'onBuilt');
                        fireLifecycle(component, 'onbuilt', ev);
                }
        },
        scheduleMounted(component: ComponentBase | any) {
                if (!component || component.isDisposed || component._baseCtx?._mountedScheduled) { return; }
                const hasHook = typeof component.onMounted === 'function'
                        || !!component._baseCtx?._onMountedHandlers;
                if (!hasHook) { return; }
                component._base._mountedScheduled = true;
                const el = component.element as Element | null;
                if (!el || typeof (el as any).nodeType !== 'number') { return; }
                const stop = mountedLater(component, () => {
                        if (component.isDisposed) { return; }
                        ComponentHelper.callMounted(component);
                });
                component._register(trackedCleanup(stop));
        },
        callMounted(component: ComponentBase | any) {
                if (!component || component.isDisposed || component._base._mountedFired) { return; }
                component._base._mountedFired = true;
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onMounted) { callReported(() => component.onMounted(sender, ev), 'MJX122', 'onMounted'); }
                runHooks(component._baseCtx, '_onMountedHandlers', sender, ev, 'onMounted');
                fireLifecycle(component, 'onmounted', ev);
        },
        callBuilding(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                if (!hasLifecycleHook(component, 'onBuilding', '_onBuildingHandlers', 'onbuilding')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onBuilding) { callReported(() => component.onBuilding(sender, ev), 'MJX122', 'onBuilding'); }
                runHooks(component._baseCtx, '_onBuildingHandlers', sender, ev, 'onBuilding');
                fireLifecycle(component, 'onbuilding', ev);
        },
        callConfig(component: ComponentBase | any) {
                if (!component || component.isDisposed || component.isConfigured) { return; }
                component.isConfigured = true;

                for (const preconfig of component._motif?.options?._preconfig ?? []) {
                        safeCallSilent(() => preconfig(component), 'Component._preconfig');
                }

                if (!hasLifecycleHook(component, 'onConfig', '_onConfigHandlers', 'onconfig')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onConfig) { callReported(() => component.onConfig(sender, ev), 'MJX122', 'onConfig'); }
                runHooks(component._baseCtx, '_onConfigHandlers', sender, ev, 'onConfig');
                fireLifecycle(component, 'onconfig', ev);
        },
        callConfigured(component: ComponentBase | any) {
                if ((component._flags & F_POSTCONFIG) !== 0) {
                        return;
                }
                if (component?._baseCtx?._configDeferred && !component.isConfigured) {
                        ComponentHelper.callConfig(component);
                }
                component._flags |= F_POSTCONFIG;
                if (!component || component.isDisposed) { return; }
                if (!hasLifecycleHook(component, 'onConfigured', '_onConfiguredHandlers', 'onconfigured')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onConfigured) { callReported(() => component.onConfigured(sender, ev), 'MJX122', 'onConfigured'); }
                runHooks(component._baseCtx, '_onConfiguredHandlers', sender, ev, 'onConfigured');
                fireLifecycle(component, 'onconfigured', ev);
        },
        callOnInitialized(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                component.isInitialized = true;
                if (!hasLifecycleHook(component, 'onInitialized', '_onInitializedHandlers', 'oninitialized')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onInitialized) { callReported(() => component.onInitialized(sender, ev), 'MJX122', 'onInitialized'); }
                runHooks(component._baseCtx, '_onInitializedHandlers', sender, ev, 'onInitialized');
                fireLifecycle(component, 'oninitialized', ev);
        },
        callOnInitializing(component: ComponentBase | any) {
                if (!component || component.isDisposed) { return; }
                if (!hasLifecycleHook(component, 'onInitializing', '_onInitializingHandlers', 'oninitializing')) { return; }
                const sender = component, ev = { cancel: false } as EventArgs;
                if (component.onInitializing) { callReported(() => component.onInitializing(sender, ev), 'MJX122', 'onInitializing'); }
                runHooks(component._baseCtx, '_onInitializingHandlers', sender, ev, 'onInitializing');
                fireLifecycle(component, 'oninitializing', ev);
        },
        callVisibilityChanged(component: ComponentBase | any, visible: boolean) {
                if (!component || component.isDisposed) { return; }
                /* @DEV-ONLY */ componentEvent('component:visibility', component, { visible });
                if (!hasLifecycleHook(component, 'onVisibilityChanged', '_onVisibilityChangedHandlers', 'onvisibilitychanged')) { return; }
                const sender = component, ev: VisibilityChangedEventArgs = { cancel: false, visible };
                if (component.onVisibilityChanged) { callReported(() => component.onVisibilityChanged(sender, ev), 'MJX122', 'onVisibilityChanged'); }
                runHooks(component._baseCtx, '_onVisibilityChangedHandlers', sender, ev, 'onVisibilityChanged');
                fireLifecycle(component, 'onvisibilitychanged', ev);
        },
        findFragmentContent(c: ComponentBase) {
                const controlElement = c.element.nodeType == Node.COMMENT_NODE
                        ? c.motif.options.cache
                        : c.element as unknown as Node;

                if (c.element.nodeType == Node.COMMENT_NODE && controlElement?.childNodes.length == 0 && c.controls.length > 0) {
                        c.motif.options.cache?.appendChild(c.element);
                        c.controls.forEach(child => {
                                c.motif.options.cache?.appendChild(child.element as unknown as Node);
                        });
                        c.motif.options.cache?.appendChild(c.motif.options.closeFragment!);
                }
        },
        backgroundCallback(callback: () => any) {
                callback();
                // if (!requestIdleCallback) {
                //         if (!requestAnimationFrame) {
                //         } else {

                // } else {
        },
        internalBuild(this: ComponentBase, c: ComponentBase) {
                if (this.isDisposed || c?.isDisposed) { return; }
                if (!c.isWait) {
                        const sliceHost = findAppendableComponent(this);
                        if (sliceHost && sliceWanted(sliceHost, c)) {
                                sliceDefer(c, sliceHost);
                                if (this.isBuilt) placeTrace(this, c);
                                return;
                        }
                }
                ComponentHelper.callConfigured(c);
                if (c.isDisposed) return;
                activatePreBindings(c);
                if (c.isWait) {
                        if (this.isBuilt) placeTrace(this, c);
                        return;
                }
                const cisBuilt = c.isBuilt;
                if (!this.isBuilt) {
                        return;
                }
                if (c.isWait) {
                        return;
                }
                const enterSeq = (c as any)._baseCtx?._enterSeq;
                if (!c.isBuilt) {
                        c.build();
                } else if (c.parent != this) {
                        c.parent?.controls.detach(c);
                        c.parent = this;
                        const pendingLeave = (c as any).__pendingLeave;
                        if (pendingLeave) {
                                pendingLeave.promise.then(() => {
                                        if (this.isDisposed || c.isDisposed || c.parent !== this) return;
                                        ComponentHelper.internalBuild.call(this, c);
                                });
                                return;
                        }
                }


                if (c.isDisposed || this.isDisposed) return;
                c.parent = this;
                if (c.isWait) {
                        placeTrace(this, c);
                        return;
                }

                const appendableElement = findAppendableComponent(this);
                var controlElement = (c.element as Node).nodeType == Node.COMMENT_NODE
                        ? c.motif.options.cache
                        : c.element as unknown as Node;


                if (cisBuilt && (c.element as Node).nodeType == Node.COMMENT_NODE && controlElement?.childNodes.length == 0 && c.controls.length > 0) {

                        controlElement = ComponentHelper.getContent.call(c) as Node;
                }

                const insertHost = appendableElement?.element as Node | undefined;
                const trace = c.motif.options.placeholder as Node | undefined;
                const ownTrace = c.isVisible && trace && insertHost && trace.parentNode === insertHost ? trace : null;
                const referenceNode: Node | null = ownTrace ?? (insertHost ? followingAnchor(this, childIndex(this, c) + 1, insertHost) : null);
                const ownerHidden = inHiddenFragment(this) && (c.element as Node).nodeType !== Node.COMMENT_NODE;

                if (!c.isVisible || ownerHidden) {
                        if ((ownerHidden && c.isVisible) || keepsTrace(c)) {
                                if (!(c as any).motif.options.placeholder) {
                                        (c as any).motif.options.placeholder = dom.createComment("h");
                                }
                                controlElement = ((c as any).motif.options.placeholder as unknown as Node);
                        } else {
                                return;
                        }
                }

                if (insertHost && enterModeOf(this) === 'out-in') {
                        const wait = pendingLeaves(insertHost, controlElement);
                        if (wait) {
                                c._base._enterSeq = (c._base._enterSeq ?? 0) + 1;
                                wait.then(() => {
                                        if (this.isDisposed || c.isDisposed || c.parent !== this) return;
                                        ComponentHelper.internalBuild.call(this, c);
                                });
                                return;
                        }
                }

                const parentNode = appendableElement?.element as Node | undefined;
                if (controlElement && parentNode && (controlElement === parentNode || controlElement.contains(parentNode))) {
                        reportWarning('MJX104', []);

                } else {
                        if (referenceNode) {
                                try {
                                        appendableElement?.element.insertBefore(controlElement!, referenceNode);
                                } catch {

                                        appendableElement?.element.appendChild(controlElement!);
                                }
                        } else {
                                appendableElement?.element.appendChild(controlElement!);
                        }
                        if (ownTrace && ownTrace.parentNode) ownTrace.parentNode.removeChild(ownTrace);
                        // A hidden component placed here by its trace: show finds it here, not where it was hidden.
                        const opts: any = c.motif.options;
                        if (controlElement === opts.placeholder && opts.traceHolder !== undefined) opts.traceHolder = parentNode;
                        placed(c);
                }
                if (c.isVisible && !ownerHidden) {
                        const enteredInBuild = !cisBuilt && (c as any)._baseCtx?._enterSeq !== enterSeq;
                        !enteredInBuild && wantsEnterTransition(c) && c.motif.options.transition.enterTransition(() => { });
                        if (cisBuilt) {
                                ComponentHelper.activateTree(c);
                        }
                }
        },
        getContent(this: ComponentBase): any {
                if (this.isDisposed || !this.element) { return null; }
                if ((this.element as Node).nodeType == Node.COMMENT_NODE) {
                        const hidden = inHiddenFragment(this);
                        this.motif.options.cache?.appendChild(this.element as Node);
                        this.controls.forEach(child => {
                                const node = child.isWait || ((!child.isVisible || hidden) && (child.element as unknown as Node | null)?.nodeType !== Node.COMMENT_NODE)
                                        ? (keepsTrace(child) ? ((child.motif.options as any).placeholder ??= dom.createComment("h")) as Node : undefined)
                                        : ComponentHelper.getContent.call(child) as Node;
                                if (node) this.motif.options.cache?.appendChild(node);
                        });
                        this.motif.options.cache?.appendChild(this.motif.options.closeFragment!);
                        return this.motif.options.cache;
                } else {
                        return this.element;
                }
        },
        routerClassing(this: ComponentBase, value: RouterClassingSettings) {
                try {
                        const type = value.to;
                        const path = value.path;
                        if (this.isDisposed) return;

                        const router = contextApplication(this)?.router;
                        if (!router) return;

                        const requestPath = router.uri.startsWith('/') ? router.uri : '/' + router.uri;
                        let targetPath = path ?? '';
                        const targetStart = canonicalUri(targetPath).split(/[?#]/)[0];
                        if (!requestPath.startsWith(targetStart) && requestPath.toLowerCase().startsWith(targetStart.toLowerCase())) targetPath = contextApplication(this)!._spelled(targetPath);

                        const exact = isExactMatch(requestPath, targetPath);

                        /* ---------- Active (segment‑eşleşme, tam eşleşme dahil) ---------- */
                        const active = exact || startsWithPath(requestPath, targetPath);

                        if (value.activeClass && (type === 'all' || type === 'active')) {
                                const clsList = value.activeClass.split(' ').filter((l: string) => l.trim().length);
                                clsList.forEach((cls: string) => this.element.classList.toggle(cls, active));
                        }

                        if (active && (type === 'all' || type === 'active')) {
                                callReported(() => value.onActive?.(), 'MJX105');
                        } else if ((type === 'all' || type === 'active')) {
                                callReported(() => value.offActive?.(), 'MJX105');
                        }

                        /* ---------- Exact (tam eşleşme) ---------- */
                        if (value.exactClass && (type === 'all' || type === 'exact')) {
                                const clsList = value.exactClass.split(' ').filter((l: string) => l.trim().length);
                                clsList.forEach((cls: string) => this.element.classList.toggle(cls, exact));
                        }

                        if (exact && (type === 'all' || type === 'exact')) {
                                callReported(() => value.onExact?.(), 'MJX105');
                        } else if ((type === 'all' || type === 'exact')) {
                                callReported(() => value.offExact?.(), 'MJX105');
                        }
                } catch (error) {
                        reportError('MJX105', error);
                }

        }
}

function keepsTrace(c: ComponentBase): boolean {
        return optionsOf(c)?.hideStrategy !== 'detach';
}

function inHiddenFragment(owner: ComponentBase | null | undefined): boolean {
        let c: any = owner;
        while (c && (c.element as Node | null)?.nodeType === Node.COMMENT_NODE) {
                if (!c.isVisible) return true;
                c = c.parent;
        }
        return false;
}

function placedIn(owner: ComponentBase, c: ComponentBase): boolean {
        const host = findAppendableComponent(owner)?.element as Node | undefined;
        if (!host) return true;
        const trace = optionsOf(c)?.placeholder as Node | undefined;
        return (c.element as Node | null)?.parentNode === host || trace?.parentNode === host;
}

function writeStyleKey(so: any, key: string, value: any): void {
        if (key.startsWith('--')) {
                if (value == null || value === '') so.removeProperty(key);
                else so.setProperty(key, String(value));
        } else {
                so[key] = value;
        }
}

function writeStyleObject(so: any, content: any, skip?: Map<string, any>): void {
        for (const key of Object.keys(content)) {
                if (skip && skip.has(key)) continue;
                writeStyleKey(so, key, content[key]);
        }
}

function waitsAtTrace(owner: ComponentBase, c: ComponentBase): boolean {
        const host = findAppendableComponent(owner)?.element as Node | undefined;
        const trace = optionsOf(c)?.placeholder as Node | undefined;
        return !!host && trace?.parentNode === host && (c.element as Node | null)?.parentNode !== host;
}

export function domAnchor(c: ComponentBase, host: Node): Node | null {
        const trace = optionsOf(c)?.placeholder as Node | undefined;
        if (trace && trace.parentNode === host) return trace;
        const node = c.element as unknown as Node | null;
        return node && node.parentNode === host ? node : null;
}

function followingAnchor(owner: ComponentBase, start: number, host: Node): Node | null {
        const siblings = owner.controls.items;
        for (let i = start; i < siblings.length; i++) {
                const anchor = siblings[i] ? domAnchor(siblings[i], host) : null;
                if (anchor) return anchor;
        }
        if ((owner.element as unknown as Node).nodeType === Node.COMMENT_NODE) {
                const close = optionsOf(owner)?.closeFragment as unknown as Node | undefined;
                return close && close.parentNode === host ? close : null;
        }
        const mount = (owner as any)._mountAnchor as Node | undefined;
        return mount && mount.parentNode === host ? mount : null;
}

function childIndex(owner: ComponentBase, c: ComponentBase): number {
        const ownItems = owner.controls.items;
        return ownItems.length > 0 && ownItems[ownItems.length - 1] === c ? ownItems.length - 1 : ownItems.indexOf(c);
}

function placeTrace(owner: ComponentBase, c: ComponentBase): void {
        if (!keepsTrace(c)) return;
        const host = findAppendableComponent(owner)?.element as unknown as Node | undefined;
        if (!host) return;
        const element = c.element as unknown as Node | null;
        if (element && element.parentNode === host) return;
        const opts: any = c.motif.options;
        const trace: Node = opts.placeholder ?? (opts.placeholder = dom.createComment("h"));
        if (trace.parentNode === host) return;
        host.insertBefore(trace, followingAnchor(owner, childIndex(owner, c) + 1, host));
        // The trace moved with the component: show finds it where it is now, not where it was hidden.
        if (opts.traceHolder !== undefined) opts.traceHolder = host;
}

function removeComponentDom(c: any, node: Node, alsoPlaceholder: boolean): void {
        const opts = optionsOf(c);
        const parent = node.parentNode;
        if (node.nodeType === Node.COMMENT_NODE) {
                if (parent) {
                        const close = (opts?.closeFragment as unknown as Node | undefined) || null;
                        if (close) {
                                let current: Node | null = node;
                                while (current) {
                                        const after: Node | null = current.nextSibling;
                                        try { parent.removeChild(current); } catch { }
                                        if (current === close) break;
                                        current = after;
                                }
                        } else {
                                try { parent.removeChild(node); } catch { }
                        }
                        if (!alsoPlaceholder) return;
                }
        } else if (parent) {
                try { parent.removeChild(node); } catch { }
                if (!alsoPlaceholder) return;
        }
        const placeholder = opts?.placeholder as Node | undefined;
        if (placeholder && placeholder.parentNode) {
                try { placeholder.parentNode.removeChild(placeholder); } catch { }
        }
}

function detachDomWithAnimation(c: any): void {
        const node = c.element as unknown as Node | null;
        if (!node || c._keepElementOnDispose === true) return;
        const opts = c.motif.options;
        const t = opts?.[TRANSITION_SLOT] as TransitionApi | undefined;
        try {
                const skip = t?.skipNextLeave === true || c._forceInstantDetach === true;
                if (skip) {
                        if (t) t.skipNextLeave = false;
                        c._forceInstantDetach = false;
                        removeComponentDom(c, node, true);
                        return;
                }
        } catch { }
        if (!t && !opts?.transitionOut) {
                removeComponentDom(c, node, false);
                return;
        }
        try {
                opts.transition.leaveTransition(() => {
                        removeComponentDom(c, node, false);
                });
        } catch {
                removeComponentDom(c, node, false);
        }
}

async function detachDomWithAnimationAsync(c: any, run?: object): Promise<void> {
        const node = c.element as unknown as Node | null;
        if (!node || c._keepElementOnDispose === true) return;
        const opts = c.motif.options;
        const t = opts?.[TRANSITION_SLOT] as TransitionApi | undefined;
        try {
                const skip = t?.skipNextLeave === true || c._forceInstantDetach === true;
                if (skip) {
                        if (t) t.skipNextLeave = false;
                        c._forceInstantDetach = false;
                        removeComponentDom(c, node, true);
                        return;
                }
        } catch { }
        if (!t && !opts?.transitionOut) {
                removeComponentDom(c, node, false);
                return;
        }
        return new Promise<void>((resolve) => {
                try {
                        opts.transition.leaveTransition(() => {
                                if (!run || c._baseCtx?._leaveRun === run) removeComponentDom(c, node, false);
                                resolve();
                        }, run);
                } catch {
                        removeComponentDom(c, node, false);
                        resolve();
                }
        });
}

function disposeShallow(c: any): void {
        if (c.isDisposed) return;
        ComponentHelper.callDisposing.call(c, c);
        try {
                offAll(c);
        } catch {

        }
        c.motif.stopAnimations();

        deactivateBindings(c);
        if (attrHolds.live !== 0) forgetHolds(c._baseCtx?._attr);
        if (childrenOf(c).length) {
                for (const child of c._controls.items) {
                        try {
                                disposeShallow(child);
                        } catch {

                        }
                }
        }
        ComponentHelper.callDisposed.call(c, c);
        safeCall(() => { c._baseCtx?._emiters?.clear(); }, 'disposeShallow.emiters');
        c.isDisposed = true;
        Disposable.prototype.dispose.call(c);
}

function deepCleanup(c: any): void {
        try { c.parent = null; } catch { }

        c._eventHandlers = undefined;

        try { c._class?._countsStore?.clear(); } catch { }
        try { c._class?._watchersStore?.clear(); } catch { }
        try { c._baseCtx?._attr?._attrMapStore?.clear(); } catch { }
        try { c._baseCtx?._attr?._watchersStore?.clear(); } catch { }
        try {
                const opts = c._motif?.options;
                if (opts) {
                        opts.cache = undefined;
                        opts.closeFragment = undefined;
                        opts.placeholder = undefined;
                }
        } catch {

        }
        try { c.element = null; } catch { }
        try { c.props = undefined; } catch { }
        try { c.childs = undefined; } catch { }
        try { c.class = undefined; } catch { }
        try { c.attr = undefined; } catch { }
        try { c.parent = null; } catch { }

        try { if (c._motif) c._motif.options = undefined; } catch { }
        const keys = Object.keys(c);
        for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                if (key === '_motif' || key === '_flags') continue;
                try { c[key] = undefined; } catch { }
        }
        c._store = null;
        if ((c._flags & F_LIST_CONTAINER) !== 0) listContainers.delete(c);
        c._flags = F_DISPOSED | F_HIDDEN | F_DISPOSED_FIRED | F_POSTCONFIG | F_PREBOUND;
}

const DISPOSE_STARTED = Promise.resolve();

function subtreeDisposesSync(c: any, root: boolean): boolean {
        if (!root && c._disposing && !c.isDisposed) return false;
        if (c.disposeAsync !== ComponentBase.prototype.disposeAsync) return false;
        const opts = optionsOf(c);
        if (opts) {
                if (opts.transitionOut) return false;
                const t = opts[TRANSITION_SLOT] as TransitionApi | undefined;
                if (t) {
                        if (t.activeAnimations && t.activeAnimations.length > 0) return false;
                        if (t.activeCssCancel) return false;
                        if (t.classes || (t.name && t.name.length > 0)) return false;
                }
        }
        const items = childrenOf(c);
        if (items.length) {
                for (let i = 0; i < items.length; i++) {
                        const child = items[i];
                        if (child && !child.isDisposed && !subtreeDisposesSync(child, false)) return false;
                }
        }
        return true;
}

const rootApplications = new WeakMap<object, Application>();

export function noteRootApplication(c: ComponentBase, app: Application): void {
        rootApplications.set(c, app);
}

const teardownApplications = new WeakMap<object, Application>();
let teardownSeen = false;
let contextOverridden = false;
let lastCheckedCtor: Function | undefined;
const checkedCtors = new WeakSet<Function>();
let baseContextGetter: Function | undefined;

function noteContextOverride(ctor: Function): void {
        if (contextOverridden || ctor === lastCheckedCtor) return;
        lastCheckedCtor = ctor;
        if (checkedCtors.has(ctor)) return;
        checkedCtors.add(ctor);
        baseContextGetter ??= Object.getOwnPropertyDescriptor(ComponentBase.prototype, 'context')!.get;
        if ((ctor.prototype as any).__lookupGetter__('context') !== baseContextGetter) contextOverridden = true;
}

function applicationOf(c: any): Application | undefined {
        const parent = c.parent;
        let app: any;
        if (parent) {
                baseContextGetter ??= Object.getOwnPropertyDescriptor(ComponentBase.prototype, 'context')!.get;
                if (parent.__lookupGetter__('context') === baseContextGetter) app = applicationOf(parent);
                else { const ctx: any = parent.context; app = ctx?.[RAW_APPLICATION] ?? ctx; }
        }
        return app ?? teardownApplications.get(c) ?? mainApplication();
}

function contextApplication(c: any): Application | undefined {
        baseContextGetter ??= Object.getOwnPropertyDescriptor(ComponentBase.prototype, 'context')!.get;
        if (c.__lookupGetter__('context') !== baseContextGetter) {
                const ctx = c.context;
                return ctx?.[RAW_APPLICATION] ?? ctx;
        }
        return contextOverridden || teardownSeen ? applicationOf(c) : mainApplication();
}

function ownApplication(c: any): Application | null {
        try {
                const app = c.application;
                if (!isApplication(app)) return null;
                const raw: Application | undefined = (app as any)[RAW_APPLICATION];
                if (raw === undefined) return app;
                return raw.state === 'disposing' ? raw : null;
        } catch { return null; }
}

function owningApplication(c: any): Application | null {
        let marked = false;
        for (let p = c; p; p = p.parent) {
                const root = rootApplications.get(p);
                if (root) return root;
                const app = ownApplication(p);
                if (app && app.state === 'disposing') return app;
                if (app) marked = true;
                const recorded = teardownApplications.get(p);
                if (recorded) return recorded;
        }
        return marked ? null : mainApplication() ?? null;
}

function ownProvider(c: any): ServiceProvider | null {
        try {
                const p = c.provider;
                return p instanceof ServiceProvider ? p : null;
        } catch { return null; }
}

function disposePrefix(c: any, options: IDisposeOptions, asChild: boolean): void {
        const ctx = asChild ? 'disposeAsync' : 'dispose';
        if (isApplicationDisposing()) {
                const app = owningApplication(c);
                if (app && app.state === 'disposing') { teardownApplications.set(c, app); teardownSeen = true; }
        }
        if (!asChild && options?.skipLeaveTransition) {
                c.motif.options.transition.skipNextLeave = true;
        }
        safeCall(() => { ComponentHelper.callDisposing.call(c, c); }, ctx + '.callDisposing');
        offAll(c, asChild && c._keepElementOnDispose !== true && (c.element as Node | null)?.isConnected === false);
        deactivateBindings(c);
        if (attrHolds.live !== 0) forgetHolds(c._baseCtx?._attr);
        safeCall(() => { c.parent?.controls?.silentDetach?.(c, true); }, ctx + '.silentDetach');
}

function disposeFinish(c: any, options: IDisposeOptions, asChild: boolean): void {
        c.isDisposed = true;
        Disposable.prototype.dispose.call(c);
        if (asChild) {
                if (c._controls) c._controls.items = [];
                safeCall(() => { ComponentHelper.callDisposed.call(c, c); }, 'disposeAsync.callDisposed');
                safeCall(() => { c._baseCtx?._emiters?.clear(); }, 'disposeAsync.emiters');
                if (options?.deep !== false) {
                        deepCleanup(c);
                }
                releaseServiceOwner(c);
                return;
        }
        c.element = null;
        safeCall(() => { ComponentHelper.callDisposed.call(c, c); }, 'dispose.callDisposed');
        safeCall(() => { c._baseCtx?._emiters?.clear(); }, 'dispose.emiters');
        offAll(c);
        deepCleanup(c);
        releaseServiceOwner(c);
}

async function disposeRemainderAsync(c: any, options: IDisposeOptions, asChild: boolean, leave: Promise<void> | undefined): Promise<void> {
        if (leave) {
                await leave;
        } else {
                if (asChild) {
                        await c.motif.stopAnimations();
                        c._forceInstantDetach = true;
                } else if (peekTransition(c)?.skipNextLeave) {
                        await c.motif.stopAnimations();
                }
                await detachDomWithAnimationAsync(c);
        }
        if (!asChild && c.constructor.name !== 'TransportTo') {
                await disposeContentBlocks(c);
        }
        const childOptions: IDisposeOptions = { deep: options?.deep };
        await safeCallAsync(async () => {
                if (c.isDisposed) { return; }
                const ctrls = Array.from(childrenOf(c)) as any[];
                if (ctrls.length) {
                        await Promise.all(ctrls.map(child => asChild
                                ? safeCallAsync(async () => { await child.disposeAsync(childOptions); }, 'disposeAsync.disposeAsyncChildren.handler')
                                : (async () => {
                                        try {
                                                await child.disposeAsync(childOptions);
                                        } catch (error) {
                                                reportError('MJX107', error);
                                        }
                                })()));
                }
        }, asChild ? 'disposeAsync.disposeAsyncChildren' : 'dispose.disposeAsync');
        if (!asChild && c.isDisposed) { return; }
        disposeFinish(c, options, asChild);
}

function disposeRemainderSync(root: any, options: IDisposeOptions, asChild: boolean, rootDetached: boolean): Promise<void>[] | null {
        const childOptions: IDisposeOptions = { deep: options?.deep };
        const nodes: any[] = [root];
        const parents: number[] = [-1];
        let pending: Promise<void>[] | null = null;
        if (!rootDetached) detachDomWithAnimation(root);
        for (let n = 0; n < nodes.length; n++) {
                const node = nodes[n];
                if (node.isDisposed) continue;
                const items = childrenOf(node);
                if (items.length === 0) continue;
                const ctrls = Array.from(items) as any[];
                for (let j = 0; j < ctrls.length; j++) {
                        const child = ctrls[j];
                        if (child.isDisposed) continue;
                        if (child._disposing) {
                                (pending ??= []).push(child._disposing);
                                continue;
                        }
                        try {
                                retireServiceOwner(child);
                                child._disposing = root._disposing;
                                disposePrefix(child, childOptions, true);
                                if ((child.element as Node | null)?.isConnected !== false) detachDomWithAnimation(child);
                                nodes.push(child);
                                parents.push(n);
                        } catch (error) {
                                reportError('MJX107', error);
                        }
                }
        }
        const count = nodes.length;
        if (count > 1) {
                const heights = new Array<number>(count).fill(0);
                for (let i = count - 1; i >= 1; i--) {
                        const p = parents[i];
                        if (heights[i] + 1 > heights[p]) heights[p] = heights[i] + 1;
                }
                const order: number[] = [];
                for (let i = 1; i < count; i++) order.push(i);
                order.sort((a, b) => heights[a] - heights[b] || a - b);
                for (let k = 0; k < order.length; k++) {
                        try {
                                disposeFinish(nodes[order[k]], childOptions, true);
                        } catch (error) {
                                reportError('MJX107', error);
                        }
                }
        }
        if (pending) return pending;
        if (!asChild && root.isDisposed) { return null; }
        disposeFinish(root, options, asChild);
        return null;
}

const BASE_PROTO = {
        get emiters(): ComponentEmiter {
                const base = this as unknown as BaseCtx;
                return base._emiters ??= new ComponentEmiter(base.owner);
        },
        _offAll(this: BaseCtx): void {
                offAll(this.owner);
        },
        _deactivateBindings(this: BaseCtx): void {
                deactivateBindings(this.owner);
        },
        _activateBindings(this: BaseCtx): void {
                activateBindings(this.owner);
        },
        _reactivateBindings(this: BaseCtx): void {
                reactivateBindings(this.owner);
        },
        _activatePreBindings(this: BaseCtx): void {
                activatePreBindings(this.owner);
        },
        _detachDomWithAnimation(this: BaseCtx): void {
                detachDomWithAnimation(this.owner);
        },
        _detachDomWithAnimationAsync(this: BaseCtx, run?: object): Promise<void> {
                return detachDomWithAnimationAsync(this.owner, run);
        },
        _disposeShallow(this: BaseCtx): void {
                disposeShallow(this.owner);
        },
        _deepCleanup(this: BaseCtx): void {
                deepCleanup(this.owner);
        },
};

const EV_SELF = 1;
const EV_TRUSTED = 2;
const EV_PREVENT = 4;
const EV_STOP = 8;
const EV_CAPTURE = 16;
const EV_DOM = 32;
const EV_REMOVED = 64;
const EV_ONCE = 128;
const EV_CONTENT = 256;

const NO_MODS: string[] = [];

let eventDispatchDepth = 0;

class EventRecord {
        owner: any;
        key: string;
        original: (sender: any, e: any) => any;
        type: string;
        flags: number;
        next: EventRecord | undefined;
        options: AddEventListenerOptions | undefined;

        constructor(owner: any, key: string, original: (sender: any, e: any) => any, type: string, flags: number) {
                this.owner = owner;
                this.key = key;
                this.original = original;
                this.type = type;
                this.flags = flags;
                this.next = undefined;
                this.options = undefined;
        }

        handleEvent(ev: Event): void {
                const flags = this.flags;
                if ((flags & EV_REMOVED) !== 0) return;
                const owner = this.owner;
                const at: any = (ev as any).currentTarget;
                if ((flags & EV_CONTENT) !== 0 && at && at.nodeType === Node.ELEMENT_NODE && !isContentElement(owner, at)) {
                        unbindContentFrom(at, this);
                        return;
                }
                if ((flags & EV_SELF) !== 0 && ev.target !== ((flags & EV_CONTENT) !== 0 ? at : owner.element)) return;
                if ((flags & EV_TRUSTED) !== 0 && !ev.isTrusted) return;
                const cb: any = this.original;
                let res: any;
                try {
                        if (cb && cb.length <= 1) {
                                res = cb(ev);
                        } else if (cb) {
                                res = cb(owner, ev);
                        }
                } catch (error) {
                        reportError('MJX123', error, this.type);
                }
                if (res && typeof res.then === 'function') {
                        const type = this.type;
                        res.then(undefined, (error: unknown) => reportError('MJX123', error, type));
                }
                if ((flags & EV_PREVENT) !== 0) { preventEvent(ev); }
                if ((flags & EV_STOP) !== 0) { stopEvent(ev); }
                if (res && (res as any).cancel === true) {
                        preventEvent(ev);
                        stopEvent(ev);
                }
                if ((flags & EV_ONCE) !== 0) {
                        this.flags |= EV_REMOVED;
                        if ((flags & EV_CONTENT) !== 0) {
                                unbindContent(owner, this);
                        } else if ((flags & EV_DOM) !== 0) {
                                const rec = this;
                                safeCall(() => { owner.element.removeEventListener(rec.type, rec, (flags & EV_CAPTURE) !== 0); }, 'once.removeEventListener');
                        }
                }

        }
}

function preventEvent(ev: any): void {
        if (typeof ev?.preventDefault === 'function') ev.preventDefault();
}

function stopEvent(ev: any): void {
        if (typeof ev?.stopPropagation === 'function') ev.stopPropagation();
}

function isEventInside(el: any, ev: any): boolean {
        const target = ev.target;
        let node = target;
        while (node) {
                if (el === node || el.contains(node)) return true;
                const root = node.getRootNode();
                node = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? root.host : undefined;
        }
        if (el.getRootNode() === target.getRootNode()) return false;
        return typeof ev.composedPath === 'function' && ev.composedPath().indexOf(el) > -1;
}

function addEventRecord(c: any, record: EventRecord): void {
        let last: EventRecord | undefined = c._eventHandlers;
        if (last === undefined) {
                c._eventHandlers = record;
                return;
        }
        while (last.next !== undefined) last = last.next;
        last.next = record;
}

function compactEventRecords(c: any): void {
        let head: EventRecord | undefined;
        let tail: EventRecord | undefined;
        for (let r: EventRecord | undefined = c._eventHandlers; r !== undefined; r = r.next) {
                if ((r.flags & EV_REMOVED) !== 0) continue;
                if (tail === undefined) head = r; else tail.next = r;
                tail = r;
        }
        if (tail !== undefined) tail.next = undefined;
        c._eventHandlers = head;
}

function hasEventKey(c: any, key: string): boolean {
        for (let r: EventRecord | undefined = c._eventHandlers; r !== undefined; r = r.next) {
                if ((r.flags & EV_REMOVED) === 0 && r.key === key) return true;
        }
        return false;
}

function isContentOwner(c: any): boolean {
        return (c.element as Node | null | undefined)?.nodeType === Node.COMMENT_NODE;
}

function collectContent(child: any, out: Element[]): Element[] {
        const node = child.element as Node | null | undefined;
        if (node && node.nodeType === Node.ELEMENT_NODE) out.push(node as Element);
        else if (node && node.nodeType === Node.COMMENT_NODE) for (const kid of childrenOf(child)) collectContent(kid, out);
        return out;
}

function contentElements(c: any): Element[] {
        const out: Element[] = [];
        for (const kid of childrenOf(c)) collectContent(kid, out);
        return out;
}

function isContentElement(c: any, el: any): boolean {
        return contentElements(c).indexOf(el) > -1;
}

function bindContentTo(el: Element, r: EventRecord): void {
        safeCall(() => { (el as any).addEventListener(r.type, r, r.options); }, 'content.addEventListener');
}

function unbindContentFrom(el: Element, r: EventRecord): void {
        safeCall(() => { (el as any).removeEventListener(r.type, r, (r.flags & EV_CAPTURE) !== 0); }, 'content.removeEventListener');
}

function bindContent(c: any, r: EventRecord): void {
        for (const el of contentElements(c)) bindContentTo(el, r);
}

function unbindContent(c: any, r: EventRecord): void {
        for (const el of contentElements(c)) unbindContentFrom(el, r);
}

function attachContent(owner: any, child: ComponentBase): void {
        for (let c: any = owner; c && isContentOwner(c); c = c.parent) {
                for (let r: EventRecord | undefined = c._eventHandlers; r !== undefined; r = r.next) {
                        if ((r.flags & (EV_CONTENT | EV_REMOVED)) !== EV_CONTENT) continue;
                        for (const el of collectContent(child, [])) bindContentTo(el, r);
                }
        }
}

function releaseContent(owner: any, child: ComponentBase): void {
        for (let c: any = owner; c && isContentOwner(c); c = c.parent) {
                for (let r: EventRecord | undefined = c._eventHandlers; r !== undefined; r = r.next) {
                        if ((r.flags & (EV_CONTENT | EV_REMOVED)) !== EV_CONTENT) continue;
                        for (const el of collectContent(child, [])) unbindContentFrom(el, r);
                }
        }
}

function offAll(c: any, detached = false): void {
        const head: EventRecord | undefined = c._eventHandlers;
        if (head === undefined) return;
        for (let r: EventRecord | undefined = head; r !== undefined; r = r.next) {
                if ((r.flags & (EV_DOM | EV_REMOVED)) !== EV_DOM) { continue; }
                if ((r.flags & EV_CONTENT) !== 0) {
                        if (!detached) unbindContent(c, r);
                        r.flags |= EV_REMOVED;
                        continue;
                }
                if (detached) {
                        r.flags |= EV_REMOVED;
                        r.owner = undefined;
                        r.original = undefined as any;
                        continue;
                }
                try {
                        (c.element as any).removeEventListener(r.type, r, (r.flags & EV_CAPTURE) !== 0);
                } catch { }
        }
        c._eventHandlers = undefined;
}

function deactivateBindings(c: any): void {
        try { if (c._bindings?._items?.length) c._bindings.deactivateAll(); } catch { }
}

function activateBindings(c: any): void {
        try { c._bindings?.activateAll(); } catch { }
}

function reactivateBindings(c: any): void {
        try { c._bindings?.reActivateAll(); } catch { }
}

function activatePreBindings(c: any): void {
        if ((c._flags & F_PREBOUND) !== 0) return;
        const registered = c._bindings?._items as IBaseBinding[] | undefined;
        if (registered && registered.length > 0) {
                c._bindings.items.filter((x: IBaseBinding) => x.propertyName == "isWait" || x.propertyName == "display").forEach((b: IBaseBinding) => {
                        b.activate();
                }
                );
        }
        c._flags |= F_PREBOUND;
}

export function setLeaveContainer(c: any, owner: ComponentBase): void {
        (c._baseCtx ?? (c._baseCtx = createBaseCtx(c)))._leaveContainer = owner;
}

export function noteListAdopted(c: any): void {
        const f = c._flags;
        if ((f & F_LIST_SEEN) !== 0) return;
        c._flags = f | F_LIST_SEEN | (c.parent !== null && c.parent !== undefined ? F_LIST_ADOPTED : 0);
}

export function isListAdopted(c: any): boolean {
        return (c._flags & F_LIST_ADOPTED) !== 0;
}

const listContainers = new WeakMap<ComponentBase, ListBinding>();

export function noteListContainer(c: any, list: ListBinding): void {
        c._flags |= F_LIST_CONTAINER;
        listContainers.set(c, list);
}

export function listOf(c: any): ListBinding | undefined {
        return (c._flags & F_LIST_CONTAINER) !== 0 ? listContainers.get(c) : undefined;
}

export function hasFlag(c: any, flag: number): boolean {
        return (c._flags & flag) !== 0;
}

export function setFlag(c: any, flag: number, value: boolean): void {
        c._flags = value ? c._flags | flag : c._flags & ~flag;
}

function createBaseCtx(owner: ComponentBase): BaseCtx {
        const base: BaseCtx = Object.create(BASE_PROTO);
        base.owner = owner;
        return base;
}

function controlsOwner(collection: ControlCollection): any {
        return (collection as any).owner;
}

const NO_CHILDREN: ComponentBase[] = Object.freeze([]) as any;
const NO_BINDINGS: IBaseBinding[] = Object.freeze([]) as any;

function childrenOf(c: any): ComponentBase[] {
        return c._controls?.items ?? NO_CHILDREN;
}

function createOwnedControls(c: ComponentBase): ControlCollection {
        const controls = new ControlCollection(c);
        controls.onAdd = ownerControlAdded;
        controls.onAddBeforeBuild = ownerControlAddedBeforeBuild;
        controls.onRemove = ownerControlRemoved;
        return controls;
}

function ownerControlAdded(this: ControlCollection, c: ComponentBase) {
        const owner = controlsOwner(this);
        attachContent(owner, c);
        if (hasEventKey(owner, 'controladded')) owner.motif.trigger('controladded', { control: c });
        if (!owner.isVisible && (owner.element as Node)?.nodeType === Node.COMMENT_NODE) return;
        ComponentHelper.internalBuild.call(owner, c);
}

function ownerControlAddedBeforeBuild(this: ControlCollection, c: ComponentBase) {
        const owner = controlsOwner(this);
        attachContent(owner, c);
        if (hasEventKey(owner, 'controladded')) owner.motif.trigger('controladded', { control: c });
}

function ownerControlRemoved(this: ControlCollection, c: ComponentBase) {
        const owner = controlsOwner(this);
        releaseContent(owner, c);
        if (hasEventKey(owner, 'controlremoved')) owner.motif.trigger('controlremoved', { control: c });
}

const fragmentCloseMarkers = new WeakMap<Comment, Comment>();

var globalId = 0;

const LIFECYCLE_X_EVENTS = new Set([
        'building', 'built', 'initializing', 'initialized', 'disposing', 'disposed',
        'config', 'configured', 'visibilitychanged', 'activated', 'deactivated'
]);

export interface IDisposeOptions {
        deep?: boolean;
        skipLeaveTransition?: boolean;
}

export interface SiblingsApi {
        all: () => ComponentBase[] | undefined;
        next: () => ComponentBase | undefined;
        prev: () => ComponentBase | undefined;
        nextAll: () => any;
        prevAll: () => any;
}

const RAW_APPLICATION = Symbol('motif.rawApplication');
const SCOPED_SUBSCRIBERS = new Set<PropertyKey>(['on', 'onRouterChanged']);

/**
 * Uygulamanın bileşene bağlı görünümü. `on`/`onRouterChanged` aboneliklerini sahibin ömrüne
 * kaydeder; diğer tüm üyeler (alanlar, metotlar, atamalar) uygulamanın kendisine yönlenir.
 */
function createScopedContext(app: Application, owner: ComponentBase): Application {
        const cache = new Map<PropertyKey, { fn: Function; bound: Function }>();
        return new Proxy(app, {
                get(target, prop) {
                        if (prop === RAW_APPLICATION) { return target; }
                        const value = Reflect.get(target, prop, target);
                        if (typeof value !== 'function') { return value; }
                        const hit = cache.get(prop);
                        if (hit && hit.fn === value) { return hit.bound; }
                        const bound = SCOPED_SUBSCRIBERS.has(prop)
                                ? (...args: any[]) => owner._trackContextSubscription(value.apply(target, args))
                                : value.bind(target);
                        cache.set(prop, { fn: value, bound });
                        return bound;
                },
                set(target, prop, value) {
                        return Reflect.set(target, prop, value, target);
                },
        });
}

export abstract class ComponentBase<TElement extends ElementType = any, TProps extends object = any> extends Disposable {

        private _motif?: ComponentMotif<this, TProps> = undefined;
        public get motif(): ComponentMotif<this, TProps> {
                return this._motif !== undefined ? this._motif : (this._motif = new ComponentMotif<this, TProps>(this, (this.isDisposed && !this.element ? undefined : new ComponentOptionsImpl(this)) as unknown as ComponentMotif<this, TProps>['options']));
        }

        public element: TElement;
        public props: TProps;
        private _flags: number = 0;
        public get isBuilt(): boolean {
                return (this._flags & F_BUILT) !== 0;
        }
        public set isBuilt(value: boolean) {
                this._flags = value ? this._flags | F_BUILT : this._flags & ~F_BUILT;
        }
        public get isInitialized(): boolean {
                return (this._flags & F_INITIALIZED) !== 0;
        }
        public set isInitialized(value: boolean) {
                this._flags = value ? this._flags | F_INITIALIZED : this._flags & ~F_INITIALIZED;
        }
        public get isDisposed(): boolean {
                return (this._flags & F_DISPOSED) !== 0;
        }
        public set isDisposed(value: boolean) {
                this._flags = value ? this._flags | F_DISPOSED : this._flags & ~F_DISPOSED;
        }
        public get isConfigured(): boolean {
                return (this._flags & F_CONFIGURED) !== 0;
        }
        public set isConfigured(value: boolean) {
                this._flags = value ? this._flags | F_CONFIGURED : this._flags & ~F_CONFIGURED;
        }
        public get isPainting(): boolean {
                return (this._flags & F_PAINTING) !== 0;
        }
        public set isPainting(value: boolean) {
                this._flags = value ? this._flags | F_PAINTING : this._flags & ~F_PAINTING;
        }
        public get isPainted(): boolean {
                return (this._flags & F_PAINTED) !== 0;
        }
        public set isPainted(value: boolean) {
                this._flags = value ? this._flags | F_PAINTED : this._flags & ~F_PAINTED;
        }
        public get isVisible(): boolean {
                return (this._flags & F_HIDDEN) === 0;
        }
        public set isVisible(value: boolean) {
                this._flags = value ? this._flags & ~F_HIDDEN : this._flags | F_HIDDEN;
        }
        private _controls?: ControlCollection = undefined;
        public get controls(): ControlCollection {
                return this._controls !== undefined || (this.isDisposed && !this.element) ? this._controls! : (this._controls = createOwnedControls(this));
        }
        public set controls(value: ControlCollection) {
                this._controls = value;
        }

        private _eventHandlers?: EventRecord;
        private _class?: IClass<TElement> = undefined;
        public get class(): IClass<TElement> {
                return this._class !== undefined || (this.isDisposed && !this.element) ? this._class! : (this._class = new controlClass(this as any) as any as IClass<TElement>);
        }
        public set class(value: IClass<TElement>) {
                this._class = value;
        }
        public get attr(): controlAttribute<TElement> {
                const base = this._baseCtx;
                const attr = base !== undefined ? base._attr : undefined;
                return attr !== undefined || (this.isDisposed && !this.element) ? attr : (this._base._attr = new controlAttribute(this as any));
        }
        public set attr(value: controlAttribute<TElement>) {
                const base = this._baseCtx;
                if (base !== undefined) base._attr = value;
                else if (value !== undefined) this._base._attr = value;
        }
        private _bindings?: BindingCollection = undefined;
        public get bindings(): BindingCollection {
                return this._bindings !== undefined || (this.isDisposed && !this.element) ? this._bindings! : (this._bindings = new BindingCollection(this));
        }
        public set bindings(value: BindingCollection) {
                this._bindings = value;
        }
        /** Watchers of style(fn): kept one by one; a new call stops the previous one. */
        private _styleFx?: { stop: () => void; binding: IBaseBinding; pins: Map<string, any> };

        public useModel<TModel>(modelCtor: TModel): UnwrapValueRefs<TModel> {
                return reactive<TModel>(modelCtor);
        }

        private _computeHideStrategy(): 'placeholder' | 'detach' {
                return keepsTrace(this) ? 'placeholder' : 'detach';
        }

        private _isInDom(): boolean {
                try {
                        if (!this.element) return false;
                        const node = this.element as unknown as Node;
                        if (node.nodeType === Node.COMMENT_NODE) {
                                return !!node.parentNode;
                        }
                        return !!node.parentNode;
                } catch { return false; }
        }
        public set isWait(value: boolean) {
                /* @DEV-ONLY */ if (((this._flags & F_WAIT) !== 0) !== value) componentEvent('component:wait', this, { waiting: value });
                this._flags = value ? this._flags | F_WAIT : this._flags & ~F_WAIT;
                if (value && hasFlag(this, F_SLICED)) unslice(this);
                if (this.isBuilt) {
                        if (value) {
                                this.motif.hide();
                        } else if (this.isVisible && this.parent && waitsAtTrace(this.parent, this)) {
                                if (!this._disposing) {
                                        this._base._leaveRun = null;
                                        void this.motif.stopAnimations();
                                }
                                ComponentHelper.internalBuild.call(this.parent, this);
                        } else {
                                this.motif.show();
                        }
                        return;
                }
                if (value === false && this.parent && this.parent.isBuilt && (this._flags & F_BUILDING) === 0) {
                        if (hasFlag(this, F_SLICED)) sliceLetIn(this, () => ComponentHelper.internalBuild.call(this.parent!, this));
                        else ComponentHelper.internalBuild.call(this.parent, this);
                }

        }
        public get isWait(): boolean {
                return (this._flags & F_WAIT) !== 0;
        }

        constructor(element: TElement, props: TProps = {} as TProps) {
                super();
                noteContextOverride(new.target);
                const asComponentRoot = constructingComponentRoot;
                constructingComponentRoot = false;
                recordServiceOwner(this);
                /* @DEV-ONLY */ componentCreated(this);
                if (this.onElementCreating) {
                        this.element = this.onElementCreating.call(this);
                } else if ((props as any)?.onElementCreating) {
                        this.element = (props as any).onElementCreating.call(this);
                } else {
                        this.element = element;
                }
                if ((this.element as any)?.nodeType !== 3) {
                        if (this._controls === undefined) this._controls = new ControlCollection(this);
                }

                const refs = props ? extractRefs(props, this) : [];

                if (props && ParseProps(props, this)) props = {} as TProps;
                applyComponentOptions((props as any)?.options, this);
                this.props = props;

                // (class/style/id/tabindex/role/aria-*/data-*) kök düğüme (root node) düşer, prop'lar this.props'ta kalır.
                if (props) {
                        const ctor0 = new.target as any;
                        const plain = !asComponentRoot && (ctor0 === ComponentBase || Object.getPrototypeOf(ctor0) === ComponentBase);
                        if (plain) applyPlainElementProps(props, this);
                        else applyFallthroughProps(props, this);
                }

                if (refs.length > 0) {
                        for (const fn of takePendingRefs(this, refs)) {
                                callReported(() => fn(this), 'MJX122', 'ref');
                        }
                }

                ComponentHelper.callOnInitializing(this);
                if (this.isDisposed) return;
                const controls = this._controls;
                if (controls) {
                        controls.onAdd = ownerControlAdded;
                        controls.onAddBeforeBuild = ownerControlAddedBeforeBuild;
                        controls.onRemove = ownerControlRemoved;
                }
                ComponentHelper.callOnInitialized(this);

                const ctor = new.target as any;
                const isBaseCtor = ctor === ComponentBase || Object.getPrototypeOf(ctor) === ComponentBase;
                if (isBaseCtor) {
                        ComponentHelper.callConfig(this);
                } else {
                        this._base._configDeferred = true;
                }

        }






        public childs?: any[];
        private _baseCtx?: BaseCtx = undefined;
        private _init?: (sender: ComponentBase, e: EventArgs) => void = undefined;
        protected get _base(): BaseCtx {
                return this._baseCtx !== undefined || (this.isDisposed && !this.element) ? this._baseCtx! : (this._baseCtx = createBaseCtx(this));
        }
        public parent: ComponentBase | null = null;
        public onElementCreating?(): TElement;
        public initializeComponent?(sender: ComponentBase): void;
        public onBuilding?(sender: ComponentBase, e: EventArgs): void;
        public onBuilt?(sender: ComponentBase, e: EventArgs): void;
        public onMounted?(sender: ComponentBase, e: EventArgs): void;
        public onInitializing?(sender: ComponentBase, e: EventArgs): void;
        public onInitialized?(sender: ComponentBase, e: EventArgs): void;
        public onDisposing?(sender: ComponentBase, e: EventArgs): void;
        public onDisposed?(sender: ComponentBase, e: EventArgs): void;
        public onConfig?(sender: ComponentBase, e: EventArgs): void;
        public onConfigured?(sender: ComponentBase, e: EventArgs): void;
        public onVisibilityChanged?(sender: ComponentBase, e: VisibilityChangedEventArgs): void;
        /** Fires when a keepAlive route component leaves its outlet and is cached (RoutingEngine). */
        public onDeactivated?(sender: ComponentBase, e: EventArgs): void;
        /** Fires when a keepAlive route component is attached to its outlet again from the cache (RoutingEngine). */
        public onActivated?(sender: ComponentBase, e: EventArgs): void;
        public view?(): ComponentBase;
        private _scopedContext?: Application;

        public get context(): Application {
                const app: Application = (contextOverridden || teardownSeen ? applicationOf(this) : mainApplication()) as Application;
                if (!app) { return app; }
                if ((this._scopedContext as any)?.[RAW_APPLICATION] !== app) {
                        this._scopedContext = createScopedContext(app, this);
                }
                return this._scopedContext!;
        }
        private _contextOffs?: Array<() => void>;

        /** @internal context üzerinden açılan aboneliği bileşenin ömrüne bağlar; iptal fonksiyonunu döndürür. */
        public _trackContextSubscription(off: () => void): () => void {
                if (typeof off !== 'function') { return off; }
                if (this.isDisposed) { off(); return off; }
                const d = this._register(trackedCleanup(off));
                (this._contextOffs ??= []).push(off);
                return () => { this._disposables.detach(d); off(); };
        }

        public build(building: boolean = true) {
                checkReservedMembers(this);
                ComponentHelper.callConfigured(this);
                activatePreBindings(this);
                if (this.isDisposed || !this.element || this.isWait) { return; }
                if (this.isBuilt || this.isWait) {
                        return;
                }
                this._flags |= F_BUILDING;
                /* @DEV-ONLY */ const devBuildAt = buildStarted();
                try {
                        ComponentHelper.callBuilding(this);
                        if (this.isDisposed) { return; }
                        var ph: any = this.element;
                        if (building) {
                                ph = dom.createDocumentFragment();
                        }
                        const isFragment = (typeof this.element !== 'string' && (this.element as unknown as Node).nodeType === Node.COMMENT_NODE);
                        if (isFragment) {
                                this.motif.options.cache = dom.createDocumentFragment();
                                (this.element as any).textContent = "[";
                                this.motif.options.cache!.appendChild(this.element as unknown as Node);
                        }
                        if (this.isBuilt) {
                                return;
                        }


                        ComponentHelper.callInitializeComponent(this);
                        if (this.isDisposed) { return; }

                        if (this.view) {
                                const templ = this.view();
                                this.controls.add(templ);
                                if (this.isDisposed) { return; }
                        }

                        const deferredSelectValue: IBaseBinding[] = (this.element as any)?.nodeName === 'SELECT'
                                ? this.bindings.items.filter(b => b.propertyName === 'value')
                                : NO_BINDINGS;
                        if (deferredSelectValue.length) {
                                try {
                                        this.bindings.items.filter(b => !deferredSelectValue.includes(b)).forEach(b => b.activate());
                                } catch { }
                        } else {
                                activateBindings(this);
                        }

                        const kids = childrenOf(this);
                        const hiddenRoot = isFragment && inHiddenFragment(this);
                        const sliceHost = findAppendableComponent(this);
                        const rows = listOf(this);
                        for (const element of kids.length ? kids.slice() : kids) {
                                var target = isFragment ? this.motif.options.cache : this.element;
                                if (!element.isWait && sliceHost && sliceWanted(sliceHost, element)) sliceDefer(element, sliceHost);
                                if (!element.isWait) {
                                        element.parent = this;
                                        if (rows === undefined) element.build(false);
                                        else if (!rows._buildRow(element)) continue;
                                }
                                if (element.isWait || ((!element.isVisible || hiddenRoot) && (element.element as unknown as Node | null)?.nodeType !== Node.COMMENT_NODE)) {
                                        if (keepsTrace(element)) {
                                                const opts: any = element.motif.options;
                                                (building ? ph : target as any).appendChild(opts.placeholder ?? (opts.placeholder = dom.createComment("h")));
                                                // Placed here with its parent: where it was hidden before no longer holds it.
                                                if (opts.traceHolder !== undefined) opts.traceHolder = isFragment ? undefined : this.element;
                                        }
                                        continue;
                                }
                                if (building) {
                                        const cache = optionsOf(element)?.cache;
                                        if (cache) {
                                                ph.appendChild(cache);
                                        } else {
                                                ph.appendChild(element.element);
                                        }
                                } else {
                                        const cache = optionsOf(element)?.cache;
                                        if (cache) {
                                                (target as any).appendChild(cache);
                                        } else {
                                                (target as any).appendChild(element.element);
                                        }
                                }
                                placed(element);
                                if ((element as any)._baseCtx?._inactive && element.isVisible) {
                                        ComponentHelper.activateTree(element);
                                }

                        }
                        if (rows !== undefined) rows._rowsBuilt();

                        if (this.isDisposed) { return; }
                        if (wantsEnterTransition(this)) {
                                const node = this.element as unknown as Node | null;
                                if (node && (node as any).isConnected) {
                                        this.motif.options.transition.enterTransition(() => { });
                                } else {
                                        const seq = this._base._enterSeq;
                                        queueMicrotask(() => {
                                                if (!this.isDisposed && this.isVisible && this.motif.options?.transition && this._base._enterSeq === seq) {
                                                        this.motif.options.transition.enterTransition(() => { });
                                                }
                                        });
                                }
                        } else {
                                clearNavDirection(this);
                        }
                        if (building) {
                                try {
                                        var target = isFragment ? this.motif.options.cache : this.element;
                                        if ((target as any).nodeType === Node.TEXT_NODE) {
                                                (target as Text).appendData(ph.textContent);
                                        } else {
                                                const mount = (this as any)._mountAnchor as Node | undefined;
                                                if (mount && mount.parentNode === target) {
                                                        (target as any).insertBefore(ph, mount);
                                                } else if ((target as any).appendChild) {
                                                        (target as any).appendChild(ph);
                                                } else {
                                                        (target as any).append(ph);
                                                }
                                        }
                                } catch (error) {
                                }

                        }
                        if (deferredSelectValue.length) {
                                try { deferredSelectValue.forEach(b => b.activate()); } catch { }
                        }
                        if (isFragment) {
                                this.motif.options.closeFragment = dom.createComment("]");
                                this.motif.options.cache!.appendChild(this.motif.options.closeFragment!);
                                if ((this.element as Node).nodeType === Node.COMMENT_NODE && this.motif.options.closeFragment) {
                                        fragmentCloseMarkers.set(this.element as Comment, this.motif.options.closeFragment);
                                }
                        }

                        this.isBuilt = true;
                        ComponentHelper.callBuilt(this);
                        ComponentHelper.scheduleMounted(this);
                        /* @DEV-ONLY */ buildFinished(this, devBuildAt);
                } finally {
                        this._flags &= ~F_BUILDING;
                }
        }

        public setState() {
                if (this.isDisposed) { return; }
                this.controls.forEach(c => {
                        c.setState();
                });
                reactivateBindings(this);
        }

        public reState() {
                if (this.isDisposed) { return; }
                reactivateBindings(this);
                this.controls.forEach(c => {
                        c.reState();
                });
        }

        public setText(value: string) {
                if (this.isDisposed || !this.element) { return; }
                if (isComponentLike(value)) { warnComponentInTextBinding(this, value); return; }
                if (this.element) {
                        (this.element as any).textContent = value;
                }
        }

        public style(content: CSSStyleDeclaration | string | Array<any> | Object | (() => any)) {
                if (this.isDisposed) { return this as any }
                const styleObj = (this.element as any)?.style as CSSStyleDeclaration | undefined;
                if (!styleObj) return this;
                if (typeof content === 'function') {
                        this._stopStyleEffect();
                        let prevKeys: string[] = [];
                        let prevWasString = false;
                        const pins = new Map<string, any>();
                        const run = () => effect(() => {
                                const v = (content as () => any)();
                                if (this.isDisposed) return;
                                const so: any = (this.element as any)?.style;
                                if (!so) return;
                                if (typeof v === 'string') {
                                        so.cssText = v;
                                        pins.forEach((value, k) => { try { writeStyleKey(so, k, value); } catch { } });
                                        prevKeys = [];
                                        prevWasString = true;
                                } else if (v && typeof v === 'object') {
                                        if (prevWasString) { so.cssText = ''; prevWasString = false; pins.forEach((value, k) => { try { writeStyleKey(so, k, value); } catch { } }); }
                                        for (const k of prevKeys) {
                                                if (!(k in v) && !pins.has(k)) { try { writeStyleKey(so, k, ''); } catch { } }
                                        }
                                        writeStyleObject(so, v, pins);
                                        prevKeys = Object.keys(v);
                                } else {
                                        if (prevWasString) { so.cssText = ''; prevWasString = false; pins.forEach((value, k) => { try { writeStyleKey(so, k, value); } catch { } }); }
                                        for (const k of prevKeys) { if (!pins.has(k)) { try { writeStyleKey(so, k, ''); } catch { } } }
                                        prevKeys = [];
                                }
                        });
                        /* @DEV-ONLY */ effectOwner(this, 'style');
                        let current = run();
                        const stop = () => { try { current(); } catch { } };
                        const binding: IBaseBinding = {
                                propertyName: '__style',
                                dataSource: null,
                                activate() { /* no-op */ },
                                reActivate: () => {
                                        stop();
                                        /* @DEV-ONLY */ effectOwner(this, 'style');
                                        current = run();
                                },
                                deactivate() { stop(); }
                        } as any;
                        try { this.bindings.add(binding); } catch { }
                        this._styleFx = { stop, binding, pins };
                        return this;
                }
                if (typeof content === 'string') {
                        this._stopStyleEffect();
                        (styleObj as any).cssText = content;
                } else if (content && typeof content === 'object') {
                        const pins = this._styleFx?.pins;
                        if (pins) for (const key of Object.keys(content)) pins.set(key, (content as any)[key]);
                        writeStyleObject(styleObj, content);
                }
                return this;
        }

        private _stopStyleEffect() {
                const fx = this._styleFx;
                if (!fx) return;
                this._styleFx = undefined;
                try { fx.stop(); } catch { }
                try { this.bindings.remove(fx.binding); } catch { }
        }

        private _addHandler(event: any, handler: (sender: ComponentBase, e: EventArgs) => void) {
                this.motif.on(event as any, handler as any);
        }
        private async _show(): Promise<any> {


                if (this.isDisposed || !this.element) { return; }
                if (this.isVisible) {
                        if (this.isWait || !this._base._leaveRun) { return; }
                        if (this._computeHideStrategy() === 'detach') {
                                ComponentHelper.callVisibilityChanged(this, true);
                                if (this.isDisposed) { return; }
                        }
                        return this._cutLeave();
                }/* A*/
                if (this.isWait) { return; }
                this._base._leaveRun = null;

                if (this.parent && enterModeOf(this.parent) === 'out-in') {
                        const showHost = ((this.motif.options.placeholder as Node | undefined)?.parentNode)
                                ?? (findAppendableComponent(this.parent)?.element as Node | undefined);
                        const wait = pendingLeaves(showHost, this.element as unknown as Node);
                        if (wait) {
                                const seq = this._base._showSeq = (this._base._showSeq ?? 0) + 1;
                                return wait.then(() => {
                                        if (this.isDisposed || this._base._showSeq !== seq) return;
                                        return this._show();
                                });
                        }
                }

                if (peekTransition(this)?.activeAnimations?.length) {
                        safeCall(async () => {
                                await Promise.all(this.motif.options.transition.activeAnimations.map(a =>
                                        a.finished?.catch(() => { })
                                ));
                        }, 'show.waitForLeaveAnimations');
                }
                /** A*/
                const strategy = this._computeHideStrategy();
                if (strategy === 'detach') {

                        ComponentHelper.callVisibilityChanged(this, true);
                        if (this.isDisposed) { return; }
                        const needAttach = !this._isInDom() && this.parent && this.parent.isBuilt && !this.isWait;
                        this.isVisible = true;
                        if (needAttach) {
                                ComponentHelper.internalBuild.call(this.parent!, this);
                        }
                        return;
                } else {
                        /** A*/
                        const placeholderParent = (this.motif.options.placeholder as Node)?.parentElement;
                        const expectedParent = findAppendableComponent(this.parent!)?.element as unknown as Node | undefined;
                        const traceHolder = (this.motif.options as any).traceHolder as Node | undefined;
                        const stale = traceHolder !== undefined && !!placeholderParent && !placeholderParent.isConnected && expectedParent?.isConnected === true;

                        if (this.motif.options.placeholder && placeholderParent && (placeholderParent !== (traceHolder ?? expectedParent) || stale)) {
                                reportWarning('MJX106', []);
                                ComponentHelper.callVisibilityChanged(this, true);
                                if (this.isDisposed) { return; }
                                this.isVisible = true;
                                if (this.parent?.isBuilt) {
                                        ComponentHelper.internalBuild.call(this.parent, this);
                                }
                                return;
                        }

                        /** A*/
                        wantsEnterTransition(this) && this.motif.options.transition.enterTransition(() => { });
                        ComponentHelper.callVisibilityChanged(this, true);
                        if (this.isDisposed) { return; }
                        if ((this.element as Node).nodeType === Node.COMMENT_NODE) {
                                this.controls.items.filter(c => !c.isBuilt || !placedIn(this, c)).forEach(c => ComponentHelper.internalBuild.call(this, c));
                                this._attachChildrenFromTraces();
                                this.isVisible = true;
                                ComponentHelper.activateTree(this);
                                return;
                        }
                        if (!this.isBuilt) {
                                this.isVisible = true;
                                return;
                        }
                        var parent = (this.motif.options.placeholder as Node)?.parentElement;
                        if (parent) {
                                parent.replaceChild(this.element as Node, this.motif.options.placeholder!);
                                (this.motif.options as any).traceHolder = undefined;
                                this.isVisible = true;
                                placed(this);
                                ComponentHelper.activateTree(this);
                        }
                }
        }
        private async _hide(): Promise<any> {

                if (this.isDisposed || !this.element) { return; }
                this._base._showSeq = (this._base._showSeq ?? 0) + 1;
                if (!this.isVisible) { return; }

                const strategy = this._computeHideStrategy();
                if (strategy === 'detach') {
                        ComponentHelper.callVisibilityChanged(this, false);
                        if (this.isDisposed) { return; }
                        const leave = this._base._leaveRun ?? (this._base._leaveRun = {});
                        await this._base._detachDomWithAnimationAsync(leave);
                        if (this.isDisposed || this._base._leaveRun !== leave) { return; }
                        this._base._leaveRun = null;
                        this.isVisible = false;
                        ComponentHelper.deactivateTree(this);
                        return;
                } else {
                        const transition = this.motif.options.transition;
                        const skip = transition.skipNextLeave === true;
                        if (skip) transition.skipNextLeave = false;
                        const leave = this._base._leaveRun ?? (this._base._leaveRun = {});
                        const finish = (): Promise<unknown> | undefined => {
                                ComponentHelper.callVisibilityChanged(this, false);
                                if (this.isDisposed) { return; }
                                if ((this.element as Node).nodeType === Node.COMMENT_NODE) {
                                        const waits = this._detachChildrenToTraces(skip);
                                        this.isVisible = false;
                                        const settle = () => {
                                                if (this.isDisposed || this._base._leaveRun !== leave) { return; }
                                                this._base._leaveRun = null;
                                                ComponentHelper.deactivateTree(this);
                                        };
                                        if (waits) return waits.then(settle);
                                        settle();
                                        return;
                                }
                                var parent = (this.element as Node).parentElement;
                                // if (!parent) {
                                //         var parentComp = findAppendableComponent(this.parent!);
                                //         if (parentComp && parentComp.isBuilt) {
                                //         } else {
                                if (parent) {
                                        if (!this.motif.options.placeholder) this.motif.options.placeholder = dom.createComment("h");
                                        parent.replaceChild(this.motif.options.placeholder!, this.element as Node);
                                        (this.motif.options as any).traceHolder = parent;

                                }
                                this._base._leaveRun = null;
                                this.isVisible = false;
                                ComponentHelper.deactivateTree(this);
                        };
                        if (skip) {
                                return finish();
                        }
                        return new Promise<void>((resolve) => {
                                transition.leaveTransition(() => {
                                        if (this._base._leaveRun !== leave) { resolve(); return; }
                                        resolve(finish() as Promise<void> | undefined);
                                }, leave);
                        });
                }

        }
        private _detachChildrenToTraces(skip: boolean): Promise<unknown> | undefined {
                const waits: Promise<unknown>[] = [];
                this.controls.forEach(c => {
                        if (c.isVisible && !c.isWait && c.isBuilt && c.element && !c.isDisposed) {
                                const w = c._detachToTrace(skip);
                                if (w) waits.push(w);
                        }
                });
                return waits.length ? Promise.all(waits) : undefined;
        }

        private _detachToTrace(skip: boolean): Promise<unknown> | undefined {
                const transition = this.motif.options.transition;
                if (transition.skipNextLeave === true) { skip = true; transition.skipNextLeave = false; }
                const swap = (): Promise<unknown> | undefined => {
                        if (this.isDisposed) { return; }
                        if ((this.element as Node).nodeType === Node.COMMENT_NODE) {
                                return this._detachChildrenToTraces(skip);
                        }
                        const parent = (this.element as Node).parentElement;
                        if (parent) {
                                if (!this.motif.options.placeholder) this.motif.options.placeholder = dom.createComment("h");
                                parent.replaceChild(this.motif.options.placeholder!, this.element as Node);
                                (this.motif.options as any).traceHolder = parent;
                        }
                        return;
                };
                if (skip) { return swap(); }
                const leave = this._base._leaveRun ?? (this._base._leaveRun = {});
                return new Promise<void>((resolve) => {
                        transition.leaveTransition(() => {
                                if (this._base._leaveRun !== leave) { resolve(); return; }
                                this._base._leaveRun = null;
                                resolve(swap() as Promise<void> | undefined);
                        }, leave);
                });
        }

        private _attachChildrenFromTraces(): void {
                this.controls.forEach(c => {
                        if (c.isVisible && !c.isWait && c.element && !c.isDisposed) c._attachFromTrace();
                });
        }

        private _attachFromTrace(): void {
                if ((this.element as Node).nodeType === Node.COMMENT_NODE) {
                        this._base._leaveRun = null;
                        this._attachChildrenFromTraces();
                        return;
                }
                const placeholder = this.motif.options.placeholder as Node | undefined;
                const parent = placeholder?.parentElement;
                if (!parent) {
                        if (this._base._leaveRun && this._isInDom()) { this._cutLeave(); }
                        return;
                }
                wantsEnterTransition(this) && this.motif.options.transition.enterTransition(() => { });
                parent.replaceChild(this.element as Node, placeholder!);
                placed(this);
        }
        private async _cutLeave(): Promise<void> {
                this._base._leaveRun = null;
                await this.motif.stopAnimations();
                if (this.isDisposed || !this.isVisible || this._base._leaveRun) { return; }
                wantsEnterTransition(this) && this.motif.options.transition.enterTransition(() => { });
        }
        private _toggle() {
                if (this.isDisposed || !this.element) { return; }
                if (this.isVisible) {
                        this.motif.hide();
                } else {
                        this.motif.show();
                }
        }

        private async _on<K extends keyof HtmlElementEvents>(event: K, cb: (sender: ComponentBase | this, ev: HtmlElementEvents[K]) => any, domEvent: boolean = true): Promise<this> {
                if (this.isDisposed || !this.element) {
                        return this;
                }

                const full = String(event);
                if (full.startsWith("x:")) {
                        const xName = full.slice(2).toLowerCase();
                        if (xName === "mounted") {
                                let sub: IDisposable | undefined;
                                const stop = mountedLater(this, () => {
                                        if (sub) {
                                                this._base._mountedSubs?.get(cb)?.delete(sub);
                                                this._disposables.detach(sub);
                                        }
                                        if (this.isDisposed) { return; }
                                        const ev = { cancel: false } as EventArgs;
                                        callReported(() => (cb as any).length <= 1 ? (cb as any)(ev) : cb(this, ev as any), 'MJX122', 'x:mounted');
                                });
                                if (stop) {
                                        sub = this._register(trackedCleanup(stop));
                                        const subs: Map<Function, Set<IDisposable>> = this._base._mountedSubs ??= new Map();
                                        let set = subs.get(cb);
                                        if (!set) { set = new Set(); subs.set(cb, set); }
                                        set.add(sub);
                                }
                                return this;
                        }
                        if ((xName === "initializing" || xName === "initialized") && this.isInitialized) {
                                const ev = { cancel: false } as EventArgs;
                                callReported(() => (cb as any).length <= 1 ? (cb as any)(ev) : cb(this, ev as any), 'MJX122', 'x:' + xName);
                                return this;
                        }
                        if (LIFECYCLE_X_EVENTS.has(xName)) {
                                this._base.emiters.on("on" + xName, cb as any);
                                return this;
                        }
                }

                const colon = full.indexOf(":");
                const name = colon < 0 ? full : full.slice(0, colon);
                const mods = colon < 0 ? NO_MODS : full.slice(colon + 1).split(":");
                const evt = name.startsWith("on") && name.toLowerCase() !== "online" ? name.slice(2).toLowerCase() : name.toLowerCase();
                let flags = domEvent ? EV_DOM : 0;
                let options: AddEventListenerOptions | undefined;
                if (mods.length) {
                        options = {};
                        if (mods.includes("once")) { options.once = true; flags |= EV_ONCE; }
                        if (mods.includes("passive")) options.passive = true;
                        if (mods.includes("capture")) { options.capture = true; flags |= EV_CAPTURE; }
                        if (mods.includes("self")) flags |= EV_SELF;
                        if (mods.includes("trusted")) flags |= EV_TRUSTED;
                        if (mods.includes("prevent")) flags |= EV_PREVENT;
                        if (mods.includes("stop")) flags |= EV_STOP;
                }

                const record = new EventRecord(this, full.toLowerCase(), cb as any, evt, flags);
                if (domEvent && isContentOwner(this)) {
                        record.flags |= EV_CONTENT;
                        record.options = options;
                        bindContent(this, record);
                } else if (domEvent) {
                        (this.element as any).addEventListener(evt, record, options);
                }
                addEventRecord(this, record);
                return this;
        }

        private async _trigger(event: any, ev: any): Promise<this> {
                if (this.isDisposed || !this.element) {
                        return this;
                }
                const name = String(event).toLowerCase();
                safeCall(() => {
                        eventDispatchDepth++;
                        try {
                                for (let r = this._eventHandlers; r !== undefined; r = r.next) {
                                        if ((r.flags & EV_REMOVED) !== 0 || r.key !== name) continue;
                                        try {
                                                r.handleEvent(ev);
                                        } catch {

                                        }
                                }
                        } finally {
                                eventDispatchDepth--;
                        }
                }, 'trigger');
                if (eventDispatchDepth === 0) compactEventRecords(this);
                return this;
        }
        private _isEventFrom(ev: Event): boolean {
                if (this.isDisposed || !this.element) {
                        return false;
                }
                const target: any = ev ? ev.target : null;
                if (!target || typeof target.nodeType !== 'number') {
                        return false;
                }
                if (!isContentOwner(this)) {
                        return isEventInside(this.element, ev);
                }
                for (const el of contentElements(this)) {
                        if (isEventInside(el, ev)) {
                                return true;
                        }
                }
                return false;
        }

        private async _off<K extends keyof HtmlElementEvents>(event: K, cb: (sender: ComponentBase | this, ev: HtmlElementEvents[K]) => any): Promise<this> {
                if (this.isDisposed || !this.element) {
                        return this;
                }

                const full = String(event).toLowerCase();
                if (full.startsWith("x:")) {
                        const xName = full.slice(2);
                        if (xName === "mounted") {
                                const set = this._base._mountedSubs?.get(cb);
                                if (set) {
                                        this._base._mountedSubs.delete(cb);
                                        for (const sub of set) {
                                                this._disposables.delete(sub);
                                        }
                                }
                                return this;
                        }
                        if (LIFECYCLE_X_EVENTS.has(xName)) {
                                this._base._emiters?.off("on" + xName, cb as any);
                        }
                        return this;
                }
                for (let r = this._eventHandlers; r !== undefined; r = r.next) {
                        if ((r.flags & EV_REMOVED) !== 0 || r.key !== full || r.original !== (cb as any)) continue;
                        if ((r.flags & EV_CONTENT) !== 0) {
                                unbindContent(this, r);
                        } else if ((r.flags & EV_DOM) !== 0) {
                                const rec = r;
                                safeCall(() => { (this.element as any).removeEventListener(rec.type, rec, (rec.flags & EV_CAPTURE) !== 0); }, 'off.removeEventListener');
                        }
                        r.flags |= EV_REMOVED;
                        break;
                }
                if (eventDispatchDepth === 0) compactEventRecords(this);
                return this;
        }
        /** The dispose in progress: a second dispose/disposeAsync call does not start another one, it waits for this one. */
        private _disposing?: Promise<void>;

        public override dispose(options: IDisposeOptions = { deep: true }): Promise<void> {
                if (this.isDisposed) { return Promise.resolve(); }
                if (this._disposing) { return this._disposing; }
                retireServiceOwner(this);
                this._disposing = DISPOSE_STARTED;
                return this._disposing = this._disposeCore(options, false);
        }

        private async _disposeCore(options: IDisposeOptions, asChild: boolean): Promise<void> {
                disposePrefix(this, options, asChild);
                let leave: Promise<void> | undefined;
                if (!asChild && !peekTransition(this)?.skipNextLeave) {
                        leave = this._base._detachDomWithAnimationAsync();
                }
                await undefined;
                if (liveContentBlocks.live === 0 && subtreeDisposesSync(this, true)) {
                        const pending = disposeRemainderSync(this, options, asChild, leave !== undefined);
                        if (pending) {
                                await Promise.all(pending);
                                if (!asChild && this.isDisposed) { return; }
                                disposeFinish(this, options, asChild);
                        }
                        return;
                }
                await disposeRemainderAsync(this, options, asChild, leave);
        }

        public disposeAsync(options: IDisposeOptions = { deep: true }): Promise<void> {
                if (this.isDisposed) { return Promise.resolve(); }
                if (this._disposing) { return this._disposing; }
                retireServiceOwner(this);
                this._disposing = DISPOSE_STARTED;
                return this._disposing = this._disposeCore(options, true);
        }


        protected async _clear(): Promise<any> {
                if (this.isDisposed == true) { return; }
                if (this.motif.options && this.motif.options.disableDisposal) { return; };
                await this.controls.clearAsync();
                //if (this.onupdated) this.onupdated(this as any, { data: this.model, field: '', source: 'clear' })
                // return new Promise((resolveOuter: any) => {
                //         this.controls.forEach(async (control, index) => {
                //                 if (index === this.controls.length - 1) {
                //                         dom.window.setTimeout(resolveOuter, 0);
                //                 await control.dispose();
        }

        using<T>(waitable: PromiseLike<T>, onfulfilled?: ((value: T) => unknown) | undefined | null, onrejected?: ((reason: any) => unknown) | undefined | null): void {
                waitable.then(
                        (value: T) => { this && !this.isDisposed && onfulfilled ? callReported(() => onfulfilled(value), 'MJX129', 'onfulfilled') : ''; },
                        (reason: any) => { this && !this.isDisposed && onrejected ? callReported(() => onrejected(reason), 'MJX129', 'onrejected') : '' });
        }
        doWork<T>(waitable: Promise<T> | PromiseLike<T>): Promise<T | MotifError> {
                return Promise.resolve(waitable).then((value: T) => {
                        if (this && !this.isDisposed) {
                                return value
                        } else {
                                return motifError('MJX108');
                        };
                }, (reason: any) => {
                        if (this && !this.isDisposed) {
                                throw reason;
                        } else {
                                return new MotifError('MJX108', formatMotifMessage('MJX108'), { cause: reason });
                        };
                });
        }

        private _siblingsApi?: SiblingsApi;
        private _siblingsSet?: boolean;

        get siblings(): SiblingsApi {
                if (this._siblingsSet) { return this._siblingsApi as SiblingsApi; }
                if (this.isDisposed && !this.motif?.options) { return this._siblingsApi as SiblingsApi; }
                return this._siblingsApi ??= this._createSiblingsApi();
        }

        set siblings(value: SiblingsApi) {
                this._siblingsApi = value;
                this._siblingsSet = true;
        }

        private _createSiblingsApi(): SiblingsApi {
                return {
                        all: () => { return this.parent?.controls.items },
                        next: () => {
                                if (!this.parent) return undefined;
                                const idx = this.parent.controls.items.indexOf(this);
                                return this.parent.controls.items[idx + 1];
                        },
                        prev: () => {
                                if (!this.parent) return undefined;
                                const idx = this.parent.controls.items.indexOf(this);
                                return this.parent.controls.items[idx - 1];
                        },
                        nextAll: () => {
                                if (!this.parent) return undefined as any;
                                const idx = this.parent.controls.items.indexOf(this);
                                return this.parent.controls.items.slice(idx + 1);
                        },
                        prevAll: () => {
                                if (!this.parent) return undefined as any;
                                const idx = this.parent.controls.items.indexOf(this);
                                return this.parent.controls.items.slice(0, idx);
                        }
                };
        }

        public get serviceProvider(): ServiceProvider | null {
                let c: ComponentBase | null = this as unknown as ComponentBase;
                while (c) {
                        const p = ownProvider(c);
                        if (p) return p;
                        const recorded = teardownApplications.get(c);
                        if (recorded) return recorded.state === 'disposed' ? null : recorded.provider;
                        c = c.parent;
                }
                try { return mainApplication()?.provider ?? null; } catch { return null; }
        }

        public getService<T>(token: (abstract new (...args: any) => T) | { prototype: T }): T | null;
        public getService<T = any>(token: string | symbol | object): T | null;
        public getService(token: any): any {
                /* @DEV-ONLY */ serviceRequested(this, token);
                try {

                        const sp = this.serviceProvider;
                        if (sp) {
                                return sp._getFor(this, token);
                        }
                        reportWarning('MJX407', [describeServiceToken(token)], { token });
                } catch (err) {
                        reportWarning('MJX408', [describeServiceToken(token), String((err as any)?.message ?? err)], { token, error: err });
                }
                return null;
        }
        $(selector: string) {
                if (this.isDisposed || !this.element) {
                        return {
                                fromDom: () => null,
                                fromComponent: () => [] as ComponentBase[]
                        };
                }
                var result = {
                        fromDom: () => {
                                var findContainer = findAppendableComponent(this)?.element;
                                var findingTarget;
                                if (!findContainer) {
                                        findingTarget = document;
                                } else {
                                        findingTarget = findContainer;
                                }
                                if (findingTarget) {
                                        var elements = findingTarget.querySelectorAll(selector);
                                        return elements;
                                }
                                return null;
                        },
                        fromComponent: () => {
                                const findingComponent = findAppendableComponent(this);
                                const root = findingComponent ?? this;
                                const found: ComponentBase[] = [];
                                const walk = (cmp: ComponentBase) => {
                                        const el = cmp.element as any;
                                        if (el && el.nodeType === Node.ELEMENT_NODE) {
                                                const matches: ((sel: string) => boolean) | undefined = (el.matches || el.msMatchesSelector || el.webkitMatchesSelector);
                                                if (typeof matches === 'function') {
                                                        try { if (matches.call(el, selector)) { found.push(cmp); } } catch { }
                                                }
                                        }
                                        if (cmp.controls && cmp.controls.items && cmp.controls.items.length) {
                                                for (const child of cmp.controls.items) { walk(child); }
                                        }
                                };

                                walk(root);
                                return found;
                        }
                }
                return result;
        }

        private async _stopAnimations() {
                const t = peekTransition(this);
                try { t?.activeCssCancel?.(); } catch { }
                const running = t?.activeAnimations?.length ? t.activeAnimations : [];
                if (t) t.activeAnimations = [];
                try {
                        if (running.length) {
                                const finished = running.map(a => a.finished?.catch(() => { }));
                                running.forEach(a => {
                                        try { if (a.playState !== 'finished') a.cancel(); } catch { }
                                });
                                try {
                                        await Promise.all(finished);
                                } catch { /* ignore */ }
                        }

                } catch (error) {

                }
        }
        //         return this;

}

Object.defineProperty(ComponentBase.prototype, 'motif', {
        ...Object.getOwnPropertyDescriptor(ComponentBase.prototype, 'motif'),
        set(this: any, value: unknown) {
                this._motif = value;
        },
});


function findContentBlocks(root: ComponentBase, results: ComponentBase[] = []): ComponentBase[] {
        if (!root || root.isDisposed) return results;

        if (root.constructor.name === 'TransportTo') {
                results.push(root);
        }
        if (root.controls && root.controls.items) {
                root.controls.items.forEach(child => findContentBlocks(child, results));
        }

        return results;
}

async function disposeContentBlocks(root: ComponentBase): Promise<any> {
        if (liveContentBlocks.live === 0) return;
        const contentBlocks = findContentBlocks(root);
        return await Promise.all(contentBlocks.map(async (block) => {
                block.motif.options.transition.skipNextLeave = root.motif.options.transition.skipNextLeave;
                for (const element of block.controls.items) {
                        element.motif.options.transition.skipNextLeave = block.motif.options.transition.skipNextLeave;
                        element.dispose({ skipLeaveTransition: true });
                        element.isDisposed = true;
                }
                await block.dispose()
        }));
}

const _appliedRefs = new WeakMap<object, Set<Function>>();

export function takePendingRefs(component: ComponentBase, ref: any): Function[] {
        const fns: Function[] = (Array.isArray(ref) ? ref : [ref]).filter((fn: any) => typeof fn === 'function');
        if (fns.length === 0) return fns;
        let applied = _appliedRefs.get(component);
        if (!applied) {
                applied = new Set();
                _appliedRefs.set(component, applied);
        }
        const pending: Function[] = [];
        for (const fn of fns) {
                if (applied.has(fn)) continue;
                applied.add(fn);
                pending.push(fn);
        }
        return pending;
}

export function disposeUnplacedChilds(owner: ComponentBase, kids: unknown): void {
        if (!Array.isArray(kids) || !kids.some(kid => kid instanceof ComponentBase)) return;
        owner.motif.setDisposable(() => {
                for (const kid of kids) {
                        if (kid instanceof ComponentBase && !kid.isDisposed && !kid.parent) kid.dispose();
                }
        });
}

const isCallableRef = (ref: any): boolean => typeof ref === 'function' || Array.isArray(ref);

export function extractRefs(props: any, component?: ComponentBase): any[] {
        const refs: any[] = [];
        if (!props || typeof props !== 'object') return refs;
        if (Object.prototype.hasOwnProperty.call(props, 'ref')) {
                if (isCallableRef(props.ref)) {
                        refs.push(props.ref);
                        delete props.ref;
                } else if (component && props.ref && typeof props.ref === 'object') {
                        props.ref = component;
                }
        }
        const runover = props.runover;
        if (runover && typeof runover === 'object' && Object.prototype.hasOwnProperty.call(runover, 'ref')) {
                if (isCallableRef(runover.ref)) {
                        refs.push(runover.ref);
                        const rest = { ...runover };
                        delete rest.ref;
                        props.runover = rest;
                } else if (component && runover.ref && typeof runover.ref === 'object') {
                        runover.ref = component;
                }
        }
        return refs.length === 0 ? refs : ([] as any[]).concat(...refs);
}

const LIFECYCLE_HANDLER_LISTS: Record<string, keyof LifecycleStorage> = {
        'initializecomponent': '_initializeComponentHandlers',
        'oninitializecomponent': '_onInitializeComponentHandlers',
        'onbuilding': '_onBuildingHandlers',
        'onbuilt': '_onBuiltHandlers',
        'onmounted': '_onMountedHandlers',
        'oninitializing': '_onInitializingHandlers',
        'oninitialized': '_onInitializedHandlers',
        'onconfig': '_onConfigHandlers',
        'onconfigured': '_onConfiguredHandlers',
        'onvisibilitychanged': '_onVisibilityChangedHandlers',
        'onactivated': '_onActivatedHandlers',
        'ondeactivated': '_onDeactivatedHandlers',
        'ondisposing': '_onDisposingHandlers',
        'ondisposed': '_onDisposedHandlers',
};

const CORE_X_KEYS = new Set(['wait', 'display', 'chunk', 'model', 'text', 'html', 'value', 'watch', 'style', 'ref', 'key', 'indexkey', 'inject', 'creating', 'created']);

function isCoreXKey(key: string): boolean {
        const name = key.slice(2).toLowerCase();
        return CORE_X_KEYS.has(name) || Object.prototype.hasOwnProperty.call(LIFECYCLE_HANDLER_LISTS, 'on' + name);
}

function collectLifecycleHandlers(component: ComponentBase, lowerKey: string, value: any): boolean {
        const listName = Object.prototype.hasOwnProperty.call(LIFECYCLE_HANDLER_LISTS, lowerKey) ? LIFECYCLE_HANDLER_LISTS[lowerKey] : undefined;
        if (!listName) return false;
        const fns: any[] = Array.isArray(value) ? value : [value];
        if (fns.length === 0 || !fns.every(fn => typeof fn === 'function')) return false;
        const target = component as any;
        let from = 0;
        if (listName === '_initializeComponentHandlers') {
                if (target._init === undefined && !target._baseCtx?._initializeComponentHandlers) {
                        target._init = fns[0];
                        from = 1;
                }
        }
        if (from >= fns.length) return true;
        const base = target._base;
        for (let i = from; i < fns.length; i++) {
                const fn = fns[i];
                if (listName === '_initializeComponentHandlers' && fn === target._init) continue;
                const slot: HookSlot | undefined = base[listName];
                if (slot === undefined) base[listName] = fn;
                else if (typeof slot === 'function') { if (slot !== fn) base[listName] = [slot, fn]; }
                else if (!slot.includes(fn)) slot.push(fn);
        }
        return true;
}

export function takeLifecycleProps(props: any): any {
        if (!props || typeof props !== 'object') return undefined;
        let taken: any;
        for (const key of Object.keys(props)) {
                const value = props[key];
                const lowerKey = key.toLowerCase();
                const hook = (key == 'initializeComponent' || key.startsWith('on'))
                        && Object.prototype.hasOwnProperty.call(LIFECYCLE_HANDLER_LISTS, lowerKey)
                        && (Array.isArray(value) ? value.length > 0 && value.every(fn => typeof fn === 'function') : typeof value === 'function');
                if (hook || (key.startsWith('x-') && isCoreXKey(key)) || key.startsWith('preconfig')) {
                        (taken ??= {})[key] = value;
                        delete props[key];
                }
        }
        return taken;
}

export function ParseProps(props: any, component: ComponentBase): boolean {
        if (props) {
                var keys = Object.keys(props);
                if (keys.length === 0) return false;
                keys.forEach(key => {
                        if (key == 'initializeComponent' || key == 'oninitializeComponent' || key.startsWith('on')) {
                                if (collectLifecycleHandlers(component, key.toLowerCase(), props[key])) {
                                        delete props[key];
                                        return;
                                }
                        } else if (key == 'childs') {
                                const flat: ComponentBase[] = ([] as any[]).concat(...props[key] as any);
                                component.childs = flat;
                                disposeUnplacedChilds(component, flat);
                                delete props[key];
                        } else if (key === 'transition') {
                                applyTransitionProp(props[key], component);
                                delete props[key];
                        } else if (key.startsWith("on")) {

                                component.motif.on(key as any, props[key]);
                        } else if (key.startsWith("x-") && isCoreXKey(key)) {

                                var nkey = key.replace("x-", "on");
                                if (key.toLowerCase() == "x-wait") {
                                        component.bindings.wait(props[key]);

                                } else if (key.toLowerCase() == "x-display") {
                                        component.bindings.display(props[key]);
                                } else if (key.toLowerCase() == "x-chunk") {
                                        component.motif.options.chunk = chunkSetting(props[key]);
                                } else {
                                        if (collectLifecycleHandlers(component, nkey.toLowerCase(), props[key])) {
                                                delete props[key];
                                                return;
                                        }
                                }


                                delete props[key];
                        } else if (key.startsWith("runover")) {

                                ParseProps(props[key], component);
                                delete props[key];
                        } else if (key.startsWith("preconfig")) {
                                if (typeof props[key] === 'function') (component.motif.options._preconfig ??= []).push(props[key]);
                                delete props[key];
                        } else if (key === '__childExpr') {
                                delete props[key];
                        } else {
                                // var callback = props[key];
                                // if (typeof callback === "function") {
                                // } else {
                        }
                });
                return typeof props === 'object' && Reflect.ownKeys(props).length === 0;
        }
        return false;
}

const _transitionSources = new WeakMap<ComponentBase, any>();

function setTransition(component: ComponentBase, value: any, live: boolean): void {
        const transition = component.motif.options.transition;
        if (typeof value === 'string' && value.length > 0) {
                transition.name = value;
                if (live) transition.classes = undefined;
        } else if (value && typeof value === 'object') {
                if (typeof value.name === 'string' && value.name.length > 0) {
                        transition.name = value.name;
                }
                if (!('mode' in value)) {
                        transition.classes = value;
                } else {
                        const { mode, ...classes } = value;
                        if (isTransitionMode(mode)) {
                                transition.mode = mode;
                        }
                        if (Object.keys(classes).length > 0) {
                                transition.classes = classes;
                        }
                }
        } else if (live) {
                transition.name = '';
                transition.classes = undefined;
        }
}

export function applyTransitionProp(value: any, component: ComponentBase): void {
        if (!component || component.isDisposed) return;
        if (value === undefined || value === null) return;
        if (_transitionSources.get(component) === value) return;
        _transitionSources.set(component, value);
        if (typeof value === 'function') {
                component.bindings.watch(() => {
                        const current = value();
                        if (component.isDisposed) return;
                        setTransition(component, current, true);
                });
                return;
        }
        setTransition(component, value, false);
}

export function isComponentLike(value: any): boolean {
        if (value instanceof ComponentBase) return true;
        return Array.isArray(value) && value.length > 0 && value.every(x => x instanceof ComponentBase);
}

const _textBindingWarned = new WeakSet<object>();

function warnComponentInTextBinding(component: ComponentBase, value: any): void {
        if (_textBindingWarned.has(component)) return;
        _textBindingWarned.add(component);
        reportWarning('MJX204', [], { value: Array.isArray(value) ? `ComponentBase[${value.length}]` : 'ComponentBase' });
}

const COMPONENT_OPTION_KEYS = ['hideStrategy', 'disableDisposal', 'chunk'] as const;

function chunkSetting(source: any): number | true {
        const value = typeof source === 'function' ? source() : source;
        if (value === true) return true;
        const chunk = Number(value);
        return chunk > 0 ? Math.floor(chunk) : 0;
}

export function applyComponentOptions(source: any, component: ComponentBase): void {
        if (!source || typeof source !== 'object' || !component || component.isDisposed) return;
        for (const key of COMPONENT_OPTION_KEYS) {
                if (source[key] !== undefined) (component.motif.options as any)[key] = key === 'chunk' ? chunkSetting(source[key]) : source[key];
        }
}

/** `applyPlainElementProps`'un DOM'a yazmayacağı çerçeve anahtarları. */
const PLAIN_ELEMENT_SKIP = new Set([
        'ref', 'key', 'indexkey', 'inject', 'options', 'props', 'settings', 'isSvg',
        'childs', 'initializeComponent', 'runover', 'transition', 'preconfig', 'nodes', 'onElementCreating'
]);

const SPREAD_HTML_KEYS = new Set(['innerhtml', 'srcdoc']);
const SPREAD_URL_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'to', 'from', 'by', 'values']);
const JAVASCRIPT_URL = /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;

function isJavascriptUrl(key: string, value: unknown): boolean {
        if (value === undefined || value === null || typeof value === 'boolean') return false;
        try {
                const text = String(value);
                return key.toLowerCase() === 'values' ? text.split(';').some(part => JAVASCRIPT_URL.test(part)) : JAVASCRIPT_URL.test(text);
        } catch { return false; }
}

function guardSpreadUrl(key: string, read: () => any): () => any {
        const formAction = FORM_ACTION_ATTRS.has(key.toLowerCase());
        return () => {
                let value = read();
                if (typeof value === 'function') {
                        if (formAction) return value;
                        value = value();
                }
                if (typeof value === 'function') value = value();
                if (!isJavascriptUrl(key, value)) return value;
                reportWarning('MJX125', [key]);
                return null;
        };
}

export function applyPlainElementProps(props: any, component: ComponentBase): void {
        if (!props || typeof props !== 'object' || component.isDisposed) return;
        const keys = Object.keys(props);
        if (keys.length === 0) return;
        let attrs: Record<string, any> | null = null;
        let applied: Map<string, any> | null = null;
        for (const key of keys) {
                if (PLAIN_ELEMENT_SKIP.has(key)) continue;
                if (((key.startsWith('x-') || key.startsWith('x:')) && isCoreXKey(key)) || key.startsWith('__')) continue;
                let v = props[key];
                if (v === undefined) continue;
                if (/^on/i.test(key)) {
                        if (typeof v === 'function') component.motif.on(key as any, v as any);
                        continue;
                }
                if (typeof v === 'function' && v.length > 0) continue;
                const lowerKey = key.toLowerCase();
                if (SPREAD_HTML_KEYS.has(lowerKey)) {
                        reportWarning('MJX124', [key]);
                        continue;
                }
                if (SPREAD_URL_ATTRIBUTES.has(lowerKey)) {
                        if (typeof v === 'function') {
                                v = guardSpreadUrl(key, v);
                        } else if (isJavascriptUrl(key, v)) {
                                reportWarning('MJX125', [key]);
                                continue;
                        }
                }
                (applied ??= appliedDomProps(component)).set(key, v);
                if (key === 'class' || key === 'className') {
                        component.class.add(v && typeof v === 'object' && !Array.isArray(v) ? [v] : v);
                } else if (key === 'style') {
                        component.style(v);
                } else if (key === 'value' || key === 'checked' || key === 'selected') {
                        component.bindings.add(key, v);
                } else {
                        (attrs ??= {})[key] = v;
                }
        }
        if (attrs) component.attr.add(attrs);
}

const _appliedDomProps = new WeakMap<ComponentBase, Map<string, any>>();
function appliedDomProps(component: ComponentBase): Map<string, any> {
        let m = _appliedDomProps.get(component);
        if (!m) { m = new Map(); _appliedDomProps.set(component, m); }
        return m;
}

/** Bileşen etiketinden köke düşen ortak öznitelikler. */
const FALLTHROUGH_KEYS = new Set(['class', 'className', 'style', 'id', 'tabindex', 'role']);
function isFallthroughKey(key: string): boolean {
        return FALLTHROUGH_KEYS.has(key) || key.startsWith('aria-') || key.startsWith('data-');
}

let constructingComponentRoot = false;

export function constructComponentRoot<T>(make: () => T): T {
        constructingComponentRoot = true;
        try {
                return make();
        } finally {
                constructingComponentRoot = false;
        }
}

export function applyFallthroughProps(props: any, component: ComponentBase): void {
        if (!props || typeof props !== 'object' || component.isDisposed) return;
        const applied = _appliedDomProps.get(component);
        let subset: Record<string, any> | null = null;
        for (const key of Object.keys(props)) {
                if (!isFallthroughKey(key)) continue;
                const v = props[key];
                if (v === undefined || v === null) continue;
                if (typeof v === 'function' && v.length > 0) continue;
                if (applied && applied.has(key) && Object.is(applied.get(key), v)) continue;
                (subset ??= {})[key] = v;
        }
        if (subset) applyPlainElementProps(subset, component);
}


function findAppendableComponent(component: ComponentBase): ComponentBase | null | undefined {

        return safeCall<ComponentBase | null | undefined>(() => {
                if (!component || component.isDisposed) return null;
                if (component.element.nodeType !== Node.COMMENT_NODE && component.element.nodeType !== Node.DOCUMENT_FRAGMENT_NODE && component.element.nodeType !== Node.TEXT_NODE) {
                        return component;
                } else if (component.parent) {
                        return findAppendableComponent(component.parent);
                }
                return null;
        }, 'findAppendableComponent', null);

}


function findParentElement(component: ComponentBase): ComponentBase | null {

        try {
                if (component.isDisposed) return null;
                if (component.element.nodeType !== Node.COMMENT_NODE && component.element.nodeType !== Node.DOCUMENT_FRAGMENT_NODE && component.element.nodeType !== Node.TEXT_NODE) {
                        return component;
                } else if (component.parent) {
                        return findParentElement(component.parent);
                }
        } catch (error) {
                throw error;
        }
        return null;
}


type MountEntry = { component: any; callback: () => any; stopped: boolean };
type MountQueue = { list: MountEntry[]; timer: any };
const mountQueues = new Map<any, MountQueue>();

export function markExternalElement(component: ComponentBase): void {
        const type = (component.element as Node | null)?.nodeType;
        if (type === 1 || type === 9 || type === 11) (component as any)._flags |= F_EXTERNAL;
}

function mountedRoot(component: any): any {
        for (let c: any = component; c; c = c.parent) {
                if (c.isDisposed) return null;
                if ((c._flags & F_EXTERNAL) !== 0) {
                        const node = c.element as Node | null;
                        if (node?.isConnected === true) return c;
                        return node !== null && c._reattach?.() === true ? c : null;
                }
                if ((c._flags & (F_WAIT | F_HIDDEN)) !== 0) return null;
        }
        return null;
}

function pendingHolder(component: any): any {
        let c: any = component;
        while (c.parent && !c.isDisposed && (c._flags & (F_WAIT | F_HIDDEN | F_EXTERNAL)) === 0) c = c.parent;
        return c;
}

function parkMounted(entry: MountEntry): void {
        const component = entry.component;
        (component._base._pendingMount ??= []).push(entry);
        watchPending(component);
}

function watchPending(component: any): void {
        const holder = pendingHolder(component);
        if (holder === component) return;
        (holder._base._pendingWatch ??= new Set()).add(component);
}

function settleMounted(entry: MountEntry): void {
        const root = mountedRoot(entry.component);
        if (root) queueMounted(entry, root); else parkMounted(entry);
}

export function placed(component: any): void {
        const base = component._baseCtx;
        if (!base) return;
        const watched: Set<any> | undefined = base._pendingWatch;
        if (watched && watched.size) {
                base._pendingWatch = undefined;
                for (const child of watched) { if (!child.isDisposed) placed(child); }
        }
        const list: MountEntry[] | undefined = base._pendingMount;
        if (!list || !list.length) return;
        if (mountedRoot(component)) {
                base._pendingMount = undefined;
                for (const entry of list) { if (!entry.stopped) settleMounted(entry); }
        } else {
                watchPending(component);
        }
}

function runMountedQueue(win: any): void {
        const queue = mountQueues.get(win);
        if (!queue) return;
        var start = Date.now();
        var list = queue.list;
        queue.list = [];
        for (var i = 0; i < list.length; i++) {
                var entry = list[i];
                if (!entry.stopped && !entry.component.isDisposed) {
                        if (!mountedRoot(entry.component)) {
                                parkMounted(entry);
                        } else {
                                try {
                                        entry.callback();
                                } catch (error) {
                                        queueMicrotask(() => { throw error; });
                                }
                        }
                }
                if (i + 1 < list.length && Date.now() - start >= 8) {
                        queue.list = list.slice(i + 1).concat(queue.list);
                        queue.timer = win.setTimeout(() => runMountedQueue(win), 0);
                        return;
                }
        }
        if (queue.list.length) {
                queue.timer = win.setTimeout(() => runMountedQueue(win), 0);
        } else {
                queue.timer = null;
                mountQueues.delete(win);
        }
}

function queueMounted(entry: MountEntry, root: any): void {
        const win = windowOf(root.element);
        let queue = mountQueues.get(win);
        if (!queue) {
                queue = { list: [], timer: null };
                mountQueues.set(win, queue);
        }
        queue.list.push(entry);
        if (!queue.timer) {
                queue.timer = win.setTimeout(() => runMountedQueue(win), 0);
        }
}

function mountedLater(component: any, callback: () => any): () => void {
        const entry: MountEntry = { component, callback, stopped: false };
        settleMounted(entry);
        return () => { entry.stopped = true; };
}

export function notifyActivated(component: ComponentBase): void {
        unpinServiceOwner(component);
        ComponentHelper.activateTree(component);
}
export function notifyDeactivated(component: ComponentBase): void {
        pinServiceOwner(component);
        ComponentHelper.deactivateTree(component);
}

export function pauseBeforeDispose(component: ComponentBase, keep?: ReadonlySet<ComponentBase>): void {
        const root: any = component;
        if (!root || root.isDisposed) return;
        const nodes: any[] = [root];
        for (let n = 0; n < nodes.length; n++) {
                const node = nodes[n];
                safeCall(() => { node._bindings?.pauseAll(); }, 'detachBeforeDispose.bindings');
                const offs = node._contextOffs as Array<() => void> | undefined;
                if (offs) {
                        node._contextOffs = undefined;
                        for (const off of offs) safeCall(off, 'detachBeforeDispose.context');
                }
                if (typeof node.__detachBeforeDispose === 'function') {
                        safeCall(() => { node.__detachBeforeDispose(); }, 'detachBeforeDispose.hook');
                }
                const items = childrenOf(node);
                for (let i = 0; i < items.length; i++) {
                        if (items[i] && !items[i].isDisposed && !keep?.has(items[i])) nodes.push(items[i]);
                }
        }
}

export function detachBeforeDispose(component: ComponentBase, instant: boolean = false): Promise<void> {
        const root: any = component;
        if (!root || root.isDisposed) return Promise.resolve();
        pauseBeforeDispose(root);
        safeCall(() => { root.parent?.controls?.silentUnlink?.(root); }, 'detachBeforeDispose.unlink');
        if (instant) root._forceInstantDetach = true;
        return detachDomWithAnimationAsync(root);
}

Object.defineProperty(ComponentBase.prototype, Flags.SKIP, { value: true });
